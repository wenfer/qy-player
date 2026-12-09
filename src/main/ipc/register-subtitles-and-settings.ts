import { app, ipcMain, nativeTheme } from 'electron';
import { join } from 'path';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { isProtectedLicenseConfigKey } from '../../shared/license';
import { err, ok } from '../../shared/types';
import { normalizeSubtitleStyle, toMpvSubtitleProperties } from '../../shared/subtitle-style';
import { normalizeVideoAudioFx, videoAudioFilterFromMode } from '../../shared/video-playback-prefs';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import type { CatalogRepository } from '../modules/catalog/repository';
import type { LicenseService } from '../modules/license';
import type { PlayerCore } from '../modules/player-core';
import { playbackSession } from '../modules/playback-state/playback-session';
import { resolveEffectiveSubLang } from '../modules/playback-state/track-preferences';
import {
  attachOnlineLocalSubtitle,
  listOnlineLocalSubtitles,
  removeOnlineLocalSubtitle,
} from '../modules/media-operations/online-subtitles';
import { bindServerById } from '../modules/player-core/playback-resolver';
import { createClient } from '../modules/online-connector';
import {
  assertNotSecretConfigKey,
  resolveServerApiKey,
  type SecretStore,
} from '../modules/security/secret-store';

export interface RegisterSubtitlesAndSettingsDeps {
  storage: Storage;
  secretStore: SecretStore;
  catalogRepo: CatalogRepository;
  licenseService: LicenseService;
  player: PlayerCore;
  applyVideoTuningToMpv: () => Promise<void>;
}

