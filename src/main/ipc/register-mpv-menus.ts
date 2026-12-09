import { buildCheatsheetUoscMenu, buildShortcutCheatsheet } from '../../shared/shortcut-cheatsheet';
import { buildDanmakuUoscMenu, type DanmakuSettings } from '../../shared/danmaku-prefs';
import { normalizeSubtitleStyle, toMpvSubtitleProperties } from '../../shared/subtitle-style';
import {
  COLOR_FILTER_PRESETS,
  buildMpvColorProperties,
  buildVideoEnhanceUoscMenu,
  clampPlaybackSpeed,
  nextVideoRotate,
  normalizeColorFilterPreset,
  normalizeVideoRotate,
} from '../../shared/video-transform-prefs';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import type { PlayerCore } from '../modules/player-core';
import type { PlaybackStateManager } from '../modules/playback-state';
import { playbackSession } from '../modules/playback-state/playback-session';
import type { AutoNextController } from '../modules/playback-state/auto-next';
import {
  buildBookmarksUoscMenu,
  formatBookmarkTime,
  type createBookmarkStore,
} from '../modules/playback-state/bookmarks';
import {
  buildDualSubUoscMenu,
  type createTrackPreferenceStore,
  type MpvTrackInfo,
} from '../modules/playback-state/track-preferences';
import { buildQualityUoscMenu } from '../modules/playback-state/quality-controller';
import type { SleepTimer } from '../modules/ui-shell/sleep-timer';
import type { DanmakuController } from './register-danmaku';
import type { BookmarkKey } from './register-extras';

export interface RegisterMpvMenuDeps {
  player: PlayerCore;
  storage: Storage;
  sleepTimer: SleepTimer;
  autoNext: AutoNextController;
  playbackStateManager: PlaybackStateManager | null;
  bookmarkStore: ReturnType<typeof createBookmarkStore>;
  resolveBookmarkKey: (snap: { mediaType: string; mediaId: string; serverId?: number | null }) => BookmarkKey;
  trackPrefStore: ReturnType<typeof createTrackPreferenceStore>;
  danmaku: DanmakuController;
  getActivePreferenceScope: () => string | null;
  isSuppressingTrackRecord: () => boolean;
  runQualitySwitch: (presetId: string) => Promise<string | null>;
  setAudioOnlyVideoMode: (enabled: boolean) => Promise<boolean>;
}

