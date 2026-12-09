import { app, ipcMain, type BrowserWindow } from 'electron';
import { join, posix, win32 } from 'path';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { isServerLibraryProvider } from '../../shared/source-capabilities';
import { err, isMediaRef, ok, type VideoPlaylistItemInput } from '../../shared/types';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import type { Storage } from '../modules/storage/db';
import { createVideoPlaylistService } from '../modules/storage/video-playlists';
import type { PlayerCore } from '../modules/player-core';
import type { PlaybackStateManager } from '../modules/playback-state';
import { formatBookmarkTime, type createBookmarkStore } from '../modules/playback-state/bookmarks';
import { bindServerById, resolvePlayback } from '../modules/player-core/playback-resolver';
import { isMpvMusicActive } from '../modules/playback-engine/music-active';
import type { LicenseService } from '../modules/license';
import type { SecretStore, StreamHeaderCache } from '../modules/security/secret-store';
import type { StreamRouteCache } from '../modules/security/stream-route-cache';
import { createClient } from '../modules/online-connector';
import {
  detectExternalPlayers,
  launchExternalPlayer,
  type ExternalPlayerId,
} from '../modules/platform/external-players';
import {
  castToDlnaDevice,
  discoverDlnaDevices,
  DlnaMediaRelay,
  stopDlnaDevice,
} from '../modules/dlna/ssdp-soap';
import { OfflineDownloadManager } from '../modules/downloads/download-manager';
import { TraktSyncService } from '../modules/sync/trakt-service';
import { DoubanExperimentalProvider } from '../plugins/douban/provider';
import { registerShutdownHook } from '../modules/platform/lifecycle';

export interface BookmarkKey {
  mediaType: string;
  mediaId: string;
  serverId: number;
}

export interface RegisterExtrasDeps {
  db: Database.Database;
  storage: Storage;
  secretStore: SecretStore;
  licenseService: LicenseService;
  player: PlayerCore;
  playbackStateManager: PlaybackStateManager;
  streamHeaders: StreamHeaderCache;
  streamRoutes: StreamRouteCache;
  bookmarkStore: ReturnType<typeof createBookmarkStore>;
  resolveBookmarkKey: (snap: { mediaType: string; mediaId: string; serverId?: number | null }) => BookmarkKey;
  headerLinesToRecord: (lines?: string[]) => Record<string, string> | undefined;
  getMainWindow?: () => BrowserWindow | null;
}

