import { app, ipcMain } from 'electron';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'path';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok } from '../../shared/types';
import {
  normalizeDanmakuSettings,
  type DanmakuSettings,
} from '../../shared/danmaku-prefs';
import {
  fetchOnlineDanmaku,
  parseDanmakuFileContent,
  type DanmakuComment,
} from '../modules/danmaku/parser';
import { compileDanmakuAssEvents, serializeDanmakuTsv } from '../modules/danmaku/ass-compiler';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import type { PlayerCore } from '../modules/player-core';
import type { PlaybackStateManager } from '../modules/playback-state';
import { playbackSession } from '../modules/playback-state/playback-session';
import type { LicenseService } from '../modules/license';

export interface DanmakuController {
  getSettings: () => DanmakuSettings;
  saveSettings: (patch: Partial<DanmakuSettings>) => DanmakuSettings;
  applyToMpv: () => Promise<void>;
  autoLoadForVideo: (
    mediaContext:
      | {
          mediaType?: string;
          mediaId?: string;
          title?: string;
          seriesName?: string;
          seasonNumber?: number;
          episodeNumber?: number;
        }
      | undefined,
    filePath: string,
    expectedSeq?: number
  ) => Promise<void>;
  clearForMusic: () => void;
  getCommentCount: () => number;
}

export interface RegisterDanmakuDeps {
  db: Database.Database;
  storage: Storage;
  player: PlayerCore;
  playbackStateManager: PlaybackStateManager | null;
  licenseService: LicenseService;
}

