import { ipcMain, app, nativeTheme } from 'electron';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { isProtectedLicenseConfigKey } from '../../shared/license';
import { LicenseService } from '../modules/license';
import { PlayerCore, formatMediaTitle } from '../modules/player-core';
import { getDatabase, createStorage } from '../modules/storage/db';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import { PlaybackStateManager, extractTitleFromPath } from '../modules/playback-state';
import {
  applySeriesTrackPreferences,
  buildDualSubUoscMenu,
  buildSeriesPreferenceScope,
  createTrackPreferenceStore,
  resolveEffectiveSubLang,
  type MpvTrackInfo,
} from '../modules/playback-state/track-preferences';
import {
  buildQualityUoscMenu,
  shouldAutoFallbackToTranscode,
  switchVideoQualitySession,
  type ActiveVideoSession,
} from '../modules/playback-state/quality-controller';
import {
  buildBookmarksUoscMenu,
  createBookmarkStore,
  formatBookmarkTime,
  injectServerChaptersIfMissing,
} from '../modules/playback-state/bookmarks';
import {
  extractBestTrickplayInfo,
  shouldThrottleThumbfast,
} from '../modules/playback-state/trickplay';
import {
  buildCheatsheetUoscMenu,
  buildShortcutCheatsheet,
} from '../../shared/shortcut-cheatsheet';
import { getQualityPreset } from '../../shared/quality-presets';
import { normalizeSubtitleStyle, toMpvSubtitleProperties } from '../../shared/subtitle-style';
import {
  buildMpvVideoTuningProperties,
  normalizeAudioSpdif,
  normalizeBufferPreset,
  normalizeToneMapping,
  normalizeVideoAudioChannels,
  normalizeVideoAudioFx,
  videoAudioFilterFromMode,
  type VideoPlaybackTuning,
} from '../../shared/video-playback-prefs';
import {
  COLOR_FILTER_PRESETS,
  buildMpvColorProperties,
  buildMpvTransformProperties,
  buildVideoEnhanceUoscMenu,
  clampPlaybackSpeed,
  nextVideoRotate,
  normalizeColorFilterPreset,
  normalizeVideoRotate,
} from '../../shared/video-transform-prefs';
import {
  buildDanmakuUoscMenu,
  normalizeDanmakuSettings,
  type DanmakuSettings,
} from '../../shared/danmaku-prefs';
import {
  fetchOnlineDanmaku,
  parseDanmakuFileContent,
  type DanmakuComment,
} from '../modules/danmaku/parser';
import { compileDanmakuAssEvents, serializeDanmakuTsv } from '../modules/danmaku/ass-compiler';
import { parseStreamUrl } from '../modules/playback-engine/stream-protocol';
import { registerCatalogHandlers } from './register-catalog';
import { registerExtrasHandlers } from './register-extras';
import { registerLxMusicHandlers } from './register-lx-music';
import { registerMusicLibraryHandlers } from './register-music-library';
import { getActiveServerClients, registerOnlineHandlers } from './register-online';
import { registerRemoteMountsHandlers } from './register-remote-mounts';
import { registerSubsonicHandlers } from './register-subsonic';
import { registerSystemHandlers } from './register-system';
import {
  attachOnlineLocalSubtitle,
  injectOnlineLocalSubtitles,
  listOnlineLocalSubtitles,
  removeOnlineLocalSubtitle,
} from '../modules/media-operations/online-subtitles';
import { createClient } from '../modules/online-connector';
import {
  assertNotSecretConfigKey,
  createSecretStore,
  createStreamHeaderCache,
  migrateServerTokensToSecretStore,
  resolveServerApiKey,
} from '../modules/security/secret-store';
import { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import type { SecretStore, StreamHeaderCache } from '../modules/security/secret-store';
import {
  createStreamRouteCache,
  type StreamRouteCache,
} from '../modules/security/stream-route-cache';
import { LocalSourceAdapter } from '../modules/library-sources/local-source';
import { searchOpenListMounts } from '../modules/remote-mounts/tree-service';
import { createCatalogRepository } from '../modules/catalog/repository';
import { err, ok, isMediaRef, type ActionResult } from '../../shared/types';
import {
  bindServerById,
  findCatalogItemId,
  injectAttachedSubtitles,
  parseWebDavMediaId,
  resolvePlayback,
  ResolverError,
} from '../modules/player-core/playback-resolver';
import { mediaProbeService } from '../modules/media-probe';
import {
  CacheManager,
  MUSIC_SPECTRUM_QUOTA_BYTES,
} from '../modules/cache/cache-manager';
import { MusicSpectrumService } from '../modules/music-spectrum';
import { registerAudioSourceProvider } from '../modules/playback-engine/audio-url';
import { mpvAudioFilterFromEq, sanitizeEqGains } from '../modules/playback-engine/equalizer';
import {
  mpvAudioChainFromFx,
  sanitizeAudioFx,
  type AudioChainPayload,
} from '../modules/playback-engine/audio-fx';
import { createAfHotUpdate } from '../modules/playback-engine/af-hot-update';
import { normalizeReplayGain, type ReplayGainChain } from '../modules/playback-engine/replaygain';
import {
  clearMusicSession,
  isMpvMusicActive,
  isMusicSessionActive,
  setMpvMusicActive,
} from '../modules/playback-engine/music-active';
import { SleepTimer } from '../modules/ui-shell/sleep-timer';
import { getResourcePressure } from '../modules/ui-shell/resource-guard';
import { registerCoversPartition, registerLyricsPartition } from '../modules/library-scanner/cover-service';
import {
  createUnifiedQueryService,
  type OnlineContinueInput,
} from '../modules/catalog/unified-query';
import {
  AutoNextController,
  wireAutoNext,
} from '../modules/playback-state/auto-next';
import { SkipController, parseMediaSegments, type SkipSegment } from '../modules/playback-state/skip-segments';
import type { ProbeItemInput } from '../../shared/types/media-info';

export let playbackStateManager: PlaybackStateManager | null = null;

/**
 * 离线频谱服务（QYP3-050）：mpv 音源的频谱由主进程后台用 ffmpeg 预算。
 * 退出时由 `cancelMusicSpectrum()` 同步杀掉正在跑的解码（Electron 的
 * will-quit 不 await 异步清理）。
 */
export let musicSpectrum: MusicSpectrumService | null = null;

export function cancelMusicSpectrum(): void {
  musicSpectrum?.cancelAll();
}

let dlnaStopHook: (() => void) | null = null;

export function stopDlnaRelay(): void {
  dlnaStopHook?.();
}

let downloadsPauseHook: (() => void) | null = null;

export function pauseActiveDownloads(): void {
  downloadsPauseHook?.();
}

let lxCleanupHook: (() => void) | null = null;
export function cleanupLxMusic(): void {
  lxCleanupHook?.();
}

function headerLinesToRecord(lines?: string[]): Record<string, string> | undefined {
  if (!lines || lines.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isLocalFilePath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:\\/.test(path) || path.startsWith('file://');
}

export interface IpcHandlerDeps {
  /**
   * qy-stream 路由表（QYP3-037）：与主进程入口注册的协议处理器共用同一实例。
   * 未注入时自查一份（测试/独立启动场景）。
   */
  streamRoutes?: StreamRouteCache;
  /** 静态资源路由池（Subsonic 封面 / Trickplay 雪碧图），与音频池隔离防 LRU 驱逐。 */
  assetRoutes?: StreamRouteCache;
  /** 单例密钥存储，与协议层封面认证共享。 */
  secretStore?: SecretStore;
}

let notifyPressureToPlayer: ((pressure: 'normal' | 'busy' | 'critical') => void) | null = null;
export function syncResourcePressureToActivePlayer(pressure: 'normal' | 'busy' | 'critical'): void {
  notifyPressureToPlayer?.(pressure);
}

export function registerIpcHandlers(
  player: PlayerCore,
  getMainWindow?: () => import('electron').BrowserWindow | null,
  deps: IpcHandlerDeps = {}
): void {
  const db = getDatabase();
  const storage = createStorage(db);

  const licenseService = new LicenseService({
    storage,
    appVersion: app.getVersion(),
    onChange: (status) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.LICENSE.ON_CHANGE, status);
      }
    },
  });

  // Secret storage: one-time legacy token migration happens here so that
  // plaintext api_key columns are cleared as soon as the app starts.
  // Failure must never block app startup: the legacy column stays as-is and
  // the next launch retries. The log must not contain the token itself.
  const secretStore = deps.secretStore ?? createSecretStore(db);
  try {
    migrateServerTokensToSecretStore(db, storage.getServers(), secretStore);
  } catch (err) {
    console.error('[SECRET-MIGRATION] 服务器令牌迁移失败，将在下次启动重试:', err instanceof Error ? err.message : err);
  }

  // Stream headers are stashed main-side; renderers only see session ids.
  const streamHeaders: StreamHeaderCache = createStreamHeaderCache();
  // qy-stream 路由表（QYP3-037）：可重复读取（一首歌多次 Range 请求），
  // 与 mpv 用的单次消费 streamHeaders 是两套语义。
  const streamRoutes: StreamRouteCache = deps.streamRoutes ?? createStreamRouteCache();
  const assetRoutes: StreamRouteCache =
    deps.assetRoutes ?? createStreamRouteCache({ maxEntries: 512, ttlMs: 2 * 60 * 60 * 1000 });

  // QYP3-019：歌词缓存目录（扫描期从标签透传落盘，人工可编辑 → 受保护）
  const lyricsDir = join(app.getPath('userData'), 'lyrics');

  // Initialize playback state manager. WebDAV progress keys bypass the
  // phase-1 tables (media_type CHECK) into catalog_user_state; the key
  // format is `<sourceId>:<relativePath>` (see PlaybackResolver).
  const catalogRepo = createCatalogRepository(db);
  playbackStateManager = new PlaybackStateManager(
    player,
    storage,
    {
      save: (mediaType, mediaId, position, duration, isFinished) => {
        if (mediaType !== 'webdav') return;
        const parsed = parseWebDavMediaId(mediaId);
        if (!parsed) return;
        const file = catalogRepo.getFileByPath(parsed.sourceId, parsed.relativePath);
        if (!file) return;
        catalogRepo.upsertUserState({ itemId: file.item_id, position, duration, isFinished });
      },
      getResumePosition: (mediaType, mediaId) => {
        if (mediaType !== 'webdav') return 0;
        const parsed = parseWebDavMediaId(mediaId);
        if (!parsed) return 0;
        const file = catalogRepo.getFileByPath(parsed.sourceId, parsed.relativePath);
        if (!file) return 0;
        const state = catalogRepo.getUserState(file.item_id);
        if (!state) return 0;
        if (state.duration && state.position / state.duration > 0.9) return 0;
        return state.position;
      },
    },
    // QYP3-053：mpv 本次加载的是音乐 → 不写播放历史（服务器回传保留）
    () => isMpvMusicActive()
  );
  playbackStateManager.init();

  lxCleanupHook = registerLxMusicHandlers({ db, streamRoutes, getMainWindow });

  // Auto-next (QYP2-035, plan §12.3): registered AFTER playback-state's eof
  // saver, so the final progress save always runs before the countdown
  // starts (EventEmitter listener order). markLoaded is called from the
  // LOAD_FILE handlers; the renderer owns "is there a next episode".
  const readCountdownMs = (): number => {
    const raw = decodeConfigValue(storage.getConfig('playback.autoNextCountdownSec'));
    const sec = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(15, Math.max(3, Math.round(raw))) : 5;
    return sec * 1000;
  };

  const autoNext = new AutoNextController({
    getCountdownMs: readCountdownMs,
    isEnabled: () => storage.getConfig('playback.autoNext') !== 'false',
    isBlockedBySleep: () => sleepTimer.isEndOfItem(),
    onBlockedBySleep: () => {
      sleepTimer.consumeEndOfItem();
    },
    onCountdownTick: (secondsLeft) => {
      void player.showText(
        `即将播放下一集 (${secondsLeft}s) · Enter 立即切集 · Esc 取消`,
        1200
      );
    },
    broadcast: (event) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.AUTO_NEXT.EVENT, event);
      }
    },
  });
  wireAutoNext(player, autoNext);

  // 剧集跳过片头/片尾（segments：Jellyfin MediaSegments；剧集限定，
  // 片头默认开、片尾默认关；永不阻塞播放——fetch 失败即无分段）。
  const skipController = new SkipController({
    isEnabled: (type) =>
      type === 'intro'
        ? storage.getConfig('playback.skipIntro') !== 'false'
        : storage.getConfig('playback.skipOutro') === 'true',
    getDefaultSkipSec: () => {
      const rawIntro = decodeConfigValue(storage.getConfig('playback.defaultIntroSec'));
      const rawOutro = decodeConfigValue(storage.getConfig('playback.defaultOutroSec'));
      return {
        introSec:
          typeof rawIntro === 'number' && Number.isFinite(rawIntro)
            ? Math.min(300, Math.max(0, rawIntro))
            : 0,
        outroSec:
          typeof rawOutro === 'number' && Number.isFinite(rawOutro)
            ? Math.min(300, Math.max(0, rawOutro))
            : 0,
      };
    },
    onSkip: ({ type, seekTo }) => {
      void player.seek(seekTo).catch(() => {});
      void player.showText(type === 'intro' ? '已跳过片头' : '已跳过片尾');
    },
  });
  player.on('time-pos', (pos: number) => {
    skipController.onTime(pos, player.getState().duration || undefined);
  });

  // ------------------------------------------------------------------
  // 睡眠定时（P2）：到点暂停播放（音乐/视频通用）
  // ------------------------------------------------------------------
  const sleepTimer = new SleepTimer({
    now: () => Date.now(),
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (handle) => clearTimeout(handle),
    onExpire: () => {
      autoNext.cancel('user');
      if (player.isReady()) void player.pause().catch(() => {});
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.SLEEP.ON_EXPIRED);
      }
    },
  });

  // 纯听剧省电模式（QYP4-016）：动态切换视频渲染 vid=no/auto，保持音频与 10s 进度同步
  let audioOnlyVideoMode = false;
  const resetAudioOnlyVideoMode = (): void => {
    if (!audioOnlyVideoMode) return;
    audioOnlyVideoMode = false;
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.PLAYER.ON_AUDIO_ONLY_CHANGE, { active: false, title: null });
    }
  };
  player.on('eof', resetAudioOnlyVideoMode);
  player.on('disconnect', resetAudioOnlyVideoMode);
  player.on('crashed', resetAudioOnlyVideoMode);

  const setAudioOnlyVideoMode = async (enabled: boolean): Promise<boolean> => {
    const snap = playbackStateManager?.getMediaSnapshot();
    if (enabled && (!player.isReady() || isMpvMusicActive() || !snap)) {
      return false;
    }
    audioOnlyVideoMode = Boolean(enabled);
    if (player.isReady() && !isMpvMusicActive()) {
      await player.setVideoWindowForMusic(audioOnlyVideoMode);
      await player.showText(
        audioOnlyVideoMode ? '已进入纯听剧省电模式（可在主窗口恢复画面）' : '已恢复视频画面播放',
        1800
      );
    }
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.PLAYER.ON_AUDIO_ONLY_CHANGE, {
        active: audioOnlyVideoMode,
        title: snap?.title ?? null,
      });
    }
    return true;
  };

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_AUDIO_ONLY, () => {
    const snap = playbackStateManager?.getMediaSnapshot();
    const hasActiveVideo = Boolean(player.isReady() && !isMpvMusicActive() && snap);
    return ok({
      active: audioOnlyVideoMode && hasActiveVideo,
      hasActiveVideo,
      title: snap?.title ?? null,
    });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.SET_AUDIO_ONLY, async (_event, enabled: boolean) => {
    if (enabled) {
      const gate = licenseService.requireFeature('audio-only');
      if (!gate.ok) return gate;
    }
    const snap = playbackStateManager?.getMediaSnapshot();
    if (enabled && (!player.isReady() || isMpvMusicActive() || !snap)) {
      return err('UNAVAILABLE', '当前没有正在播放的视频');
    }
    await setAudioOnlyVideoMode(Boolean(enabled));
    return ok({ active: audioOnlyVideoMode });
  });

  // qy-file://audio 协议桥注册（QYP3-010）
  registerAudioSourceProvider((sourceId) => {
    const source = catalogRepo.getSource(sourceId);
    if (!source || source.kind !== 'local') return undefined;
    return LocalSourceAdapter.fromSource(sourceId, source.root);
  });

  const cacheManager = new CacheManager();
  cacheManager.register(
    { id: 'probe', description: '技术信息探测缓存（内存 LRU+TTL）', rootDir: null, quota: { maxEntries: 256 }, sweepable: false },
    []
  );
  cacheManager.register(
    {
      id: 'subtitles',
      description: '人工导入字幕（受保护，永不清扫）',
      rootDir: join(app.getPath('userData'), 'subtitles'),
      quota: {},
      sweepable: false,
    },
    []
  );
  registerCoversPartition(cacheManager, join(app.getPath('userData'), 'covers'));
  cacheManager.register(
    {
      id: 'image-cache',
      description: '在线媒体库海报与封面磁盘缓存（mtime-LRU）',
      rootDir: join(app.getPath('userData'), 'image-cache'),
      quota: { maxBytes: 256 * 1024 * 1024 },
      sweepable: true,
    },
    []
  );
  registerLyricsPartition(cacheManager, lyricsDir);
  cacheManager.register(
    {
      id: 'online-subtitles',
      description: '在线视频挂载本地字幕（受保护，永不清扫）',
      rootDir: join(app.getPath('userData'), 'online-subtitles'),
      quota: {},
      sweepable: false,
    },
    []
  );

  const spectrumDir = join(app.getPath('userData'), 'music-spectrum');
  cacheManager.register(
    {
      id: 'music-spectrum',
      description: '离线频谱（mpv 音源，ffmpeg 预算；可清扫后重算）',
      rootDir: spectrumDir,
      quota: { maxBytes: MUSIC_SPECTRUM_QUOTA_BYTES },
      sweepable: true,
    },
    []
  );
  musicSpectrum = new MusicSpectrumService({
    dir: spectrumDir,
    quotaBytes: MUSIC_SPECTRUM_QUOTA_BYTES,
    sweep: () => cacheManager.sweepToQuota('music-spectrum', MUSIC_SPECTRUM_QUOTA_BYTES),
    onSettled: (event) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.MUSIC.ON_SPECTRUM_READY, event);
      }
    },
  });

  const qosMetrics = new QosMetricsCollector();
  player.on('buffering', (isBuffering: boolean) => {
    qosMetrics.recordPauseForCache(isBuffering);
  });
  player.on('file-loaded', () => {
    qosMetrics.markFileLoaded();
  });

  registerSystemHandlers({
    db,
    storage,
    player,
    licenseService,
    cacheManager,
    qosMetrics,
    autoNext,
    getMainWindow,
  });

  registerMusicLibraryHandlers({
    db,
    storage,
    secretStore,
    licenseService,
    catalogRepo,
    lyricsDir,
    sleepTimer,
    getMusicSpectrum: () => musicSpectrum,
  });

  const remoteMountStore = registerRemoteMountsHandlers({
    db,
    secretStore,
    licenseService,
    catalogRepo,
  });

  // ---- Unified cross-source queries (QYP2-036, plan §11/§16.4) ----
  const unified = createUnifiedQueryService({
    db,
    remoteContinueWatching: () => {
      const enabledMounts = new Set(remoteMountStore.list().filter((m) => m.enabled).map((m) => m.id));
      const historyRows = storage.getWatchHistory(60);
      return historyRows
        .filter((row) => {
          if (row.media_type !== 'openlist' && row.media_type !== 'webdav-tree' && row.media_type !== '115') {
            return false;
          }
          if (!row.position || row.position < 30) return false;
          if (row.duration && row.duration > 0 && row.position / row.duration > 0.9) return false;
          if (row.media_type === 'openlist' || row.media_type === '115') {
            const colon = row.media_id.indexOf(':');
            const idNum = colon > 0 ? Number(row.media_id.slice(0, colon)) : 0;
            if (!enabledMounts.has(idNum)) return false;
          }
          return true;
        })
        .map((row) => {
          const colon = row.media_id.indexOf(':');
          const sourceId = colon > 0 ? Number(row.media_id.slice(0, colon)) : 1;
          const itemId = colon > 0 ? row.media_id.slice(colon + 1) : row.media_id;
          return {
            ref: {
              provider: row.media_type as 'openlist' | 'webdav-tree' | '115',
              sourceId: Number.isInteger(sourceId) && sourceId > 0 ? sourceId : 1,
              itemId,
            },
            title: row.title || itemId,
            kind: 'video',
            position: row.position ?? 0,
            ...(row.duration ? { duration: row.duration } : {}),
            updatedAt: (row.watched_at ?? 0) * 1000,
          };
        });
    },
    remoteSearch: async (query: string) => {
      return searchOpenListMounts(remoteMountStore.list('openlist'), secretStore, query);
    },
    onlineContinueWatching: async () => {
      const clients = getActiveServerClients(storage, secretStore);
      const settled = await Promise.allSettled(
        clients.map(async ({ config, client }) => {
          const items = await client.getContinueWatching();
          return items.map((item): OnlineContinueInput => {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const imageItemId = !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
            return {
              provider: config.type as 'jellyfin' | 'emby',
              serverId: config.id,
              itemId: item.Id,
              title: item.Name,
              kind: item.Type,
              year: item.ProductionYear,
              rating: item.CommunityRating,
              positionTicks: item.UserData?.PlaybackPositionTicks,
              runtimeTicks: item.RunTimeTicks,
              primaryTag,
              ...(imageItemId ? { imageItemId } : {}),
              updatedAt: item.UserData?.LastPlayedDate ? Date.parse(item.UserData.LastPlayedDate) || 0 : 0,
              seriesName: item.SeriesName,
              seasonNumber: item.ParentIndexNumber,
              episodeNumber: item.IndexNumber,
            };
          });
        })
      );
      const rows: OnlineContinueInput[] = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') rows.push(...res.value);
        else console.error(`[UNIFIED] 服务器 ${clients[idx].config.name} 继续观看失败:`, res.reason instanceof Error ? res.reason.message : res.reason);
      });
      return rows;
    },
    onlineSearch: async (query: string) => {
      const clients = getActiveServerClients(storage, secretStore);
      const settled = await Promise.allSettled(
        clients.map(async ({ config, client }) => {
          const items = await client.getItems(undefined, {
            searchTerm: query,
            includeItemTypes: 'Movie,Series,Episode',
            recursive: true,
            limit: 100,
          });
          return items.map((item): OnlineContinueInput => {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const imageItemId = !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
            return {
              provider: config.type as 'jellyfin' | 'emby',
              serverId: config.id,
              itemId: item.Id,
              title: item.Name,
              kind: item.Type,
              year: item.ProductionYear,
              rating: item.CommunityRating,
              primaryTag,
              ...(imageItemId ? { imageItemId } : {}),
              seriesName: item.SeriesName,
              seasonNumber: item.ParentIndexNumber,
              episodeNumber: item.IndexNumber,
            };
          });
        })
      );
      const rows: OnlineContinueInput[] = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') rows.push(...res.value);
        else console.error(`[UNIFIED] 服务器 ${clients[idx].config.name} 搜索失败:`, res.reason instanceof Error ? res.reason.message : res.reason);
      });
      return rows;
    },
    onlineRecent: async () => {
      const clients = getActiveServerClients(storage, secretStore);
      const settled = await Promise.allSettled(
        clients.map(async ({ config, client }) => {
          const items = await client.getItems(undefined, {
            sortBy: 'DateCreated',
            sortOrder: 'Descending',
            includeItemTypes: 'Movie,Series',
            recursive: true,
            limit: 50,
          });
          return items.map((item): OnlineContinueInput => {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const imageItemId = !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
            return {
              provider: config.type as 'jellyfin' | 'emby',
              serverId: config.id,
              itemId: item.Id,
              title: item.Name,
              kind: item.Type,
              year: item.ProductionYear,
              rating: item.CommunityRating,
              primaryTag,
              ...(imageItemId ? { imageItemId } : {}),
              updatedAt: item.DateCreated ? Date.parse(item.DateCreated) || 0 : 0,
            };
          });
        })
      );
      const rows: OnlineContinueInput[] = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') rows.push(...res.value);
        else console.error(`[UNIFIED] 服务器 ${clients[idx].config.name} 最近添加失败:`, res.reason instanceof Error ? res.reason.message : res.reason);
      });
      return rows;
    },
    onlineNextUp: async () => {
      const clients = getActiveServerClients(storage, secretStore);
      const settled = await Promise.allSettled(
        clients.map(async ({ config, client }) => {
          const items = await client.getNextUp(20);
          return items.map((item): OnlineContinueInput => {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const imageItemId = !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
            return {
              provider: config.type as 'jellyfin' | 'emby',
              serverId: config.id,
              itemId: item.Id,
              title: item.Name,
              kind: item.Type,
              year: item.ProductionYear,
              rating: item.CommunityRating,
              primaryTag,
              ...(imageItemId ? { imageItemId } : {}),
              seriesName: item.SeriesName,
              seasonNumber: item.ParentIndexNumber,
              episodeNumber: item.IndexNumber,
            };
          });
        })
      );
      const rows: OnlineContinueInput[] = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') rows.push(...res.value);
        else console.error(`[UNIFIED] 服务器 ${clients[idx].config.name} Next Up 失败:`, res.reason instanceof Error ? res.reason.message : res.reason);
      });
      return rows;
    },
    onlineBoxSets: async () => {
      const clients = getActiveServerClients(storage, secretStore);
      const settled = await Promise.allSettled(
        clients.map(async ({ config, client }) => {
          const items = await client.getBoxSets(20);
          return items.map((item): OnlineContinueInput => {
            const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
            const imageItemId = !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
            return {
              provider: config.type as 'jellyfin' | 'emby',
              serverId: config.id,
              itemId: item.Id,
              title: item.Name,
              kind: item.Type || 'BoxSet',
              year: item.ProductionYear,
              rating: item.CommunityRating,
              primaryTag,
              ...(imageItemId ? { imageItemId } : {}),
              updatedAt: item.DateCreated ? Date.parse(item.DateCreated) || 0 : 0,
            };
          });
        })
      );
      const rows: OnlineContinueInput[] = [];
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled') rows.push(...res.value);
        else console.error(`[UNIFIED] 服务器 ${clients[idx].config.name} 合集失败:`, res.reason instanceof Error ? res.reason.message : res.reason);
      });
      return rows;
    },
  });

  ipcMain.handle(IPC_CHANNELS.UNIFIED.CONTINUE_WATCHING, async (_event, limit: unknown) => {
    const clean = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 40;
    return ok(await unified.continueWatching(clean));
  });

  ipcMain.handle(IPC_CHANNELS.UNIFIED.RECENT, async (_event, limit: unknown) => {
    const clean = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 24;
    return ok(await unified.recent(clean));
  });

  ipcMain.handle(IPC_CHANNELS.UNIFIED.SEARCH, async (_event, query: unknown, page: unknown) => {
    if (typeof query !== 'string') return err('VALIDATION_FAILED', '搜索词不合法');
    const clean = typeof page === 'number' && page >= 1 ? Math.floor(page) : 1;
    return ok(await unified.search(query, clean));
  });

  ipcMain.handle(IPC_CHANNELS.UNIFIED.NEXT_UP, async (_event, limit: unknown) => {
    const clean = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 20;
    return ok(await unified.nextUp(clean));
  });

  ipcMain.handle(IPC_CHANNELS.UNIFIED.BOX_SETS, async (_event, limit: unknown) => {
    const clean = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 20;
    return ok(await unified.boxSets(clean));
  });

  // Player handlers
  /**
   * loadfile 时设下的 ReplayGain（QYP3-068v）。音效热更新要原样带回去——
   * `applyMusicAudioChain` 收到 null 会顺手设 `replaygain=no`，等于调一次
   * 音效就把用户的 ReplayGain 关了。
   */
  let lastMusicReplayGain: ReplayGainChain | null = null;

  // ---- 音效链热更新（QYP3-068v）----
  // 防抖与"没变就不发"的判定住在 af-hot-update（那段状态机有两条隐蔽的
  // 错误分支，独立成单元才有用例）。这里只负责门禁与 mpv 调用。
  const MPV_AF_DEBOUNCE_MS = 120;
  const afHot = createAfHotUpdate(MPV_AF_DEBOUNCE_MS, (chain) => {
    void player.applyMusicAudioChain(chain, lastMusicReplayGain);
  });

  /** 视频加载：把音乐留下的 af / replaygain 一起复位（afHot 也一起归零）。 */
  const clearMusicChain = async (nextAf = ''): Promise<void> => {
    afHot.reset();
    await player.applyMusicAudioChain(nextAf, null).catch(() => {});
  };

  const readVideoTuning = (): VideoPlaybackTuning => ({
    bufferPreset: normalizeBufferPreset(decodeConfigValue(storage.getConfig('playback.bufferPreset'))),
    toneMapping: normalizeToneMapping(decodeConfigValue(storage.getConfig('playback.toneMapping'))),
    audioChannels: normalizeVideoAudioChannels(decodeConfigValue(storage.getConfig('playback.videoAudioChannels'))),
    audioSpdif: normalizeAudioSpdif(decodeConfigValue(storage.getConfig('playback.audioSpdif'))),
    videoAudioFx: normalizeVideoAudioFx(decodeConfigValue(storage.getConfig('playback.videoAudioFx'))),
  });

  /** 视频会话应用缓冲预设/HDR色调映射/声道/夜间对白增强/调色与变换（与音乐 EQ 严格隔离）。 */
  const applyVideoTuningToMpv = async (): Promise<void> => {
    const tuning = readVideoTuning();
    const videoAf = videoAudioFilterFromMode(tuning.videoAudioFx);
    await clearMusicChain(videoAf);
    const colorPreset = normalizeColorFilterPreset(decodeConfigValue(storage.getConfig('playback.colorPreset')));
    const rotate = normalizeVideoRotate(decodeConfigValue(storage.getConfig('playback.videoRotate')));
    const hflip = decodeConfigValue(storage.getConfig('playback.videoHflip')) === true;
    const panscan = decodeConfigValue(storage.getConfig('playback.videoPanscan')) === true;
    const rememberSpeed = decodeConfigValue(storage.getConfig('playback.rememberSpeed')) === true;
    const speed = rememberSpeed
      ? clampPlaybackSpeed(decodeConfigValue(storage.getConfig('playback.lastSpeed')))
      : 1;
    const props: Record<string, string | number> = {
      ...buildMpvVideoTuningProperties(tuning),
      ...buildMpvColorProperties(colorPreset),
      ...buildMpvTransformProperties({ rotate, hflip, panscan }),
      speed,
    };
    for (const [prop, val] of Object.entries(props)) {
      await player.setProperty(prop, val).catch(() => {});
    }
  };

  player.on('speed-change', (spd: number) => {
    if (isMpvMusicActive()) return;
    if (decodeConfigValue(storage.getConfig('playback.rememberSpeed')) === true) {
      storage.setConfig('playback.lastSpeed', encodeConfigValue(clampPlaybackSpeed(spd)));
    }
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.APPLY_AUDIO_CHAIN, (_event, raw: unknown) => {
    // 门禁：af 跨 loadfile 持久，没有这道门就会把音效挂到视频上
    if (!isMpvMusicActive()) return ok({ applied: false, reason: 'not-music-session' });
    const chain = mpvAudioChainFromFx(sanitizeAudioFx(raw)) ?? '';
    if (chain.length > 0) {
      const gate = licenseService.requireFeature('audio-fx');
      if (!gate.ok) return gate;
    }
    return afHot.request(chain) === 'unchanged'
      ? ok({ applied: false, reason: 'unchanged' })
      : ok({ applied: true, debounced: true });
  });

  const trackPrefStore = createTrackPreferenceStore(db);
  let activePreferenceScope: string | null = null;
  let suppressTrackRecordUntil = 0;
  let activeVideoSession: ActiveVideoSession | null = null;
  let fileLoadSeq = 0;

  const runQualitySwitch = async (targetPresetId: string, isFallback = false): Promise<string | null> => {
    const session = activeVideoSession;
    if (!session || (session.mediaType !== 'jellyfin' && session.mediaType !== 'emby') || !session.serverId) {
      await player.showText('当前媒体不支持切换转码清晰度', 1800);
      return null;
    }
    return switchVideoQualitySession(
      session,
      targetPresetId,
      {
        getCurrentTime: async () => {
          const prop = await player.getProperty('time-pos');
          return typeof prop === 'number' && Number.isFinite(prop)
            ? prop
            : player.getState().currentTime;
        },
        stopRemoteSession: async (cur, posSec) => {
          if (!cur.serverId || !cur.playSessionId) return;
          const binding = bindServerById(storage, secretStore, cur.serverId);
          const client = createClient({
            type: binding.type,
            baseUrl: binding.baseUrl,
            apiKey: binding.apiKey,
            userId: binding.userId,
          });
          const curPreset = getQualityPreset(cur.qualityPreset);
          await client.reportProgress(
            cur.mediaId,
            cur.mediaSourceId || cur.mediaId,
            Math.floor(posSec * 10000000),
            true,
            false,
            curPreset.mode === 'transcode' ? 'Transcode' : 'DirectPlay',
            cur.playSessionId
          );
        },
        resolveNewStream: async (cur, presetId) => {
          const resolution = await resolvePlayback(
            {
              db,
              storage,
              secretStore,
              streamHeaders,
              streamRoutes,
              getResumePosition: () => 0,
              createOnlineClient: createClient,
            },
            {
              ref: {
                provider: cur.mediaType as 'jellyfin' | 'emby',
                serverId: cur.serverId!,
                itemId: cur.mediaId,
              },
              qualityPreset: presetId,
              mediaSourceId: cur.mediaSourceId,
            }
          );
          const httpHeaders = resolution.streamSessionId
            ? streamHeaders.take(resolution.streamSessionId)
            : undefined;
          let playSessionId: string | null = null;
          try {
            const parsed = new URL(resolution.url);
            playSessionId = parsed.searchParams.get('PlaySessionId');
          } catch {
            // ignore URL parse error
          }
          return {
            url: resolution.url,
            httpHeaders,
            playSessionId: playSessionId ?? randomUUID(),
            mediaSourceId: resolution.mediaContext.mediaSourceId,
          };
        },
        reloadAtPosition: async (url, posSec, httpHeaders, updated) => {
          playbackStateManager?.setCurrentMedia(
            updated.mediaType,
            updated.mediaId,
            updated.mediaContext.title,
            updated.mediaContext.seriesName,
            undefined,
            updated.mediaContext.seasonNumber,
            updated.mediaContext.episodeNumber,
            updated.mediaSourceId,
            updated.playSessionId ?? undefined,
            updated.serverId
          );
          if (updated.serverId && updated.playSessionId) {
            try {
              const binding = bindServerById(storage, secretStore, updated.serverId);
              const client = createClient({
                type: binding.type,
                baseUrl: binding.baseUrl,
                apiKey: binding.apiKey,
                userId: binding.userId,
              });
              const curPreset = getQualityPreset(updated.qualityPreset);
              void client
                .reportPlayingStart(
                  updated.mediaId,
                  updated.mediaSourceId || updated.mediaId,
                  updated.playSessionId,
                  curPreset.mode === 'transcode' ? 'Transcode' : 'DirectPlay'
                )
                .catch(() => {});
            } catch {
              // 静默：上报失败不阻塞切流
            }
          }
          const mediaTitle = formatMediaTitle(updated.mediaContext, url);
          await player.loadFile(url, posSec, httpHeaders, mediaTitle);
        },
        showOsd: (text) => player.showText(text, 2200),
      },
      { isFallback }
    );
  };

  player.on('end-file', (evt: { reason?: string }) => {
    if (shouldAutoFallbackToTranscode(activeVideoSession, evt)) {
      void runQualitySwitch('1080p-6m', true).catch(() => {});
    }
  });

  player.on('track-change', async (evt: { kind: 'aid' | 'sid' | 'secondary-sid' | 'sub-delay'; value: unknown }) => {
    if (!activePreferenceScope || Date.now() < suppressTrackRecordUntil) return;
    try {
      if (evt.kind === 'sub-delay') {
        if (typeof evt.value === 'number' && Number.isFinite(evt.value)) {
          trackPrefStore.upsert(activePreferenceScope, { subDelay: evt.value });
        }
        return;
      }
      const tracks = (await player.getTracks()) as MpvTrackInfo[];
      if (evt.kind === 'aid' && typeof evt.value === 'number') {
        const track = tracks.find((t) => t.type === 'audio' && t.id === evt.value);
        if (track) {
          trackPrefStore.upsert(activePreferenceScope, {
            audioLang: track.lang ?? null,
            audioTitle: track.title ?? null,
          });
        }
      } else if (evt.kind === 'sid') {
        if (evt.value === false || evt.value === 'no' || evt.value === 0) {
          trackPrefStore.upsert(activePreferenceScope, { subLang: null, subTitle: null });
        } else if (typeof evt.value === 'number') {
          const track = tracks.find((t) => t.type === 'sub' && t.id === evt.value);
          if (track) {
            trackPrefStore.upsert(activePreferenceScope, {
              subLang: track.lang ?? null,
              subTitle: track.title ?? null,
            });
          }
        }
      } else if (evt.kind === 'secondary-sid') {
        if (evt.value === false || evt.value === 'no' || evt.value === 0) {
          trackPrefStore.upsert(activePreferenceScope, {
            secondarySubLang: null,
            secondarySubTitle: null,
          });
        } else if (typeof evt.value === 'number') {
          const track = tracks.find((t) => t.type === 'sub' && t.id === evt.value);
          if (track) {
            trackPrefStore.upsert(activePreferenceScope, {
              secondarySubLang: track.lang ?? null,
              secondarySubTitle: track.title ?? null,
            });
          }
        }
      }
    } catch {
      // 持久化轨道偏好失败不干扰播放
    }
  });

  player.on('client-message', async (args: string[]) => {
    const cmd = args[0];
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
          if (activePreferenceScope) {
            const tracks = (await player.getTracks()) as MpvTrackInfo[];
            const picked = raw > 0 ? tracks.find((t) => t.type === 'sub' && t.id === raw) : undefined;
            trackPrefStore.upsert(activePreferenceScope, {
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
        if (activePreferenceScope) {
          trackPrefStore.upsert(activePreferenceScope, { subDelay: nextDelay });
        }
      } else if (cmd === 'qy-add-sub-font' || cmd === 'qy-add-sub-pos') {
        const delta = Number.parseFloat(args[1] ?? '0');
        if (Number.isFinite(delta) && delta !== 0) {
          const cur = normalizeSubtitleStyle(
            decodeConfigValue(storage.getConfig('subtitle.style')) as Record<string, unknown> | null
          );
          const next = normalizeSubtitleStyle({
            ...cur,
            ...(cmd === 'qy-add-sub-font'
              ? { fontSize: cur.fontSize + delta }
              : { pos: cur.pos + delta }),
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
        const curPreset = activeVideoSession?.qualityPreset ?? 'direct';
        await player.sendUoscMenu(buildQualityUoscMenu(curPreset));
      } else if (cmd === 'qy-set-quality' && args[1]) {
        await runQualitySwitch(args[1]);
      } else if (cmd === 'qy-add-bookmark') {
        const snap = playbackStateManager?.getMediaSnapshot();
        if (snap && !isMpvMusicActive()) {
          const key = resolveBookmarkKey(snap);
          const rawPos = await player.getProperty('time-pos');
          const posSec =
            typeof rawPos === 'number' && Number.isFinite(rawPos) ? rawPos : player.getState().currentTime;
          const created = bookmarkStore.add({ ...key, positionSec: posSec });
          await player.showText(`已添加书签: ${created.label} (${formatBookmarkTime(created.positionSec)})`, 1800);
        }
      } else if (cmd === 'qy-open-bookmarks-menu') {
        const snap = playbackStateManager?.getMediaSnapshot();
        if (snap && !isMpvMusicActive()) {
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
        await player.sendUoscMenu(
          buildVideoEnhanceUoscMenu({ colorPreset, rotate, hflip, panscan, speed })
        );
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
        await player.sendUoscMenu({
          type: 'qy-power-sleep',
          title: '睡眠定时与省电模式 (Z)',
          items: [
            {
              title: audioOnlyVideoMode ? '关闭纯听剧模式（恢复视频画面）' : '开启纯听剧省电模式 (vid=no)',
              hint: audioOnlyVideoMode ? '开启中' : '关闭',
              active: audioOnlyVideoMode,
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
        await setAudioOnlyVideoMode(!audioOnlyVideoMode);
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
        const cur = getDanmakuSettings();
        const next = saveDanmakuSettings({ enabled: !cur.enabled });
        await applyDanmakuToMpv();
        await player.showText(next.enabled ? '弹幕渲染: 开启' : '弹幕渲染: 关闭', 1500);
      } else if (cmd === 'qy-open-danmaku-menu') {
        await player.sendUoscMenu(buildDanmakuUoscMenu(getDanmakuSettings(), activeDanmakuComments.length));
      } else if (cmd === 'qy-danmaku-area' && args[1]) {
        const next = saveDanmakuSettings({ displayArea: args[1] as DanmakuSettings['displayArea'] });
        await applyDanmakuToMpv();
        await player.showText(`弹幕显示区域: ${next.displayArea}`, 1500);
      } else if (cmd === 'qy-danmaku-opacity' && args[1]) {
        const delta = Number.parseFloat(args[1]);
        const cur = getDanmakuSettings();
        const next = saveDanmakuSettings({ opacity: cur.opacity + (Number.isFinite(delta) ? delta : 0) });
        await applyDanmakuToMpv();
        await player.showText(`弹幕不透明度: ${Math.round(next.opacity * 100)}%`, 1500);
      } else if (cmd === 'qy-danmaku-offset' && args[1]) {
        const delta = Number.parseFloat(args[1]);
        const cur = getDanmakuSettings();
        const next = saveDanmakuSettings({ timeOffset: cur.timeOffset + (Number.isFinite(delta) ? delta : 0) });
        await applyDanmakuToMpv();
        await player.showText(`弹幕时间偏移: ${next.timeOffset >= 0 ? '+' : ''}${next.timeOffset.toFixed(1)}s`, 1500);
      } else if (cmd === 'qy-danmaku-block-fixed') {
        const cur = getDanmakuSettings();
        const next = saveDanmakuSettings({ blockTopBottom: !cur.blockTopBottom });
        await applyDanmakuToMpv();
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

  const bookmarkStore = createBookmarkStore(db);
  const resolveBookmarkKey = (snap: { mediaType: string; mediaId: string; serverId?: number | null }) => {
    if (snap.mediaType === 'jellyfin' || snap.mediaType === 'emby') {
      return { mediaType: snap.mediaType, mediaId: snap.mediaId, serverId: snap.serverId ?? 0 };
    }
    const catId = findCatalogItemId(catalogRepo, snap.mediaType, snap.mediaId);
    if (catId !== null) {
      return { mediaType: 'catalog', mediaId: String(catId), serverId: 0 };
    }
    return { mediaType: snap.mediaType, mediaId: snap.mediaId, serverId: 0 };
  };

  // 实时弹幕管理与 MPV libass 叠加（QYP4-017）
  const danmakuDir = join(app.getPath('userData'), 'danmaku');
  const danmakuTsvPath = join(danmakuDir, 'active.tsv');
  let activeDanmakuComments: DanmakuComment[] = [];
  let activeDanmakuLabel: string | null = null;

  const getDanmakuSettings = (): DanmakuSettings =>
    normalizeDanmakuSettings(decodeConfigValue(storage.getConfig('danmaku.settings')));

  const saveDanmakuSettings = (patch: Partial<DanmakuSettings>): DanmakuSettings => {
    const next = normalizeDanmakuSettings({ ...getDanmakuSettings(), ...patch });
    storage.setConfig('danmaku.settings', encodeConfigValue(next));
    return next;
  };

  const applyDanmakuToMpv = async (): Promise<void> => {
    if (!player.isReady() || isMpvMusicActive()) return;
    const settings = getDanmakuSettings();
    await player.sendScriptMessage('qy-danmaku-enable', settings.enabled ? '1' : '0');
    if (activeDanmakuComments.length === 0) {
      await player.sendScriptMessage('qy-danmaku-clear');
      return;
    }
    await mkdir(danmakuDir, { recursive: true });
    const compiled = compileDanmakuAssEvents(activeDanmakuComments, settings);
    await writeFile(danmakuTsvPath, serializeDanmakuTsv(compiled), 'utf8');
    await player.sendScriptMessage('qy-danmaku-load', danmakuTsvPath);
  };

  const autoLoadDanmakuForVideo = async (
    mediaContext: {
      mediaType?: string;
      mediaId?: string;
      title?: string;
      seriesName?: string;
      seasonNumber?: number;
      episodeNumber?: number;
    } | undefined,
    filePath: string,
    expectedSeq?: number
  ): Promise<void> => {
    if (expectedSeq !== undefined && expectedSeq !== fileLoadSeq) return;
    activeDanmakuComments = [];
    activeDanmakuLabel = null;
    if (player.isReady()) {
      await player.sendScriptMessage('qy-danmaku-clear');
    }
    const settings = getDanmakuSettings();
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
    if (expectedSeq !== undefined && expectedSeq !== fileLoadSeq) return;
    if (comments.length === 0) return;
    activeDanmakuComments = comments;
    activeDanmakuLabel = `在线匹配 (${comments.length} 条)`;
    await applyDanmakuToMpv();
  };

  ipcMain.handle(IPC_CHANNELS.DANMAKU.GET_SETTINGS, () => ok(getDanmakuSettings()));

  ipcMain.handle(IPC_CHANNELS.DANMAKU.SET_SETTINGS, async (_event, patch: Partial<DanmakuSettings>) => {
    if (patch?.enabled === true) {
      const gate = licenseService.requireFeature('danmaku');
      if (!gate.ok) return gate;
    }
    const next = saveDanmakuSettings(patch ?? {});
    await applyDanmakuToMpv();
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.DANMAKU.GET_STATUS, () =>
    ok({ count: activeDanmakuComments.length, label: activeDanmakuLabel })
  );

  ipcMain.handle(IPC_CHANNELS.DANMAKU.CLEAR, async () => {
    activeDanmakuComments = [];
    activeDanmakuLabel = null;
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
    activeDanmakuComments = comments;
    activeDanmakuLabel = picked.filePaths[0].split(/[\\/]/).pop() ?? '本地弹幕';
    await applyDanmakuToMpv();
    return ok({ count: comments.length, label: activeDanmakuLabel });
  });

  ipcMain.handle(IPC_CHANNELS.DANMAKU.MATCH_CURRENT, async () => {
    const gate = licenseService.requireFeature('danmaku');
    if (!gate.ok) return gate;
    const snap = playbackStateManager?.getMediaSnapshot();
    if (!snap || isMpvMusicActive()) {
      return err('UNAVAILABLE', '当前没有正在播放的视频');
    }
    const settings = getDanmakuSettings();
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
    activeDanmakuComments = comments;
    activeDanmakuLabel = comments.length > 0 ? '在线匹配' : null;
    await applyDanmakuToMpv();
    return ok({ count: comments.length, label: activeDanmakuLabel });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.LOAD_FILE, async (
    _event,
    path: string,
    startPosition?: number,
    httpHeaders?: string,
    mediaContext?: {
      mediaType: string;
      mediaId: string;
      title?: string;
      seriesId?: string;
      seriesName?: string;
      seasonNumber?: number;
      episodeNumber?: number;
      mediaSourceId?: string;
      qualityPreset?: string;
      serverId?: number;
      sidecarSubtitles?: string[];
    },
    streamSessionId?: string,
    audioChain?: AudioChainPayload
  ) => {
    const myLoadSeq = ++fileLoadSeq;
    const rawHwdec = decodeConfigValue(storage.getConfig('playback.hwdec'));
    const hwdec = typeof rawHwdec === 'string' ? rawHwdec : 'no';
    const rawAlang = decodeConfigValue(storage.getConfig('playback.preferredAudioLang'));
    const rawSlang = decodeConfigValue(storage.getConfig('playback.preferredSubLang'));
    const alang = typeof rawAlang === 'string' && rawAlang.trim() ? rawAlang.trim() : '';
    const configuredSlang = typeof rawSlang === 'string' && rawSlang.trim() ? rawSlang.trim() : '';
    const effectiveSlang = resolveEffectiveSubLang(configuredSlang);
    const langExtraArgs = [
      ...(alang ? [`--alang=${alang}`] : []),
      `--slang=${effectiveSlang}`,
    ];
    if (!player.isReady()) {
      await player.start({ hwdec, extraArgs: langExtraArgs });
    } else {
      void player.setHwdec(hwdec);
      if (alang) void player.setProperty('alang', alang).catch(() => {});
      void player.setProperty('slang', effectiveSlang).catch(() => {});
    }
    if (!audioChain) {
      const subStyle = normalizeSubtitleStyle(
        decodeConfigValue(storage.getConfig('subtitle.style')) as Record<string, unknown> | null
      );
      for (const [prop, val] of Object.entries(toMpvSubtitleProperties(subStyle))) {
        void player.setProperty(prop, val).catch(() => {});
      }
    }
    activePreferenceScope = audioChain ? null : buildSeriesPreferenceScope(mediaContext);

    // 音乐音频链（QYP3-012 + P2 ReplayGain 高级）：仅音乐加载时设置，
    // 视频加载复位（af 跨 loadfile 持久）。必须在 mpv 启动后设置。
    if (audioChain) {
      // QYP3-068v：优先用完整音效链（fx）。老配置/回滚场景只带 eqGains（旧的
      // 10 段图形 EQ），回退到它的映射——两条路都不带 fx 键时才有意义。
      const chain = audioChain.fx
        ? (mpvAudioChainFromFx(sanitizeAudioFx(audioChain.fx)) ?? '')
        : (mpvAudioFilterFromEq(sanitizeEqGains(audioChain.eqGains)) ?? '');
      lastMusicReplayGain = normalizeReplayGain(audioChain);
      afHot.applyNow(chain);
      setMpvMusicActive(true); // QYP3-026：音乐会话（媒体键/状态转发按音乐走）
      // QYP3-032：音乐经 mpv 解码时压掉 mpv 窗口（含内嵌封面 video 轨）
      void player.setVideoWindowForMusic(true);
      activeDanmakuComments = [];
      activeDanmakuLabel = null;
      void player.sendScriptMessage('qy-danmaku-clear');
      // 音乐会话复位视频调色/变换/倍速及声道属性（防止与视频直通/下混串扰）
      for (const [k, v] of Object.entries({
        speed: 1,
        'video-rotate': 0,
        vf: '',
        panscan: 0,
        brightness: 0,
        contrast: 0,
        saturation: 0,
        gamma: 0,
        'audio-channels': 'auto-safe',
        'audio-spdif': '',
      })) {
        void player.setProperty(k, v).catch(() => {});
      }
    } else {
      await applyVideoTuningToMpv();
      if (audioOnlyVideoMode) {
        audioOnlyVideoMode = false;
        const win = getMainWindow?.();
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.PLAYER.ON_AUDIO_ONLY_CHANGE, { active: false, title: null });
        }
      }
      // QYP3-026：非音乐加载即结束音乐会话。否则音乐控制条会一直挂在
      // 视频上，且 renderer 引擎的音乐还在继续出声（两者同时播放）。
      if (isMusicSessionActive()) {
        clearMusicSession();
        if (!_event.sender.isDestroyed()) {
          _event.sender.send(IPC_CHANNELS.MUSIC.ON_SESSION_END);
        }
      }
      // QYP3-032：视频恢复 mpv 窗口并开启即时出窗（音乐路径压过，这里复位）
      await player.setVideoWindowForMusic(false);
      // 确保起播时画面比例重置为自适应，不受历史手动切换比例残留的影响
      void player.setAspectRatio('auto').catch(() => {});
    }

    // Real headers never cross the IPC boundary: the renderer hands back the
    // opaque session id it received from GET_STREAM_URL.
    const stashedHeaders = streamSessionId ? streamHeaders.take(streamSessionId) : undefined;
    const streamRouteId = parseStreamUrl(path);
    const resolvedStreamRoute = streamRouteId ? streamRoutes.get(streamRouteId) : undefined;
    const effectivePath = resolvedStreamRoute ? resolvedStreamRoute.url : path;
    const routeHeaderStr = resolvedStreamRoute
      ? Object.entries(resolvedStreamRoute.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\n')
      : undefined;
    const effectiveHeaders =
      [stashedHeaders ?? httpHeaders, routeHeaderStr].filter(Boolean).join('\n') || undefined;

    // 离线频谱（QYP3-050）：只有"音乐且走 mpv"才需要（renderer 引擎有实时频谱）。
    // 这里复用**同一份** URL 与认证头——绝不再 take 一次 streamHeaders（单次
    // 消费语义，再取会让 mpv 拿到空头），也不重新 resolve（服务器会多一次网络）。
    if (audioChain) {
      if (decodeConfigValue(storage.getConfig('playback.offlineSpectrum')) === false) {
        musicSpectrum?.setCurrent(null);
      } else {
        // 注意：不传 startSec——续播位置不是分轨偏移，频谱矩阵按**整首**的绝对
        // 时间轴建，渲染层才能直接用播放进度索引。
        musicSpectrum?.setCurrent({
          mediaId: `${mediaContext?.mediaType ?? 'local'}:${mediaContext?.mediaId ?? path}`,
          url: effectivePath,
          headers: effectiveHeaders,
        });
      }
    } else {
      // 视频/其他媒体接管 → 音乐频谱会话结束（别再占着 CPU 解码）
      musicSpectrum?.setCurrent(null);
    }

    // Determine if this is a local file
    const isLocal = isLocalFilePath(effectivePath);

    if (isLocal) {
      const isOfflineOnlineItem =
        mediaContext?.mediaType === 'jellyfin' || mediaContext?.mediaType === 'emby';
      const title = mediaContext?.title || extractTitleFromPath(effectivePath);
      const trackMediaType = isOfflineOnlineItem ? mediaContext.mediaType! : 'local';
      const trackMediaId = isOfflineOnlineItem && mediaContext.mediaId ? mediaContext.mediaId : effectivePath;
      let localMediaId: number | undefined;
      if (!isOfflineOnlineItem) {
        storage.upsertLocalMedia({ path: effectivePath, title });
        localMediaId = storage.getLocalMediaByPath(effectivePath)?.id;
      }

      // Set current media for progress tracking (离线优先命中在线条目时保留原在线键，统一进度与历史)
      playbackStateManager!.setCurrentMedia(
        trackMediaType,
        trackMediaId,
        title,
        mediaContext?.seriesName,
        localMediaId,
        mediaContext?.seasonNumber,
        mediaContext?.episodeNumber,
        mediaContext?.mediaSourceId,
        undefined,
        mediaContext?.serverId
      );

      // Query resume position
      const resumePosition = playbackStateManager!.getResumePosition(trackMediaType, trackMediaId);
      // Explicit 0 = 从头播放（§12.1：不清历史、不回退旧位置）；
      // undefined = 未指定 → 走续播解析。
      const finalPosition = startPosition !== undefined
        ? (startPosition > 0 ? startPosition : 0)
        : (resumePosition > 0 ? resumePosition : undefined);

      const isEpisode = mediaContext?.mediaType === 'episode' || Boolean(mediaContext?.seriesName && mediaContext?.episodeNumber !== undefined);
      const episodeNav = {
        isEpisode,
        hasPrev: (mediaContext as any)?.hasPrev,
        hasNext: (mediaContext as any)?.hasNext,
      };
      const mediaTitle = formatMediaTitle(mediaContext, effectivePath);
      activeVideoSession = null;
      if (!audioChain) {
        qosMetrics.markLoadStart();
        qosMetrics.recordPlaybackProfile({ transcode: false, hwdec });
      }
      await player.loadFile(effectivePath, finalPosition, effectiveHeaders, mediaTitle, episodeNav);
      // Auto-next dedupe anchor only after the load actually succeeded
      // (a failed loadfile must not re-point the eof gate).
      autoNext.markLoaded({
        mediaType: trackMediaType,
        mediaId: trackMediaId,
        seriesName: mediaContext?.seriesName ?? null,
        seasonNumber: mediaContext?.seasonNumber ?? null,
        episodeNumber: mediaContext?.episodeNumber ?? null,
      });
      skipController.begin(null);
      // QYP2-021: attach sidecar/imported subtitles (catalog items only).
      // sub-add before mpv's file-loaded event fails on 0.29, so wait for
      // it first; on timeout attempt once anyway (best-effort, per-track
      // isolated - never blocks playback, plan §13).
      void (async () => {
        try {
          await player.waitForFileLoaded(5000);
        } catch {
          // Timeout fallback: attempt subtitle attachment once regardless
        }
        if (myLoadSeq !== fileLoadSeq) return;
        await injectAttachedSubtitles(player, catalogRepo, 'local', effectivePath).catch(() => {});
        if (myLoadSeq !== fileLoadSeq) return;
        if (!audioChain) {
          suppressTrackRecordUntil = Date.now() + 1200;
          await applySeriesTrackPreferences(player, trackPrefStore, activePreferenceScope, {
            preferredSubLang: configuredSlang,
          }).catch(() => {});
          if (myLoadSeq !== fileLoadSeq) return;
          void autoLoadDanmakuForVideo(
            { ...mediaContext, mediaType: trackMediaType, mediaId: trackMediaId, title: mediaContext?.title ?? title },
            effectivePath,
            myLoadSeq
          );
        }
      })();
    } else {
      // Online streaming: key progress by the ITEM id (not the stream URL,
      // which differs between direct/transcode and would split the record)
      const mediaType = mediaContext?.mediaType || 'jellyfin';
      const mediaId = mediaContext?.mediaId || effectivePath;
      // 服务端播放会话：起播先报告 Sessions/Playing，Progress/Stopped
      // 携带同一 PlaySessionId 才会被 Emby/Jellyfin 接受（缺失 → 400，
      // UserData 永不更新——实测教训）。优先复用 URL 中已签发的 PlaySessionId。
      let playSessionId: string = randomUUID();
      try {
        const parsedSession = new URL(effectivePath).searchParams.get('PlaySessionId');
        if (parsedSession) playSessionId = parsedSession;
      } catch {
        // ignore
      }
      playbackStateManager!.setCurrentMedia(
        mediaType,
        mediaId,
        mediaContext?.title,
        mediaContext?.seriesName,
        undefined,
        mediaContext?.seasonNumber,
        mediaContext?.episodeNumber,
        mediaContext?.mediaSourceId,
        playSessionId,
        mediaContext?.serverId
      );
      // fire-and-forget：报告失败只损失服务端进度展示，绝不阻塞播放。
      // 服务器路由：mediaContext.serverId（解析时确定）精确匹配；
      // 旧上下文无 serverId 时回退同类型活跃服务器。
      void (async () => {
        try {
          const servers = storage.getServers().filter(
            (s) => s.is_active && s.type === mediaType && s.user_id &&
              (mediaContext?.serverId === undefined || s.id === mediaContext.serverId)
          );
          for (const server of servers) {
            const apiKey = resolveServerApiKey(server, secretStore);
            if (!apiKey) continue;
            const client = createClient({
              type: server.type as 'jellyfin' | 'emby',
              baseUrl: server.base_url,
              apiKey,
              userId: server.user_id,
            });
            await client.reportPlayingStart(
              mediaId,
              mediaContext?.mediaSourceId || mediaId,
              playSessionId
            );
          }
        } catch {
          // 静默：进度回传失败不影响本地播放与进度保存
        }
      })();
      // Resume from last position (same rule as local: skip if nearly finished)
      const resumePosition = playbackStateManager!.getResumePosition(mediaType, mediaId);
      // Explicit 0 = 从头播放（§12.1：不清历史、不回退旧位置）；
      // undefined = 未指定 → 走续播解析。
      const finalPosition = startPosition !== undefined
        ? (startPosition > 0 ? startPosition : 0)
        : (resumePosition > 0 ? resumePosition : undefined);
      const isEpisode = mediaContext?.mediaType === 'episode' || Boolean(mediaContext?.seriesName && mediaContext?.episodeNumber !== undefined);
      const episodeNav = {
        isEpisode,
        hasPrev: (mediaContext as any)?.hasPrev,
        hasNext: (mediaContext as any)?.hasNext,
      };
      const mediaTitle = formatMediaTitle(mediaContext, path);
      if (!audioChain && (mediaType === 'jellyfin' || mediaType === 'emby')) {
        const inferredPreset = getQualityPreset(
          mediaContext?.qualityPreset ?? (effectiveHeaders || path.includes('master.m3u8') ? '1080p-6m' : 'direct')
        ).id;
        activeVideoSession = {
          mediaType,
          mediaId,
          serverId: mediaContext?.serverId,
          mediaSourceId: mediaContext?.mediaSourceId,
          playSessionId,
          qualityPreset: inferredPreset,
          mediaContext: mediaContext ?? { mediaType, mediaId },
          fallbackTried: activeVideoSession?.mediaId === mediaId ? activeVideoSession.fallbackTried : false,
          switching: false,
        };
      } else {
        activeVideoSession = null;
      }
      if (!audioChain) {
        qosMetrics.markLoadStart();
        qosMetrics.recordPlaybackProfile({
          transcode: Boolean(activeVideoSession && activeVideoSession.qualityPreset !== 'direct'),
          hwdec,
        });
      }
      await player.loadFile(effectivePath, finalPosition, effectiveHeaders, mediaTitle, episodeNav);
      // Auto-next anchor after successful load (same rule as local).
      autoNext.markLoaded({
        mediaType,
        mediaId,
        seriesName: mediaContext?.seriesName ?? null,
        seasonNumber: mediaContext?.seasonNumber ?? null,
        episodeNumber: mediaContext?.episodeNumber ?? null,
      });
      // 跳过分段：换媒体重置一次性标记与旧集分段（仅剧集有分段）。仅剧集
      // （带 seriesName）留存；电影/本地/WebDAV 直接清空。
      skipController.begin(
        mediaContext?.seriesName ? mediaId : null
      );
      // QYP2-021 & QYP4-008 & QYP4-010: file-loaded gate for WebDAV/online local subs & track preferences
      if (mediaType === 'webdav' || !audioChain) {
        void (async () => {
          try {
            await player.waitForFileLoaded(5000);
          } catch {
            // Timeout fallback: attempt attachment/preferences once regardless
          }
          if (myLoadSeq !== fileLoadSeq) return;
          let attachedExternalSubs = 0;
          if (mediaType === 'webdav') {
            await injectAttachedSubtitles(player, catalogRepo, mediaType, mediaId).catch(() => {});
          } else if (mediaType === 'openlist' || mediaType === 'webdav-tree' || mediaType === '115') {
            const subs = Array.isArray(mediaContext?.sidecarSubtitles) ? mediaContext.sidecarSubtitles : [];
            for (let i = 0; i < subs.length; i += 1) {
              if (myLoadSeq !== fileLoadSeq) return;
              await player.addSubtitle(subs[i], i === 0 ? 'select' : 'auto').catch(() => {});
              attachedExternalSubs += 1;
            }
          } else if (mediaType === 'jellyfin' || mediaType === 'emby') {
            attachedExternalSubs = await injectOnlineLocalSubtitles(
              player,
              storage,
              mediaType,
              mediaContext?.serverId,
              mediaId
            ).catch(() => 0);
            if (myLoadSeq !== fileLoadSeq) return;
            if (!audioChain && mediaContext?.serverId) {
              try {
                const srv = storage.getServers().find((s) => s.id === mediaContext.serverId && s.user_id);
                const apiKey = srv ? resolveServerApiKey(srv, secretStore) : undefined;
                if (srv && apiKey && srv.user_id) {
                  const srvClient = createClient({
                    type: srv.type as 'jellyfin' | 'emby',
                    baseUrl: srv.base_url,
                    apiKey,
                    userId: srv.user_id,
                  });
                  const itemDetails = await srvClient.getItemDetails(mediaId);
                  if (myLoadSeq !== fileLoadSeq) return;
                  await injectServerChaptersIfMissing(player, itemDetails.Chapters);
                  const tp = extractBestTrickplayInfo(itemDetails, mediaContext?.mediaSourceId);
                  const chosenMs =
                    (mediaContext?.mediaSourceId
                      ? itemDetails.MediaSources?.find((m) => m.Id === mediaContext.mediaSourceId)
                      : undefined) ?? itemDetails.MediaSources?.[0];
                  const videoStream = chosenMs?.MediaStreams?.find((s) => s.Type === 'Video');
                  activeRemoteStreamHeight = videoStream?.Height;
                  activeHasTrickplay = Boolean(tp);
                  const suppressThumb = shouldThrottleThumbfast({
                    pressure: getResourcePressure(),
                    isRemote: true,
                    streamHeight: activeRemoteStreamHeight,
                    hasTrickplay: activeHasTrickplay,
                    trickplayRendererActive: false,
                  });
                  await player.sendScriptMessage('qy-thumbfast-suppress', suppressThumb ? '1' : '0');
                }
              } catch {
                // 章节注入失败不阻塞播放
              }
            }
          }
          if (myLoadSeq !== fileLoadSeq) return;
          if (!audioChain) {
            suppressTrackRecordUntil = Date.now() + 1200;
            await applySeriesTrackPreferences(player, trackPrefStore, activePreferenceScope, {
              preferredSubLang: configuredSlang,
              skipDefaultSub: attachedExternalSubs > 0,
            }).catch(() => {});
            if (myLoadSeq !== fileLoadSeq) return;
            void autoLoadDanmakuForVideo({ ...mediaContext, mediaType, mediaId }, path, myLoadSeq);
          }
        })();
      }
    }
  });

  // Sync playback progress back to Emby/Jellyfin servers
  playbackStateManager.setOnProgressSaved(async (payload) => {
    if (payload.mediaType !== 'jellyfin' && payload.mediaType !== 'emby') return;

    const servers = storage.getServers().filter(
      (s) =>
        s.is_active &&
        s.type === payload.mediaType &&
        s.user_id &&
        (payload.serverId === undefined || s.id === payload.serverId)
    );
    if (servers.length === 0) return;

    const playMethod =
      activeVideoSession &&
      activeVideoSession.mediaId === payload.mediaId &&
      activeVideoSession.qualityPreset !== 'direct'
        ? 'Transcode'
        : 'DirectPlay';

    for (const server of servers) {
      const apiKey = resolveServerApiKey(server, secretStore);
      if (!apiKey) continue;
      try {
        const client = createClient({
          type: server.type as 'jellyfin' | 'emby',
          baseUrl: server.base_url,
          apiKey,
          userId: server.user_id,
        });
        // 收尾（disconnect/crashed/退出）一律走 Stopped：Emby 仅在
        // Stopped 时把 PositionTicks 写入 UserData。
        await client.reportProgress(
          payload.mediaId,
          payload.mediaSourceId || payload.mediaId,
          Math.floor(payload.position * 10000000),
          payload.isFinished || payload.final === true,
          !player.getState().isPlaying,
          playMethod,
          payload.playSessionId
        );
      } catch (err) {
        console.error(`[SYNC-PROGRESS] ${server.name}:`, err);
      }
    }
  });

  // Unified playback entry (QYP2-015): the renderer passes a MediaRef and
  // receives a ready-to-load payload. URLs are built main-side; credentials
  // travel as an opaque stream session. Strict per-serverId routing.
  ipcMain.handle(
    IPC_CHANNELS.PLAYER.RESOLVE,
    async (
      _event,
      ref: unknown,
      options: {
        mode?: 'direct' | 'transcode';
        qualityPreset?: string;
        mediaSourceId?: string;
        /** 渲染层 direct 解码失败后的 mpv 兜底（ADR-0007），必须透传。 */
        engineForce?: 'mpv';
      } = {}
    ): Promise<ActionResult<unknown>> => {
      if (!isMediaRef(ref)) {
        return err('VALIDATION_FAILED', '播放引用不合法');
      }
      const mode = options?.mode === 'transcode' ? 'transcode' : 'direct';
      const qualityPreset =
        typeof options?.qualityPreset === 'string' && options.qualityPreset.length <= 32
          ? options.qualityPreset
          : undefined;
      const mediaSourceId =
        typeof options?.mediaSourceId === 'string' && options.mediaSourceId.length <= 128
          ? options.mediaSourceId
          : undefined;
      try {
        const resolution = await resolvePlayback(
          {
            db,
            storage,
            secretStore,
            streamHeaders,
            streamRoutes,
            getResumePosition: (mediaType: string, mediaId: string) =>
              playbackStateManager!.getResumePosition(mediaType, mediaId),
            createOnlineClient: createClient,
            getEnginePreference: () =>
              decodeConfigValue(storage.getConfig('playback.musicEngine')) === 'compat-first'
                ? 'compat-first'
                : 'spectrum-first',
            fetchSkipSegments: ({ client, serverId, serverType, itemId, seriesName }) => {
              // 自定义设定优先（migration 006）：有则直接采用，不再询问服务器。
              const custom = seriesName
                ? storage.getSkipOverride(serverType, serverId, itemId, seriesName)
                : null;
              if (custom) {
                const customSegments: SkipSegment[] = [];
                if (custom.intro) customSegments.push({ type: 'intro', start: custom.intro.start, end: custom.intro.end });
                if (custom.outro) customSegments.push({ type: 'outro', start: custom.outro.start, end: custom.outro.end });
                if (customSegments.length > 0) {
                  skipController.setSegments(itemId, customSegments);
                  return;
                }
              }
              void client
                .getMediaSegments(itemId)
                .then((raw) => {
                  const segments = parseMediaSegments(raw);
                  if (segments.length > 0) skipController.setSegments(itemId, segments);
                })
                .catch(() => {}); // 旧版服务器/Emby 无端点 → 无分段，静默
            },
          },
          {
            ref,
            mode,
            ...(qualityPreset ? { qualityPreset } : {}),
            ...(mediaSourceId ? { mediaSourceId } : {}),
            ...(options?.engineForce === 'mpv' ? { engineForce: 'mpv' as const } : {}),
          }
        );
        return ok(resolution);
      } catch (e) {
        if (e instanceof ResolverError) {
          if (e.code === 'SERVER_NOT_FOUND' || e.code === 'ITEM_NOT_FOUND') {
            return err('NOT_FOUND', e.message);
          }
          if (e.code === 'NO_CREDENTIAL') {
            return err('AUTH_REQUIRED', e.message);
          }
          return err('UNAVAILABLE', e.message, { retryable: true });
        }
        console.error('[PLAYBACK-RESOLVE] 解析失败:', e instanceof Error ? e.message : e);
        return err('INTERNAL', '解析播放地址失败');
      }
    }
  );

  // QYP2-019: technical-info probe. Reuses the resolver so credentialed
  // targets (WebDAV Basic / transcode tokens) keep their headers main-side;
  // the renderer only sees the probe outcome. Failures must never block
  // playback — this channel is purely informational.
  ipcMain.handle(
    IPC_CHANNELS.PLAYER.PROBE_ITEM,
    async (_event, input: ProbeItemInput): Promise<ActionResult<unknown>> => {
      if (!input || typeof input !== 'object' || !isMediaRef(input.ref)) {
        return err('VALIDATION_FAILED', '探测引用不合法');
      }
      const mode = input.mode === 'transcode' ? 'transcode' : 'direct';
      try {
        const resolution = await resolvePlayback(
          {
            db,
            storage,
            secretStore,
            streamHeaders,
            streamRoutes,
            getResumePosition: (mediaType: string, mediaId: string) =>
              playbackStateManager!.getResumePosition(mediaType, mediaId),
            createOnlineClient: createClient,
          },
          // 探测要的是可直接抓取的真实 URL，与最终用哪个引擎无关；强制 mpv
          // 分支可以避开 qy-stream 代理（主进程探测拿不到自定义协议）。
          { ref: input.ref, mode, engineForce: 'mpv' }
        );
        // take() is single-use; a later playback resolve stashes fresh
        // headers, so consuming the probe's own session is safe.
        const stashedHeaders = resolution.streamSessionId
          ? streamHeaders.take(resolution.streamSessionId)
          : undefined;
        const outcome = await mediaProbeService.probe({
          target: resolution.url,
          fingerprint: input.fingerprint ?? resolution.mediaContext.mediaId,
          ...(stashedHeaders ? { httpHeaders: [stashedHeaders] } : {}),
        });
        return ok(outcome);
      } catch (e) {
        if (e instanceof ResolverError) {
          if (e.code === 'SERVER_NOT_FOUND' || e.code === 'ITEM_NOT_FOUND') {
            return err('NOT_FOUND', e.message);
          }
          if (e.code === 'NO_CREDENTIAL') {
            return err('AUTH_REQUIRED', e.message);
          }
          return err('UNAVAILABLE', e.message, { retryable: true });
        }
        return err('INTERNAL', '探测技术信息失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.CONTROL, async (_event, action: string, ...args: unknown[]) => {
    switch (action) {
      case 'play':
      case 'resume':
        await player.resume();
        break;
      case 'pause':
        await player.pause();
        break;
      case 'stop':
        // QYP3-067：mpv stop 卸载当前文件（音乐引擎切换 / 队尾停）。
        // 先收尾保存（final=true，服务端走 Stopped）再清媒体上下文——
        // mpv 已无播放，10s 定时器不能再对旧媒体反复保存
        ++fileLoadSeq;
        await player.stop();
        resetAudioOnlyVideoMode();
        playbackStateManager?.saveProgressNow();
        playbackStateManager?.clearCurrentMedia();
        break;
      case 'toggle-pause':
        await player.togglePause();
        break;
      case 'seek':
        await player.seek(args[0] as number, (args[1] as 'relative' | 'absolute') || 'absolute');
        break;
      case 'volume':
        await player.setVolume(args[0] as number);
        break;
      case 'fullscreen':
        await player.setFullscreen(args[0] as boolean);
        break;
      case 'aspect-ratio':
        await player.setAspectRatio(args[0] as string);
        break;
      case 'cycle-audio':
        await player.cycleAudio();
        break;
      case 'cycle-sub':
        await player.cycleSub();
        break;
      case 'set-audio':
        await player.setTrack('aid', args[0] as number);
        break;
      case 'set-sub':
        await player.setTrack('sid', args[0] as number);
        break;
      case 'set-ontop':
        await player.setOntop(args[0] as boolean);
        break;
      case 'set-maximized':
        await player.setMaximized(args[0] as boolean);
        break;
      case 'set-window-scale':
        await player.setWindowScale(args[0] as number);
        break;
      case 'cycle-subtitle':
        await player.cycleSubtitle();
        break;
      case 'add-subtitle':
        await player.addSubtitle(args[0] as string);
        break;
      case 'subtitle-delay':
        await player.setSubtitleDelay(args[0] as number);
        break;
      default:
        throw new Error(`Unknown player control action: ${action}`);
    }
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_STATE, () => {
    return player.getState();
  });

  // 当前播放的媒体快照（QYP3-068q）：手动上一集/下一集要拿它定位当前集
  // （渲染层只持有详情页那份剧集列表，不知道"正在播哪一集"）。
  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_MEDIA_CONTEXT, () => {
    return ok(playbackStateManager?.getMediaSnapshot() ?? null);
  });

  // 更新切集导航状态（mpv 控制条上一集/下一集可用/置灰/隐藏）
  ipcMain.handle(
    IPC_CHANNELS.PLAYER.SET_EPISODE_NAV,
    async (_event, nav: { isEpisode: boolean; hasPrev?: boolean; hasNext?: boolean }) => {
      await player.updateEpisodeButtons(nav);
      return ok(true);
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.SET_QUALITY, async (_event, presetId: string) => {
    if (presetId !== 'original' && presetId !== 'direct') {
      const gate = licenseService.requireFeature('quality-switch');
      if (!gate.ok) return gate;
    }
    const applied = await runQualitySwitch(presetId);
    if (!applied) return err('UNAVAILABLE', '当前会话不支持动态切换清晰度');
    return ok({ presetId: applied });
  });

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
      if (player.isReady() && activeVideoSession?.mediaId === input.itemId) {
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
      const removed = removeOnlineLocalSubtitle(storage, serverType, serverId, itemId, subId, onlineSubtitlesRoot);
      return ok({ removed });
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.SET_STYLE, (_event, rawStyle: unknown) => {
    const next = normalizeSubtitleStyle(
      (typeof rawStyle === 'object' && rawStyle !== null ? rawStyle : {}) as Record<string, unknown>
    );
    storage.setConfig('subtitle.style', encodeConfigValue(next));
    if (player.isReady() && !isMpvMusicActive()) {
      for (const [prop, val] of Object.entries(toMpvSubtitleProperties(next))) {
        void player.setProperty(prop, val).catch(() => {});
      }
    }
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_TRACKS, async () => {
    if (!player.isReady()) return [];
    try {
      return await player.getTracks();
    } catch {
      return [];
    }
  });

  // Library handlers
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

  ipcMain.handle(IPC_CHANNELS.LIBRARY.GET_RECENTLY_PLAYED, (_event, limit?: number, opts?: { localOnly?: boolean }) => {
    return storage.getWatchHistory(limit, opts);
  });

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

  // Progress handlers
  ipcMain.handle(IPC_CHANNELS.PROGRESS.GET, (_event, mediaType: string, mediaId: string) => {
    return storage.getProgress(mediaType, mediaId);
  });

  // Settings handlers (secret config keys never cross the IPC boundary)
  ipcMain.handle(IPC_CHANNELS.SETTINGS.GET, (_event, key: string) => {
    assertNotSecretConfigKey(key);
    if (isProtectedLicenseConfigKey(key)) throw new Error('授权配置受保护，请使用授权接口操作');
    // 与 SETTINGS.SET 的 JSON.stringify 对称（见 config-value.ts）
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
      !isMpvMusicActive()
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

  let activeRemoteStreamHeight: number | undefined;
  let activeHasTrickplay = false;
  notifyPressureToPlayer = (pressure) => {
    if (!player.isReady() || isMpvMusicActive() || !activeVideoSession) return;
    const suppress = shouldThrottleThumbfast({
      pressure,
      isRemote: true,
      streamHeight: activeRemoteStreamHeight,
      hasTrickplay: activeHasTrickplay,
      trickplayRendererActive: false,
    });
    void player.sendScriptMessage('qy-thumbfast-suppress', suppress ? '1' : '0');
  };

  registerOnlineHandlers({
    db,
    storage,
    secretStore,
    licenseService,
    catalogRepo,
    qosMetrics,
  });

  registerSubsonicHandlers({ db, secretStore, licenseService, assetRoutes });
  const extrasHooks = registerExtrasHandlers({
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
  });
  dlnaStopHook = extrasHooks.stopDlnaRelay;
  downloadsPauseHook = extrasHooks.pauseAllDownloads;

  registerCatalogHandlers(db, secretStore, catalogRepo, licenseService);
}