/** 注册 MPV 窗内轨道变更记忆与 uosc 自定义菜单 / script-message 交互。 */
export function registerMpvMenuHandlers(deps: RegisterMpvMenuDeps): void {
  const {
    player,
    storage,
    sleepTimer,
    autoNext,
    playbackStateManager,
    bookmarkStore,
    resolveBookmarkKey,
    trackPrefStore,
    danmaku,
    getActivePreferenceScope,
    isSuppressingTrackRecord,
    runQualitySwitch,
    setAudioOnlyVideoMode,
  } = deps;

  player.on(
    'track-change',
    async (evt: { kind: 'aid' | 'sid' | 'secondary-sid' | 'sub-delay'; value: unknown }) => {
      const scope = getActivePreferenceScope();
      if (!scope || isSuppressingTrackRecord()) return;
      try {
        if (evt.kind === 'sub-delay') {
          if (typeof evt.value === 'number' && Number.isFinite(evt.value)) {
            trackPrefStore.upsert(scope, { subDelay: evt.value });
          }
          return;
        }
        const tracks = (await player.getTracks()) as MpvTrackInfo[];
        if (evt.kind === 'aid' && typeof evt.value === 'number') {
          const track = tracks.find((t) => t.type === 'audio' && t.id === evt.value);
          if (track) {
            trackPrefStore.upsert(scope, {
              audioLang: track.lang ?? null,
              audioTitle: track.title ?? null,
            });
          }
        } else if (evt.kind === 'sid') {
          if (evt.value === false || evt.value === 'no' || evt.value === 0) {
            trackPrefStore.upsert(scope, { subLang: null, subTitle: null });
          } else if (typeof evt.value === 'number') {
            const track = tracks.find((t) => t.type === 'sub' && t.id === evt.value);
            if (track) {
              trackPrefStore.upsert(scope, {
                subLang: track.lang ?? null,
                subTitle: track.title ?? null,
              });
            }
          }
        } else if (evt.kind === 'secondary-sid') {
          if (evt.value === false || evt.value === 'no' || evt.value === 0) {
            trackPrefStore.upsert(scope, {
              secondarySubLang: null,
              secondarySubTitle: null,
            });
          } else if (typeof evt.value === 'number') {
            const track = tracks.find((t) => t.type === 'sub' && t.id === evt.value);
            if (track) {
              trackPrefStore.upsert(scope, {
                secondarySubLang: track.lang ?? null,
                secondarySubTitle: track.title ?? null,
              });
            }
          }
        }
      } catch {
        // 持久化轨道偏好失败不干扰播放
      }
    }
  );

  player.on('client-message', async (args: string[]) => {
    const cmd = args[0];
    const scope = getActivePreferenceScope();
    try {
      if (cmd === 'qy-open-dual-sub-menu') {
        const [tracks, sid, secondarySid, subDelay] = await Promise.all([
          player.getTracks() as Promise<MpvTrackInfo[]>,
          player.getProperty('sid'),
          player.getProperty('secondary-sid'),
          player.getProperty('sub-delay'),
        ]);
        await player.sendUoscMenu(
          buildDualSubUoscMenu(tracks, {
            sid: typeof sid === 'number' ? sid : undefined,
            secondarySid: typeof secondarySid === 'number' ? secondarySid : 'no',
            subDelay: typeof subDelay === 'number' ? subDelay : 0,
          })
        );
      } else if (cmd === 'qy-set-secondary-sid') {
        const raw = Number(args[1] ?? 0);
        const res = await player.setSecondarySubtitle(raw > 0 ? raw : 'no');
        if (res.supported) {
          await player.showText(raw > 0 ? `已开启双语副字幕 (#${raw})` : '已关闭双语副字幕', 1500);
          if (scope) {
            const tracks = (await player.getTracks()) as MpvTrackInfo[];
            const picked = raw > 0 ? tracks.find((t) => t.type === 'sub' && t.id === raw) : undefined;
            trackPrefStore.upsert(scope, {
              secondarySubLang: picked?.lang ?? null,
              secondarySubTitle: picked?.title ?? null,
            });
          }
        }
      } else if (cmd === 'qy-add-sub-delay') {
        const arg = args[1] ?? '0';
        let nextDelay = 0;
        if (arg !== 'reset') {
          const cur = await player.getProperty('sub-delay');
          const base = typeof cur === 'number' && Number.isFinite(cur) ? cur : 0;
          const delta = Number.parseFloat(arg);
          nextDelay = Number.isFinite(delta) ? Math.round((base + delta) * 10) / 10 : base;
        }
        await player.setSubtitleDelay(nextDelay);
        await player.showText(`字幕延迟: ${nextDelay >= 0 ? '+' : ''}${nextDelay.toFixed(1)}s`, 1500);
        if (scope) {
          trackPrefStore.upsert(scope, { subDelay: nextDelay });
        }
      } else if (cmd === 'qy-add-sub-font' || cmd === 'qy-add-sub-pos') {
        const delta = Number.parseFloat(args[1] ?? '0');
        if (Number.isFinite(delta) && delta !== 0) {
          const cur = normalizeSubtitleStyle(
            decodeConfigValue(storage.getConfig('subtitle.style')) as Record<string, unknown> | null
          );
          const next = normalizeSubtitleStyle({
            ...cur,
            ...(cmd === 'qy-add-sub-font' ? { fontSize: cur.fontSize + delta } : { pos: cur.pos + delta }),
          });
          storage.setConfig('subtitle.style', encodeConfigValue(next));
          for (const [k, v] of Object.entries(toMpvSubtitleProperties(next))) {
            void player.setProperty(k, v).catch(() => {});
          }
          await player.showText(
            cmd === 'qy-add-sub-font' ? `字幕字号: ${next.fontSize}` : `字幕位置: ${next.pos}%`,
            1500
          );
        }
      } else if (cmd === 'qy-open-quality-menu') {
        const curPreset = playbackSession.getVideoSession()?.qualityPreset ?? 'direct';
        await player.sendUoscMenu(buildQualityUoscMenu(curPreset));
      } else if (cmd === 'qy-set-quality' && args[1]) {
        await runQualitySwitch(args[1]);
      } else if (cmd === 'qy-add-bookmark') {
        const snap = playbackStateManager?.getMediaSnapshot();
        if (snap && !playbackSession.isMpvMusicActive()) {
          const key = resolveBookmarkKey(snap);
          const rawPos = await player.getProperty('time-pos');
          const posSec =
            typeof rawPos === 'number' && Number.isFinite(rawPos) ? rawPos : player.getState().currentTime;
          const created = bookmarkStore.add({ ...key, positionSec: posSec });
          await player.showText(
            `已添加书签: ${created.label} (${formatBookmarkTime(created.positionSec)})`,
            1800
          );
        }
      } else if (cmd === 'qy-open-bookmarks-menu') {
        const snap = playbackStateManager?.getMediaSnapshot();
        if (snap && !playbackSession.isMpvMusicActive()) {
          const key = resolveBookmarkKey(snap);
          const list = bookmarkStore.list(key.mediaType, key.mediaId, key.serverId);
          await player.sendUoscMenu(buildBookmarksUoscMenu(list));
        }
      } else if (cmd === 'qy-jump-bookmark' && args[1]) {
        const targetSec = Number.parseFloat(args[1]);
        if (Number.isFinite(targetSec) && targetSec >= 0) {
          await player.seek(targetSec, 'absolute');
          await player.showText(`已跳转至书签 ${formatBookmarkTime(targetSec)}`, 1500);
        }
      } else if (cmd === 'qy-open-video-enhance-menu') {
        const rawSpeed = await player.getProperty('speed');
        const speed = clampPlaybackSpeed(rawSpeed);
        const colorPreset = normalizeColorFilterPreset(decodeConfigValue(storage.getConfig('playback.colorPreset')));
        const rotate = normalizeVideoRotate(decodeConfigValue(storage.getConfig('playback.videoRotate')));
        const hflip = decodeConfigValue(storage.getConfig('playback.videoHflip')) === true;
        const panscan = decodeConfigValue(storage.getConfig('playback.videoPanscan')) === true;
        await player.sendUoscMenu(buildVideoEnhanceUoscMenu({ colorPreset, rotate, hflip, panscan, speed }));
      } else if (cmd === 'qy-set-color-preset' && args[1]) {
        const nextPreset = normalizeColorFilterPreset(args[1]);
        storage.setConfig('playback.colorPreset', encodeConfigValue(nextPreset));
        for (const [k, v] of Object.entries(buildMpvColorProperties(nextPreset))) {
          await player.setProperty(k, v).catch(() => {});
        }
        const label = COLOR_FILTER_PRESETS.find((p) => p.id === nextPreset)?.label ?? nextPreset;
        await player.showText(`调色滤镜: ${label}`, 1500);
      } else if (cmd === 'qy-rotate-video') {
        const cur = normalizeVideoRotate(decodeConfigValue(storage.getConfig('playback.videoRotate')));
        const next = nextVideoRotate(cur);
        storage.setConfig('playback.videoRotate', encodeConfigValue(next));
        await player.setProperty('video-rotate', next).catch(() => {});
        await player.showText(`画面旋转: ${next}°`, 1500);
      } else if (cmd === 'qy-toggle-hflip') {
        const next = decodeConfigValue(storage.getConfig('playback.videoHflip')) !== true;
        storage.setConfig('playback.videoHflip', encodeConfigValue(next));
        await player.setProperty('vf', next ? 'hflip' : '').catch(() => {});
        await player.showText(next ? '水平镜像: 开启' : '水平镜像: 关闭', 1500);
      } else if (cmd === 'qy-toggle-panscan') {
        const next = decodeConfigValue(storage.getConfig('playback.videoPanscan')) !== true;
        storage.setConfig('playback.videoPanscan', encodeConfigValue(next));
        await player.setProperty('panscan', next ? 1.0 : 0).catch(() => {});
        await player.showText(next ? '超宽屏裁切: 铺满' : '超宽屏裁切: 原比', 1500);
      } else if (cmd === 'qy-open-power-sleep-menu') {
        const curSleep = sleepTimer.state();
        const audioOnly = playbackSession.isAudioOnlyVideo();
        await player.sendUoscMenu({
          type: 'qy-power-sleep',
          title: '睡眠定时与省电模式 (Z)',
          items: [
            {
              title: audioOnly ? '关闭纯听剧模式（恢复视频画面）' : '开启纯听剧省电模式 (vid=no)',
              hint: audioOnly ? '开启中' : '关闭',
              active: audioOnly,
              value: ['script-message', 'qy-toggle-audio-only'],
            },
            {
              title: '睡眠定时：关闭',
              active: !curSleep.active,
              value: ['script-message', 'qy-set-sleep', '0'],
            },
            {
              title: '睡眠定时：播完本集自动停播',
              active: curSleep.active && curSleep.mode === 'end-of-item',
              value: ['script-message', 'qy-set-sleep', 'end-of-item'],
            },
            ...[15, 30, 60].map((min) => ({
              title: `睡眠定时：${min} 分钟`,
              active: curSleep.active && curSleep.minutes === min,
              value: ['script-message', 'qy-set-sleep', String(min)],
            })),
          ],
        });
      } else if (cmd === 'qy-set-sleep' && args[1] !== undefined) {
        const raw = args[1] === 'end-of-item' ? 'end-of-item' : Number(args[1]);
        sleepTimer.set(raw);
        const st = sleepTimer.state();
        await player.showText(
          !st.active
            ? '已关闭睡眠定时'
            : st.mode === 'end-of-item'
              ? '睡眠定时：播完本集后自动停播'
              : `睡眠定时：${st.minutes} 分钟后暂停`,
          1800
        );
      } else if (cmd === 'qy-toggle-audio-only') {
        await setAudioOnlyVideoMode(!playbackSession.isAudioOnlyVideo());
      } else if (cmd === 'qy-mpv-escape') {
        if (autoNext.isPending()) {
          autoNext.cancel('user');
          await player.showText('已取消自动连播', 1500);
        } else {
          await player.setProperty('fullscreen', false).catch(() => {});
        }
      } else if (cmd === 'qy-mpv-enter') {
        if (autoNext.isPending()) {
          autoNext.fireNow();
        }
      } else if (cmd === 'qy-danmaku-toggle') {
        const cur = danmaku.getSettings();
        const next = danmaku.saveSettings({ enabled: !cur.enabled });
        await danmaku.applyToMpv();
        await player.showText(next.enabled ? '弹幕渲染: 开启' : '弹幕渲染: 关闭', 1500);
      } else if (cmd === 'qy-open-danmaku-menu') {
        await player.sendUoscMenu(buildDanmakuUoscMenu(danmaku.getSettings(), danmaku.getCommentCount()));
      } else if (cmd === 'qy-danmaku-area' && args[1]) {
        const next = danmaku.saveSettings({ displayArea: args[1] as DanmakuSettings['displayArea'] });
        await danmaku.applyToMpv();
        await player.showText(`弹幕显示区域: ${next.displayArea}`, 1500);
      } else if (cmd === 'qy-danmaku-opacity' && args[1]) {
        const delta = Number.parseFloat(args[1]);
        const cur = danmaku.getSettings();
        const next = danmaku.saveSettings({ opacity: cur.opacity + (Number.isFinite(delta) ? delta : 0) });
        await danmaku.applyToMpv();
        await player.showText(`弹幕不透明度: ${Math.round(next.opacity * 100)}%`, 1500);
      } else if (cmd === 'qy-danmaku-offset' && args[1]) {
        const delta = Number.parseFloat(args[1]);
        const cur = danmaku.getSettings();
        const next = danmaku.saveSettings({
          timeOffset: cur.timeOffset + (Number.isFinite(delta) ? delta : 0),
        });
        await danmaku.applyToMpv();
        await player.showText(
          `弹幕时间偏移: ${next.timeOffset >= 0 ? '+' : ''}${next.timeOffset.toFixed(1)}s`,
          1500
        );
      } else if (cmd === 'qy-danmaku-block-fixed') {
        const cur = danmaku.getSettings();
        const next = danmaku.saveSettings({ blockTopBottom: !cur.blockTopBottom });
        await danmaku.applyToMpv();
        await player.showText(next.blockTopBottom ? '已屏蔽顶/底固定弹幕' : '已显示顶/底固定弹幕', 1500);
      } else if (cmd === 'qy-open-cheatsheet-menu') {
        const rawG = decodeConfigValue(storage.getConfig('shortcuts'));
        const rawM = decodeConfigValue(storage.getConfig('mpv-shortcuts'));
        const sheet = buildShortcutCheatsheet({
          globalOverrides: typeof rawG === 'object' && rawG !== null ? (rawG as Record<string, string>) : {},
          mpvOverrides: typeof rawM === 'object' && rawM !== null ? (rawM as Record<string, string>) : {},
          isMac: process.platform === 'darwin',
        });
        await player.sendUoscMenu(buildCheatsheetUoscMenu(sheet));
      }
    } catch {
      // client-message 容错
    }
  });
}