/** 注册书签、自定义片单、外部播放器、DLNA、离线下载、Trakt 与豆瓣实验插件 IPC 处理器。 */
export function registerExtrasHandlers(
  deps: RegisterExtrasDeps
): { stopDlnaRelay: () => void; pauseAllDownloads: () => void } {
  const {
    db,
    storage,
    secretStore,
    licenseService,
    player,
    playbackStateManager,
    streamHeaders,
    streamRoutes,
    bookmarkStore,
    resolveBookmarkKey,
    headerLinesToRecord,
    getMainWindow,
  } = deps;

  // ---- 视频打点书签 (BOOKMARKS) ----
  ipcMain.handle(
    IPC_CHANNELS.BOOKMARKS.LIST,
    (_event, mediaType: string, mediaId: string, serverId = 0) => {
      if (!mediaType || !mediaId) return ok([]);
      return ok(bookmarkStore.list(mediaType, mediaId, serverId || 0));
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.BOOKMARKS.ADD,
    async (
      _event,
      input: { mediaType: string; mediaId: string; serverId?: number; positionSec: number; label?: string }
    ) => {
      if (!input?.mediaType || !input?.mediaId) {
        return err('VALIDATION_FAILED', '书签参数不合法');
      }
      let posSec = input.positionSec;
      if (!Number.isFinite(posSec) || posSec < 0) {
        const snap = playbackStateManager.getMediaSnapshot();
        const key = snap && !isMpvMusicActive() ? resolveBookmarkKey(snap) : null;
        if (!key || key.mediaType !== input.mediaType || key.mediaId !== input.mediaId) {
          return err('UNAVAILABLE', '当前未在播放该视频，请在 MPV 窗口内按 B 键打点');
        }
        const rawPos = await player.getProperty('time-pos');
        posSec = typeof rawPos === 'number' && Number.isFinite(rawPos) ? rawPos : player.getState().currentTime;
      }
      return ok(
        bookmarkStore.add({
          mediaType: input.mediaType,
          mediaId: input.mediaId,
          serverId: input.serverId ?? 0,
          positionSec: posSec,
          label: input.label,
        })
      );
    }
  );

  ipcMain.handle(IPC_CHANNELS.BOOKMARKS.RENAME, (_event, id: number, label: string) => {
    if (!Number.isInteger(id) || id <= 0 || !label?.trim()) {
      return err('VALIDATION_FAILED', '书签名称不能为空');
    }
    return ok(bookmarkStore.rename(id, label));
  });

  ipcMain.handle(IPC_CHANNELS.BOOKMARKS.REMOVE, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效书签 ID');
    return ok(bookmarkStore.remove(id));
  });

  ipcMain.handle(
    IPC_CHANNELS.BOOKMARKS.JUMP,
    async (_event, input: { mediaType: string; mediaId: string; positionSec: number }) => {
      if (!input?.mediaType || !input?.mediaId || !Number.isFinite(input.positionSec)) {
        return err('VALIDATION_FAILED', '跳转参数不合法');
      }
      const snap = playbackStateManager.getMediaSnapshot();
      const key = snap && !isMpvMusicActive() ? resolveBookmarkKey(snap) : null;
      if (player.isReady() && key && key.mediaType === input.mediaType && key.mediaId === input.mediaId) {
        await player.seek(Math.max(0, input.positionSec), 'absolute').catch(() => undefined);
        await player.showText(`已跳转至书签 ${formatBookmarkTime(input.positionSec)}`, 1500).catch(() => undefined);
        return ok({ seeked: true });
      }
      return ok({ seeked: false });
    }
  );

  // ---- 影视自定义片单（QYP4-003，与音乐歌单 playlists 表物理隔离）----
  const videoPlaylists = createVideoPlaylistService(db);
  ipcMain.handle(IPC_CHANNELS.VIDEO_PLAYLIST.LIST, () => ok(videoPlaylists.list()));
  ipcMain.handle(IPC_CHANNELS.VIDEO_PLAYLIST.CREATE, (_event, args: { name: string }) => {
    try {
      return ok(videoPlaylists.create(args?.name ?? ''));
    } catch (e) {
      return err('VALIDATION_FAILED', e instanceof Error ? e.message : '创建片单失败');
    }
  });
  ipcMain.handle(IPC_CHANNELS.VIDEO_PLAYLIST.RENAME, (_event, args: { id: number; name: string }) => {
    try {
      videoPlaylists.rename(args.id, args?.name ?? '');
      return ok({ renamed: true });
    } catch (e) {
      return err('VALIDATION_FAILED', e instanceof Error ? e.message : '重命名失败');
    }
  });
  ipcMain.handle(IPC_CHANNELS.VIDEO_PLAYLIST.DELETE, (_event, args: { id: number }) => {
    videoPlaylists.delete(args.id);
    return ok({ deleted: true });
  });
  ipcMain.handle(IPC_CHANNELS.VIDEO_PLAYLIST.GET_ITEMS, (_event, args: { id: number }) =>
    ok(videoPlaylists.getItems(args.id))
  );
  ipcMain.handle(
    IPC_CHANNELS.VIDEO_PLAYLIST.ADD_ITEMS,
    (_event, args: { id: number; items: VideoPlaylistItemInput[] }) => {
      try {
        const added = videoPlaylists.addItems(args.id, args.items ?? []);
        return ok({ added });
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : '加入片单失败');
      }
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.VIDEO_PLAYLIST.REMOVE_ITEM,
    (_event, args: { id: number; position: number }) => {
      videoPlaylists.removeItem(args.id, args.position);
      return ok({ removed: true });
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.VIDEO_PLAYLIST.REORDER,
    (_event, args: { id: number; from: number; to: number }) => {
      videoPlaylists.reorder(args.id, args.from, args.to);
      return ok({ reordered: true });
    }
  );

  // ---- QYP4-019: 外部播放器与局域网 DLNA 投屏 ----
  const dlnaMediaRelay = new DlnaMediaRelay();
  let activeDlnaControlUrl: string | null = null;

  ipcMain.handle(IPC_CHANNELS.EXTERNAL_PLAYER.LIST, () => {
    try {
      const savedCustom = decodeConfigValue(storage.getConfig('playback.externalPlayerPath'));
      const customPath = typeof savedCustom === 'string' ? savedCustom : undefined;
      return ok(detectExternalPlayers({ customPath }));
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '探测外部播放器失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.EXTERNAL_PLAYER.LAUNCH,
    (
      _event,
      input: {
        playerId?: ExternalPlayerId;
        customPath?: string;
        url?: string;
        startPosition?: number;
        title?: string;
        streamSessionId?: string;
      }
    ) => {
      if (!input?.playerId || typeof input.url !== 'string') {
        return err('VALIDATION_FAILED', '缺少外部播放器参数');
      }
      const savedCustom = decodeConfigValue(storage.getConfig('playback.externalPlayerPath'));
      const customPath =
        input.customPath ?? (typeof savedCustom === 'string' && savedCustom.trim() ? savedCustom : undefined);
      const stashedHeaders = input.streamSessionId ? streamHeaders.take(input.streamSessionId) : undefined;
      const result = launchExternalPlayer({
        playerId: input.playerId,
        customPath,
        url: input.url,
        startPosition: input.startPosition,
        title: input.title,
        headers: stashedHeaders ? stashedHeaders.split(/\r?\n/).filter(Boolean) : undefined,
      });
      if (!result.ok) {
        return err(result.code, result.message);
      }
      return ok({ path: result.path, pid: result.pid });
    }
  );

  ipcMain.handle(IPC_CHANNELS.DLNA.DISCOVER, async (_event, timeoutMs?: number) => {
    const gate = licenseService.requireFeature('dlna-cast');
    if (!gate.ok) return gate;
    try {
      const devices = await discoverDlnaDevices({
        timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : 2400,
      });
      return ok(devices);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : 'DLNA 设备发现失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.DLNA.CAST,
    async (
      _event,
      input: { controlUrl?: string; url?: string; title?: string; streamSessionId?: string }
    ) => {
      const gate = licenseService.requireFeature('dlna-cast');
      if (!gate.ok) return gate;
      if (!input?.controlUrl || typeof input.url !== 'string' || !input.url.trim()) {
        return err('VALIDATION_FAILED', '缺少 DLNA 设备或媒体地址');
      }
      try {
        const cleanUrl = input.url.trim();
        if (!/^https?:\/\//i.test(cleanUrl)) {
          const knownLocal = Boolean(storage.getLocalMediaByPath(cleanUrl));
          const knownDownload = Boolean(
            db
              .prepare(`SELECT 1 FROM offline_downloads WHERE file_path = ? AND status = 'completed' LIMIT 1`)
              .get(cleanUrl)
          );
          const localSources = db
            .prepare(`SELECT id, root FROM library_sources WHERE kind = 'local'`)
            .all() as Array<{ id: number; root: string }>;
          const fileExistsStmt = db.prepare(
            `SELECT 1 FROM media_files WHERE source_id = ? AND relative_path = ? LIMIT 1`
          );
          const knownCatalog = localSources.some((src) => {
            const isWinStyle = /^[a-zA-Z]:[\\/]/.test(src.root) || /^[a-zA-Z]:[\\/]/.test(cleanUrl);
            const pathImpl = isWinStyle ? win32 : posix;
            const rel = pathImpl.relative(src.root, cleanUrl);
            if (!rel || rel === '..' || rel.startsWith(`..${pathImpl.sep}`) || pathImpl.isAbsolute(rel)) {
              return false;
            }
            return Boolean(fileExistsStmt.get(src.id, rel.replace(/\\/g, '/')));
          });
          if (!knownLocal && !knownDownload && !knownCatalog) {
            return err('VALIDATION_FAILED', '仅允许投屏媒体库或离线下载中的受管本地文件');
          }
        }
        const stashedHeaders = input.streamSessionId ? streamHeaders.take(input.streamSessionId) : undefined;
        const headersRecord = headerLinesToRecord(
          stashedHeaders ? stashedHeaders.split(/\r?\n/).filter(Boolean) : undefined
        );
        const mediaUrl = await dlnaMediaRelay.expose({ url: cleanUrl, headers: headersRecord });
        await castToDlnaDevice({
          controlUrl: input.controlUrl,
          mediaUrl,
          title: input.title,
        });
        activeDlnaControlUrl = input.controlUrl;
        return ok({ mediaUrl, controlUrl: input.controlUrl });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : 'DLNA 推送起播失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.DLNA.STOP, async (_event, controlUrl?: string) => {
    if (!activeDlnaControlUrl) {
      const gate = licenseService.requireFeature('dlna-cast');
      if (!gate.ok) return gate;
    }
    const targetControlUrl = controlUrl ?? activeDlnaControlUrl;
    try {
      if (targetControlUrl) {
        await stopDlnaDevice({ controlUrl: targetControlUrl });
      }
      await dlnaMediaRelay.stop();
      activeDlnaControlUrl = null;
      return ok({ stopped: true });
    } catch (e) {
      await dlnaMediaRelay.stop();
      activeDlnaControlUrl = null;
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '停止 DLNA 投屏失败');
    }
  });

  // ---- QYP4-023: 离线下载中心 ----
  const defaultDownloadsDir = join(app.getPath('userData'), 'offline-downloads');
  const downloadManager = new OfflineDownloadManager(db, {
    getDownloadDir: () => {
      const configured = decodeConfigValue(storage.getConfig('downloads.dir'));
      return typeof configured === 'string' && configured.trim() ? configured.trim() : defaultDownloadsDir;
    },
    getQuotaBytes: () => {
      const raw = Number(decodeConfigValue(storage.getConfig('downloads.maxQuotaBytes')));
      return Number.isFinite(raw) && raw > 0 ? raw : 0;
    },
    resolveTarget: async ({ ref, mediaSourceId }) => {
      const resolved = await resolvePlayback(
        {
          db,
          storage,
          secretStore,
          streamHeaders,
          streamRoutes,
          getResumePosition: () => 0,
          createOnlineClient: createClient,
        },
        { ref, mode: 'direct', ...(mediaSourceId ? { mediaSourceId } : {}) }
      );
      if (resolved.kind === 'local-file') {
        throw new Error('该条目已存在本地或离线文件，无需重复下载');
      }
      const stashed = resolved.streamSessionId ? streamHeaders.take(resolved.streamSessionId) : undefined;
      return {
        url: resolved.url,
        headers: headerLinesToRecord(stashed ? stashed.split(/\r?\n/).filter(Boolean) : undefined),
        title: resolved.mediaContext.title,
      };
    },
    onProgress: (record) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.DOWNLOADS.ON_PROGRESS, record);
      }
    },
  });
  downloadManager.reconcileInterrupted();

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.LIST, () => ok(downloadManager.list()));
  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.STATS, () => ok(downloadManager.getStats()));

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.ENQUEUE, (_event, items: unknown[]) => {
    const gate = licenseService.requireFeature('offline-downloads');
    if (!gate.ok) return gate;
    if (!Array.isArray(items) || items.length === 0) {
      return err('VALIDATION_FAILED', '下载队列为空');
    }
    try {
      const valid = items.filter(
        (item): item is Parameters<OfflineDownloadManager['enqueue']>[0][number] =>
          Boolean(item && typeof item === 'object' && isMediaRef((item as { ref?: unknown }).ref))
      );
      if (valid.length === 0) return err('VALIDATION_FAILED', '未提供合法媒体引用');
      return ok(downloadManager.enqueue(valid));
    } catch (e) {
      return err('CONFLICT', e instanceof Error ? e.message : '加入下载队列失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.PAUSE, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效任务 ID');
    return ok(downloadManager.pause(id));
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.RESUME, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效任务 ID');
    return ok(downloadManager.resume(id));
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.REMOVE, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效任务 ID');
    return ok(downloadManager.remove(id));
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.PICK_DIR, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.[0]) return ok(null);
    const chosen = result.filePaths[0];
    storage.setConfig('downloads.dir', encodeConfigValue(chosen));
    return ok(chosen);
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.SET_QUOTA, (_event, quotaBytes: number) => {
    const clean = typeof quotaBytes === 'number' && Number.isFinite(quotaBytes) && quotaBytes >= 0 ? quotaBytes : 0;
    storage.setConfig('downloads.maxQuotaBytes', encodeConfigValue(clean));
    return ok({ quotaBytes: clean });
  });

  // ---- QYP4-024: Trakt 观影实时同步 ----
  const traktSync = new TraktSyncService(storage, secretStore);
  const traktProviderCache = new Map<
    string,
    {
      year?: number;
      providerIds?: Record<string, string | undefined>;
      seriesProviderIds?: Record<string, string | undefined>;
      episodeProviderIds?: Record<string, string | undefined>;
    }
  >();
  playbackStateManager.setOnTraktScrobble(async (action, snap) => {
    const status = traktSync.getStatus();
    if (!status.enabled || !status.connected) return;
    let extra = traktProviderCache.get(snap.mediaId);
    if (!extra && isServerLibraryProvider(snap.mediaType) && snap.serverId) {
      try {
        const binding = bindServerById(storage, secretStore, snap.serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const details = await client.getItemDetails(snap.mediaId);
        const rawIds = (details as { ProviderIds?: Record<string, string | undefined> } | undefined)?.ProviderIds;
        const seriesId = (details as { SeriesId?: string } | undefined)?.SeriesId;
        let seriesProviderIds: Record<string, string | undefined> | undefined;
        if (seriesId) {
          const seriesCacheKey = `series:${seriesId}`;
          const cachedSeries = traktProviderCache.get(seriesCacheKey);
          if (cachedSeries) {
            seriesProviderIds = cachedSeries.seriesProviderIds;
          } else {
            try {
              const seriesDetails = await client.getItemDetails(seriesId);
              seriesProviderIds = (seriesDetails as { ProviderIds?: Record<string, string | undefined> } | undefined)
                ?.ProviderIds;
              traktProviderCache.set(seriesCacheKey, { seriesProviderIds });
            } catch {
              // ignore series lookup failure
            }
          }
        }
        const isEpisode = Boolean(
          snap.seriesName || (snap.seasonNumber !== undefined && snap.episodeNumber !== undefined)
        );
        extra = isEpisode
          ? {
              year: details?.ProductionYear,
              seriesProviderIds,
              episodeProviderIds: rawIds,
            }
          : {
              year: details?.ProductionYear,
              providerIds: rawIds,
            };
        if (traktProviderCache.size > 64) {
          const oldest = traktProviderCache.keys().next().value;
          if (oldest !== undefined) traktProviderCache.delete(oldest);
        }
        traktProviderCache.set(snap.mediaId, extra);
      } catch {
        extra = {};
      }
    }
    await traktSync.scrobble(
      action,
      {
        mediaType: snap.mediaType,
        mediaId: snap.mediaId,
        title: snap.title,
        seriesName: snap.seriesName,
        seasonNumber: snap.seasonNumber,
        episodeNumber: snap.episodeNumber,
        year: extra?.year,
        providerIds: extra?.providerIds,
        seriesProviderIds: extra?.seriesProviderIds,
        episodeProviderIds: extra?.episodeProviderIds,
      },
      snap.progressPercent
    );
  });

  ipcMain.handle(IPC_CHANNELS.TRAKT.GET_STATUS, () => ok(traktSync.getStatus()));
  ipcMain.handle(IPC_CHANNELS.TRAKT.START_DEVICE_AUTH, async (_event, clientId: string) => {
    const gate = licenseService.requireFeature('trakt-sync');
    if (!gate.ok) return gate;
    try {
      return ok(await traktSync.startDeviceAuth(clientId));
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '获取 Trakt 设备授权码失败');
    }
  });
  ipcMain.handle(
    IPC_CHANNELS.TRAKT.POLL_DEVICE_TOKEN,
    async (_event, input: { clientId: string; clientSecret: string; deviceCode: string }) => {
      const gate = licenseService.requireFeature('trakt-sync');
      if (!gate.ok) return gate;
      try {
        return ok(await traktSync.pollDeviceToken(input));
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '检查 Trakt 授权状态失败');
      }
    }
  );
  ipcMain.handle(
    IPC_CHANNELS.TRAKT.SAVE_CREDENTIALS,
    async (_event, input: { clientId: string; accessToken: string; clientSecret?: string }) => {
      const gate = licenseService.requireFeature('trakt-sync');
      if (!gate.ok) return gate;
      const res = await traktSync.verifyAndSaveToken(input);
      return res.ok ? ok({ username: res.username }) : err('AUTH_REQUIRED', res.message);
    }
  );
  ipcMain.handle(IPC_CHANNELS.TRAKT.SET_ENABLED, (_event, enabled: boolean) => {
    if (enabled) {
      const gate = licenseService.requireFeature('trakt-sync');
      if (!gate.ok) return gate;
    }
    return ok(traktSync.setEnabled(Boolean(enabled)));
  });
  ipcMain.handle(IPC_CHANNELS.TRAKT.DISCONNECT, () => ok(traktSync.disconnect()));

  // ---- QYP4-025: 豆瓣评分与短评实验插件（严格遵循 ADR-0006，默认关闭，按需懒实例化）----
  let doubanProviderInstance: DoubanExperimentalProvider | null = null;
  const getDoubanProvider = (): DoubanExperimentalProvider => {
    if (!doubanProviderInstance) {
      doubanProviderInstance = new DoubanExperimentalProvider(db, storage);
    }
    return doubanProviderInstance;
  };
  ipcMain.handle(IPC_CHANNELS.DOUBAN.GET_STATUS, () => ok(getDoubanProvider().getStatus()));
  ipcMain.handle(IPC_CHANNELS.DOUBAN.SET_ENABLED, (_event, enabled: boolean) =>
    ok(getDoubanProvider().setEnabled(Boolean(enabled)))
  );
  ipcMain.handle(IPC_CHANNELS.DOUBAN.RESET_BREAKER, () => ok(getDoubanProvider().resetBreaker()));
  ipcMain.handle(IPC_CHANNELS.DOUBAN.CLEAR_CACHE, () => ok(getDoubanProvider().clearCache()));
  ipcMain.handle(
    IPC_CHANNELS.DOUBAN.LOOKUP,
    async (_event, input: { title?: string; year?: number }) => {
      const doubanProvider = getDoubanProvider();
      if (!doubanProvider.isEnabled()) {
        return ok(null);
      }
      if (!input?.title?.trim()) return ok(null);
      const res = await doubanProvider.lookupByTitle({
        title: input.title,
        ...(typeof input.year === 'number' ? { year: input.year } : {}),
      });
      if (!res.ok) {
        return err(res.code === 'DISABLED' ? 'UNAVAILABLE' : res.code, res.message);
      }
      return ok(res.data);
    }
  );

  const stopDlnaRelay = (): void => {
    activeDlnaControlUrl = null;
    void dlnaMediaRelay.stop();
  };
  const pauseAllDownloads = (): void => {
    downloadManager.pauseAllActive();
  };
  registerShutdownHook('dlna-relay', stopDlnaRelay);
  registerShutdownHook('offline-downloads', pauseAllDownloads);

  return {
    stopDlnaRelay,
    pauseAllDownloads,
  };
}
