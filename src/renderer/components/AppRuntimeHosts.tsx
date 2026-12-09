import { useEffect, useRef } from 'react';
import WindowProfileHost from './WindowProfileHost';
import EpisodeShortcutHost from './EpisodeShortcutHost';
import NextEpisodeCountdown from './NextEpisodeCountdown';
import { MediaSessionHost } from '../player/media-session-bridge';
import { useAppModeStore } from '../stores/app-mode-store';
import { useSleepTimerStore } from '../stores/sleep-timer-store';
import { useCompactModeStore } from '../stores/compact-mode-store';
import { usePlayerStore } from '../stores/player-store';
import { attachMusicMpvBridge, useMusicPlaybackStore } from '../stores/music-playback-store';
import { useResourceStore } from '../stores/resource-store';
import { useThemeStore } from '../stores/theme-store';
import { useLicenseStore } from '../stores/license-store';
import { useToastStore } from '../stores/toast-store';
import { playEpisodeChoice } from '../utils/play-episode';
import type { NextEpisodeChoice } from '../stores/auto-next-store';

/**
 * Auto-next host (QYP2-035): the countdown overlay lives app-wide; firing
 * goes through the same resolvePlayback + loadFile path as manual play,
 * with explicit 0 (下一集从 0 开始, §12.2/§12.3).
 */
export function AutoNextHost() {
  const handlePlayNext = (choice: NextEpisodeChoice) => {
    void playEpisodeChoice(choice);
  };
  return <NextEpisodeCountdown onPlayNext={handlePlayNext} />;
}

/**
 * 睡眠定时宿主（P2）：权威状态在主进程，这里只负责在应用启动时同步一次
 * 并挂上「到点」事件桥（音乐/视频通用，不依赖任何页面是否打开）。
 */
function SleepTimerHost() {
  const init = useSleepTimerStore((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);
  return null;
}

/**
 * 精简模式宿主（QYP3-035）：手动进入由按钮触发；这里负责「播放音频时自动进入」
 * （设置项 `playback.autoCompact`）与「音乐会话结束后自动还原」。
 */
export function CompactModeHost() {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const prevEngine = useRef<string | null>(null);

  useEffect(() => {
    const was = prevEngine.current;
    prevEngine.current = engine;

    if (engine && !was) {
      if (useCompactModeStore.getState().compact) return;
      void Promise.resolve(window.electronAPI.getSettings?.('playback.autoCompact'))
        .then((v) => {
          if (v === true || v === 'true') useCompactModeStore.getState().enter();
        })
        .catch(() => undefined);
      return;
    }

    if (!engine && was && useCompactModeStore.getState().compact) {
      useCompactModeStore.getState().exit();
    }
  }, [engine]);

  return null;
}

/**
 * 当前播放的音乐宿主（QYP3-053）：启动时读回上次的曲目与进度，恢复播放条，
 * 并幂等挂载 mpv 状态桥。
 */
function NowPlayingHost() {
  const init = useMusicPlaybackStore((s) => s.initNowPlaying);
  useEffect(() => {
    attachMusicMpvBridge();
    void init();
  }, [init]);
  return null;
}

/**
 * 音乐会话按模式收尾（QYP3-068p）：回到影视模式即结束音乐会话。
 */
function MusicSessionModeHost() {
  const mode = useAppModeStore((s) => s.mode);
  const hasSession = useMusicPlaybackStore((s) => s.engine !== null || s.restored);
  useEffect(() => {
    if (mode === 'video' && hasSession) useMusicPlaybackStore.getState().endSession();
  }, [mode, hasSession]);
  return null;
}

function ResourceHost() {
  useEffect(() => {
    useResourceStore.getState().init();
  }, []);
  return null;
}

function ThemeHost() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void useThemeStore.getState().init().then((off) => {
      if (active) cleanup = off;
      else off();
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);
  return null;
}

function LicenseHost() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void useLicenseStore.getState().init().then((off) => {
      if (active) cleanup = off;
      else off();
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);
  return null;
}

function PlayerStateHost() {
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onPlayerStateChange?.((state: unknown) => {
      const s = state as Record<string, unknown>;
      const store = usePlayerStore.getState();
      if (typeof s.currentTime === 'number') store.setCurrentTime(s.currentTime);
      if (typeof s.isPlaying === 'boolean') store.setPlaying(s.isPlaying);
      if (typeof s.eof === 'boolean' && s.eof) store.setPlaying(false);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);
  return null;
}

function MusicCommandHost() {
  useEffect(() => {
    const off = window.electronAPI.onMusicCommand?.((command: string) => {
      const s = useMusicPlaybackStore.getState();
      if (command === 'toggle') {
        if (s.engine) {
          if (s.isPlaying) s.pause();
          else s.resume();
        } else if (s.restored) {
          void s.resumeRestored();
        }
      } else if (command === 'next') {
        void s.next();
      } else if (command === 'prev') {
        void s.prev();
      } else if (command === 'favorite') {
        if (!s.current || s.current.id <= 0) return;
        const trackId = s.current.id;
        void (async () => {
          try {
            const favRes = (await window.electronAPI.getMusicFavorites(200)) as {
              ok?: boolean;
              data?: { tracks?: Array<{ id: number }> };
            };
            const currentlyFav = (favRes?.data?.tracks ?? []).some((t) => t.id === trackId);
            const nextFav = !currentlyFav;
            const res = (await window.electronAPI.setMusicFavorite(trackId, nextFav)) as {
              ok?: boolean;
            };
            if (res?.ok === false) throw new Error('failed');
            window.dispatchEvent(
              new CustomEvent('qy:music-favorite-changed', {
                detail: { trackId, isFavorite: nextFav },
              })
            );
            useToastStore.getState().addToast(nextFav ? '已收藏' : '已取消收藏', 'success');
          } catch {
            useToastStore.getState().addToast('收藏失败，请重试', 'error');
          }
        })();
      }
    });
    return () => {
      if (typeof off === 'function') off();
    };
  }, []);
  return null;
}

/** 渲染层全局运行时宿主收敛入口：统一窗口形态、主题/授权与播放会话订阅。 */
export function AppRuntimeHosts() {
  return (
    <>
      <CompactModeHost />
      <WindowProfileHost />
      <ResourceHost />
      <ThemeHost />
      <LicenseHost />
      <PlayerStateHost />
      <NowPlayingHost />
      <SleepTimerHost />
      <MediaSessionHost />
      <MusicSessionModeHost />
      <EpisodeShortcutHost />
      <MusicCommandHost />
    </>
  );
}