/** 注册实时弹幕 IPC 处理器并返回弹幕控制器（供播放加载与 uosc 菜单联动）。 */
export function registerDanmakuHandlers(deps: RegisterDanmakuDeps): DanmakuController {
  const { db, storage, player, playbackStateManager, licenseService } = deps;

  const danmakuDir = join(app.getPath('userData'), 'danmaku');
  const danmakuTsvPath = join(danmakuDir, 'active.tsv');
  let activeComments: DanmakuComment[] = [];
  let activeLabel: string | null = null;

  const getSettings = (): DanmakuSettings =>
    normalizeDanmakuSettings(decodeConfigValue(storage.getConfig('danmaku.settings')));

  const saveSettings = (patch: Partial<DanmakuSettings>): DanmakuSettings => {
    const next = normalizeDanmakuSettings({ ...getSettings(), ...patch });
    storage.setConfig('danmaku.settings', encodeConfigValue(next));
    return next;
  };

  const applyToMpv = async (): Promise<void> => {
    if (!player.isReady() || playbackSession.isMpvMusicActive()) return;
    const settings = getSettings();
    await player.sendScriptMessage('qy-danmaku-enable', settings.enabled ? '1' : '0');
    if (activeComments.length === 0) {
      await player.sendScriptMessage('qy-danmaku-clear');
      return;
    }
    await mkdir(danmakuDir, { recursive: true });
    const compiled = compileDanmakuAssEvents(activeComments, settings);
    await writeFile(danmakuTsvPath, serializeDanmakuTsv(compiled), 'utf8');
    await player.sendScriptMessage('qy-danmaku-load', danmakuTsvPath);
  };

  const clearForMusic = (): void => {
    activeComments = [];
    activeLabel = null;
    void player.sendScriptMessage('qy-danmaku-clear');
  };

  const autoLoadForVideo: DanmakuController['autoLoadForVideo'] = async (
    mediaContext,
    filePath,
    expectedSeq
  ) => {
    if (expectedSeq !== undefined && expectedSeq !== playbackSession.getLoadSeq()) return;
    activeComments = [];
    activeLabel = null;
    if (player.isReady()) {
      await player.sendScriptMessage('qy-danmaku-clear');
    }
    const settings = getSettings();
    if (!settings.enabled || !settings.autoMatch) return;
    const cacheKey = `${mediaContext?.mediaType ?? 'local'}:${mediaContext?.mediaId ?? filePath}`;
    const comments = await fetchOnlineDanmaku(
      {
        title: mediaContext?.title,
        seriesName: mediaContext?.seriesName,
        seasonNumber: mediaContext?.seasonNumber,
        episodeNumber: mediaContext?.episodeNumber,
        path: filePath,
      },
      { baseUrl: settings.apiBaseUrl, db, cacheKey }
    ).catch(() => []);
    if (expectedSeq !== undefined && expectedSeq !== playbackSession.getLoadSeq()) return;
    if (comments.length === 0) return;
    activeComments = comments;
    activeLabel = `在线匹配 (${comments.length} 条)`;
    await applyToMpv();
  };

  ipcMain.handle(IPC_CHANNELS.DANMAKU.GET_SETTINGS, () => ok(getSettings()));

  ipcMain.handle(IPC_CHANNELS.DANMAKU.SET_SETTINGS, async (_event, patch: Partial<DanmakuSettings>) => {
    if (patch?.enabled === true) {
      const gate = licenseService.requireFeature('danmaku');
      if (!gate.ok) return gate;
    }
    const next = saveSettings(patch ?? {});
    await applyToMpv();
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.DANMAKU.GET_STATUS, () =>
    ok({ count: activeComments.length, label: activeLabel })
  );

  ipcMain.handle(IPC_CHANNELS.DANMAKU.CLEAR, async () => {
    activeComments = [];
    activeLabel = null;
    if (player.isReady()) await player.sendScriptMessage('qy-danmaku-clear');
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.DANMAKU.IMPORT_FILE, async () => {
    const gate = licenseService.requireFeature('danmaku');
    if (!gate.ok) return gate;
    const { dialog } = await import('electron');
    const picked = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: '弹幕文件 (XML/JSON)', extensions: ['xml', 'json'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return err('CANCELLED', '已取消选择弹幕文件');
    }
    const MAX_DANMAKU_BYTES = 20 * 1024 * 1024;
    const fileStat = await stat(picked.filePaths[0]);
    if (fileStat.size > MAX_DANMAKU_BYTES) {
      return err('VALIDATION_FAILED', '弹幕文件过大（上限 20MB）');
    }
    const content = await readFile(picked.filePaths[0], 'utf8');
    const comments = parseDanmakuFileContent(content);
    if (comments.length === 0) {
      return err('INVALID_RESPONSE', '未解析到有效弹幕条目');
    }
    activeComments = comments;
    activeLabel = picked.filePaths[0].split(/[\\/]/).pop() ?? '本地弹幕';
    await applyToMpv();
    return ok({ count: comments.length, label: activeLabel });
  });

  ipcMain.handle(IPC_CHANNELS.DANMAKU.MATCH_CURRENT, async () => {
    const gate = licenseService.requireFeature('danmaku');
    if (!gate.ok) return gate;
    const snap = playbackStateManager?.getMediaSnapshot();
    if (!snap || playbackSession.isMpvMusicActive()) {
      return err('UNAVAILABLE', '当前没有正在播放的视频');
    }
    const settings = getSettings();
    const comments = await fetchOnlineDanmaku(
      {
        title: snap.title ?? undefined,
        seriesName: snap.seriesName ?? undefined,
        seasonNumber: snap.seasonNumber ?? undefined,
        episodeNumber: snap.episodeNumber ?? undefined,
        path: snap.mediaId,
      },
      { baseUrl: settings.apiBaseUrl, db, cacheKey: `${snap.mediaType}:${snap.mediaId}` }
    );
    activeComments = comments;
    activeLabel = comments.length > 0 ? '在线匹配' : null;
    await applyToMpv();
    return ok({ count: comments.length, label: activeLabel });
  });

  return {
    getSettings,
    saveSettings,
    applyToMpv,
    autoLoadForVideo,
    clearForMusic,
    getCommentCount: () => activeComments.length,
  };
}