/** 注册字幕远程/外挂操作、本地文件弹窗、观看历史、进度查询与设置读写 IPC 处理器。 */
export function registerSubtitlesAndSettingsHandlers(deps: RegisterSubtitlesAndSettingsDeps): void {
  const { storage, secretStore, catalogRepo, licenseService, player, applyVideoTuningToMpv } = deps;

  ipcMain.handle(
    IPC_CHANNELS.SUBTITLES.SEARCH_REMOTE,
    async (_event, serverId: number, itemId: string, language = 'zho') => {
      const gate = licenseService.requireFeature('online-subtitles');
      if (!gate.ok) return gate;
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      try {
        const binding = bindServerById(storage, secretStore, serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const items = await client.searchRemoteSubtitles(itemId, language);
        return ok(items);
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '搜索远程字幕失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SUBTITLES.DOWNLOAD_REMOTE,
    async (_event, serverId: number, itemId: string, subtitleId: string) => {
      const gate = licenseService.requireFeature('online-subtitles');
      if (!gate.ok) return gate;
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId || !subtitleId) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      try {
        const binding = bindServerById(storage, secretStore, serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        await client.downloadRemoteSubtitle(itemId, subtitleId);
        return ok(true);
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '下载字幕失败');
      }
    }
  );

  const onlineSubtitlesRoot = join(app.getPath('userData'), 'online-subtitles');

  ipcMain.handle(
    IPC_CHANNELS.SUBTITLES.LIST_ONLINE_LOCAL,
    (_event, serverType: string, serverId: number, itemId: string) => {
      if (!serverType || !Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return ok([]);
      }
      return ok(listOnlineLocalSubtitles(storage, serverType, serverId, itemId, onlineSubtitlesRoot));
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SUBTITLES.ATTACH_ONLINE_LOCAL,
    async (
      _event,
      input: { serverType: string; serverId: number; itemId: string; sourcePath: string }
    ) => {
      if (!input || !input.serverType || !Number.isInteger(input.serverId) || !input.itemId || !input.sourcePath) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const res = attachOnlineLocalSubtitle(storage, onlineSubtitlesRoot, input);
      if (!res.ok) return err('VALIDATION_FAILED', res.error.message);
      if (player.isReady() && playbackSession.getVideoSession()?.mediaId === input.itemId) {
        await player.addSubtitle(res.data.managedPath, 'select').catch(() => {});
      }
      return ok(res.data);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.SUBTITLES.REMOVE_ONLINE_LOCAL,
    (_event, serverType: string, serverId: number, itemId: string, subId: string) => {
      if (!serverType || !Number.isInteger(serverId) || !itemId || !subId) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const removed = removeOnlineLocalSubtitle(
        storage,
        serverType,
        serverId,
        itemId,
        subId,
        onlineSubtitlesRoot
      );
      return ok({ removed });
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.SET_STYLE, (_event, rawStyle: unknown) => {
    const next = normalizeSubtitleStyle(
      (typeof rawStyle === 'object' && rawStyle !== null ? rawStyle : {}) as Record<string, unknown>
    );
    storage.setConfig('subtitle.style', encodeConfigValue(next));
    if (player.isReady() && !playbackSession.isMpvMusicActive()) {
      for (const [prop, val] of Object.entries(toMpvSubtitleProperties(next))) {
        void player.setProperty(prop, val).catch(() => {});
      }
    }
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.LIBRARY.OPEN_FILE, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'm2ts', 'ts', 'flv', 'webm'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.LIBRARY.OPEN_FOLDER, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    });
    if (result.canceled) return [];

    const path = await import('path');
    const fsPromises = await import('fs/promises');
    const videoExts = new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.m2ts', '.ts', '.flv', '.webm']);

    const scanDir = async (dir: string): Promise<string[]> => {
      const files: string[] = [];
      try {
        const entries = await fsPromises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            files.push(...(await scanDir(fullPath)));
          } else if (entry.isFile() && videoExts.has(path.extname(entry.name).toLowerCase())) {
            files.push(fullPath);
          }
        }
      } catch {
        // Ignore inaccessible directories
      }
      return files;
    };

    return scanDir(result.filePaths[0]);
  });

  ipcMain.handle(
    IPC_CHANNELS.LIBRARY.GET_RECENTLY_PLAYED,
    (_event, limit?: number, opts?: { localOnly?: boolean }) => {
      return storage.getWatchHistory(limit, opts);
    }
  );

  ipcMain.handle(IPC_CHANNELS.LIBRARY.CLEAR_HISTORY, (_event, opts?: { localOnly?: boolean }) => {
    storage.clearWatchHistory(opts);
  });

  ipcMain.handle(IPC_CHANNELS.LIBRARY.DELETE_HISTORY, (_event, mediaType: string, mediaId: string) => {
    storage.deleteWatchHistory(mediaType, mediaId);
  });

  ipcMain.handle(
    IPC_CHANNELS.LIBRARY.CLEAR_ITEM_PROGRESS,
    (_event, args: { provider: string; itemId: string; sourceId?: number }) => {
      try {
        if (args.provider === 'catalog') {
          const itemIdNum = Number(args.itemId);
          if (Number.isInteger(itemIdNum) && itemIdNum > 0) {
            catalogRepo.upsertUserState({ itemId: itemIdNum, position: 0, isFinished: false });
          }
          return ok({ cleared: true });
        }
        storage.deleteWatchHistory(args.provider, args.itemId);
        return ok({ cleared: true });
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : '清除进度失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.PROGRESS.GET, (_event, mediaType: string, mediaId: string) => {
    return storage.getProgress(mediaType, mediaId);
  });

  // Settings handlers (secret config keys never cross the IPC boundary)
  ipcMain.handle(IPC_CHANNELS.SETTINGS.GET, (_event, key: string) => {
    assertNotSecretConfigKey(key);
    if (isProtectedLicenseConfigKey(key)) throw new Error('授权配置受保护，请使用授权接口操作');
    return decodeConfigValue(storage.getConfig(key));
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.SET, (_event, key: string, value: unknown) => {
    assertNotSecretConfigKey(key);
    if (isProtectedLicenseConfigKey(key)) throw new Error('授权配置受保护，请使用授权接口操作');
    if (
      key.startsWith('online.subtitles.') ||
      key === 'downloads.dir' ||
      key.startsWith('lx_music.') ||
      key === 'window.memory' ||
      key.startsWith('trakt.') ||
      key === 'music.nowPlaying' ||
      key === 'music.durationScanVersion'
    ) {
      throw new Error('内部受管配置键禁止通过通用设置接口覆盖');
    }
    storage.setConfig(key, encodeConfigValue(value));
    if (key === 'playback.hwdec' && typeof value === 'string') {
      void player.setHwdec(value);
    }
    if (key === 'playback.preferredAudioLang' && typeof value === 'string' && player.isReady()) {
      void player.setProperty('alang', value).catch(() => {});
    }
    if (key === 'playback.preferredSubLang' && typeof value === 'string' && player.isReady()) {
      void player.setProperty('slang', resolveEffectiveSubLang(value)).catch(() => {});
    }
    if (
      (key === 'playback.bufferPreset' ||
        key === 'playback.toneMapping' ||
        key === 'playback.videoAudioChannels' ||
        key === 'playback.audioSpdif' ||
        key === 'playback.videoAudioFx' ||
        key === 'playback.colorPreset' ||
        key === 'playback.videoRotate' ||
        key === 'playback.videoHflip' ||
        key === 'playback.videoPanscan' ||
        key === 'playback.rememberSpeed') &&
      player.isReady() &&
      !playbackSession.isMpvMusicActive()
    ) {
      if (key === 'playback.rememberSpeed') {
        if (value !== true) {
          void player.setProperty('speed', 1).catch(() => {});
        }
      } else {
        void applyVideoTuningToMpv();
      }
      if (key === 'playback.videoAudioFx') {
        void player.setProperty('af', videoAudioFilterFromMode(normalizeVideoAudioFx(value))).catch(() => {});
      }
    }
    if (key === 'ui.theme') {
      nativeTheme.themeSource =
        value === 'dark' || value === 'light' || value === 'system' ? value : 'system';
    }
  });
}

export { resolveServerApiKey };
