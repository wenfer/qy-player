import { ipcMain } from 'electron';
import { mkdir, open as openFile, readFile, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { app, nativeTheme } from 'electron';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { formatAppDisplayVersion } from '../../shared/app-version';
import { FREE_MAX_SERVERS, isProtectedLicenseConfigKey } from '../../shared/license';
import { LicenseService } from '../modules/license';
import { PlayerCore, formatMediaTitle } from '../modules/player-core';
import { getDatabase, createStorage, closeDatabase } from '../modules/storage/db';
import { createVideoPlaylistService } from '../modules/storage/video-playlists';
import { decodeConfigValue, encodeConfigValue } from '../modules/storage/config-value';
import { PlaybackStateManager, extractTitleFromPath } from '../modules/playback-state';
import {
  applySeriesTrackPreferences,
  buildDualSubUoscMenu,
  buildSeriesPreferenceScope,
  createTrackPreferenceStore,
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
  buildTrickplayTileUrl,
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
import {
  createSubsonicStore,
  SubsonicClient,
} from '../modules/music-source/subsonic-client';
import {
  buildAssetStreamUrl,
  parseStreamUrl,
} from '../modules/playback-engine/stream-protocol';
import { OfflineDownloadManager } from '../modules/downloads/download-manager';
import { TraktSyncService } from '../modules/sync/trakt-service';
import { DoubanExperimentalProvider } from '../plugins/douban/provider';
import {
  assertSafePublicHttpUrl,
  executeCustomSourceAction,
  type CustomMusicSourceScript,
} from '../modules/music-source/custom-source-sandbox';
import {
  attachOnlineLocalSubtitle,
  injectOnlineLocalSubtitles,
  listOnlineLocalSubtitles,
  removeOnlineLocalSubtitle,
} from '../modules/media-operations/online-subtitles';
import { createClient } from '../modules/online-connector';
import type { JellyfinLibrary } from '../modules/online-connector/jellyfin-client';
import { lyricsToLrc } from '../modules/online-connector/lyrics';
import { detectServer } from '../modules/online-connector/server-detector';
import { discoverLanServers } from '../modules/online-connector/lan-discovery';
import { pingActiveSources } from '../modules/online-connector/server-ping';
import {
  MEDIA_SERVER_NAMESPACE,
  assertNotSecretConfigKey,
  createSecretStore,
  createStreamHeaderCache,
  migrateServerTokensToSecretStore,
  resolveServerApiKey,
  sanitizeServerForRenderer,
} from '../modules/security/secret-store';
import { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import type { SecretStore, StreamHeaderCache } from '../modules/security/secret-store';
import {
  createStreamRouteCache,
  type StreamRouteCache,
} from '../modules/security/stream-route-cache';
import { LocalSourceAdapter } from '../modules/library-sources/local-source';
import { WebDavSourceAdapter } from '../modules/library-sources/webdav-source';
import { OpenListClient } from '../modules/remote-mounts/openlist-client';
import { Pan115Client } from '../modules/remote-mounts/pan115-client';
import {
  createRemoteMountStore,
  listOpenListTree,
  listPan115Tree,
  listWebDavTree,
  searchOpenListMounts,
  searchOpenListTree,
  searchPan115Tree,
} from '../modules/remote-mounts/tree-service';
import type { SourceAdapter } from '../modules/library-sources/types';
import { ScanJobController } from '../modules/library-scanner/job-controller';
import {
  createLocalScanDriver,
  markAvailabilityAfterScan,
  walkSourceTree,
} from '../modules/library-scanner/local-scanner';
import {
  createWebDavScanDriver,
  persistSourceHealth,
  readPersistedHealth,
  type SourceHealthState,
} from '../modules/library-scanner/webdav-scanner';
import {
  createLocalSourceFromSelection,
  createWebDavSource,
  getAdapterForSource,
  removeSource,
  testWebDavConnection,
} from '../modules/catalog/source-service';
import { createCatalogRepository } from '../modules/catalog/repository';
import { createCatalogQueryService } from '../modules/catalog/query-service';
import { migrateLegacyProgressForSource } from '../modules/catalog/legacy-progress';
import {
  isCreateLocalSourceInput,
  isSourcePurpose,
  isCreateWebDavSourceInput,
  err,
  ok,
} from '../../shared/types';
import type { ServerConfig } from '../../shared/types';
import type {
  ActionResult,
  FavoriteInput,
  FavoriteItem,
  ScanProgressEvent,
  SourceCapabilities,
  SourceListEntry,
  VideoPlaylistItemInput,
} from '../../shared/types';
import { isMediaRef } from '../../shared/types';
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
  SubtitleService,
  cleanupTempFiles,
  type ImportSubtitleInput,
} from '../modules/media-operations/subtitle-service';
import {
  describeItemFields,
  importItemImages,
  restoreManualFields,
  toEditorActionResult,
  type ManualPatch,
} from '../modules/metadata/editor-service';
import {
  mapDeleteExecuteResult,
  mapDeletePreviewResult,
  SafeDeleteService,
} from '../modules/media-operations/delete-service';
import {
  clearNowPlaying,
  parseNowPlaying,
  readNowPlaying,
  writeNowPlaying,
} from '../modules/playback-state/now-playing';
import { resolveSeriesResume } from '../modules/playback-state/resume-resolver';
import { readWindowMemory } from '../modules/ui-shell/window-state';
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
  setMusicEngineActive,
} from '../modules/playback-engine/music-active';
import { SleepTimer } from '../modules/ui-shell/sleep-timer';
import { setCompactMode, setMusicMode, getWindowProfile } from '../modules/ui-shell/compact-window';
import { getResourcePressure } from '../modules/ui-shell/resource-guard';
import {
  closeDeskLyrics,
  isDesktopLyricsSupported,
  isDeskLyricsOpen,
  openDeskLyrics,
  pushDeskLyricsState,
  setDeskLyricsPersistence,
  setDeskLyricsStyle,
} from '../modules/ui-shell/desk-lyrics';
import { exportM3u8, exportXspf, toExportInfo, type PlaylistTrackInfo } from '../modules/playback-engine/playlist-io';
import { registerCoversPartition, registerLyricsPartition, readLyricsCache, saveLyricsFromTags } from '../modules/library-scanner/cover-service';
import { buildDiagnosticsSummary } from '../modules/diagnostics';
import {
  createUnifiedQueryService,
  type OnlineContinueInput,
} from '../modules/catalog/unified-query';
import {
  AutoNextController,
  pickNextEpisode,
  pickPreviousEpisode,
  wireAutoNext,
} from '../modules/playback-state/auto-next';
import { SkipController, parseMediaSegments, type SkipSegment } from '../modules/playback-state/skip-segments';
import type { AutoNextEpisodeLike } from '../modules/playback-state/auto-next';
import type { ResumeEpisodeInput } from '../../shared/types/playback';
import type { ProbeItemInput } from '../../shared/types/media-info';
import {
  isCatalogBrowseQuery,
  isCatalogSearchQuery,
} from '../../shared/types';
import type { CatalogBrowseQuery, CatalogSearchQuery } from '../../shared/types';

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

const dlnaMediaRelay = new DlnaMediaRelay();
let activeDlnaControlUrl: string | null = null;

export function stopDlnaRelay(): void {
  activeDlnaControlUrl = null;
  void dlnaMediaRelay.stop();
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

/** 歌单条目引用校验（QYP3-015 契约）：music:<sourceId>:<trackId>。 */
function isPlaylistItemRef(value: unknown): value is string {
  return typeof value === 'string' && /^music:\d+:\d+$/.test(value);
}

function isLocalFilePath(path: string): boolean {
  return path.startsWith('/') || /^[a-zA-Z]:\\/.test(path) || path.startsWith('file://');
}

interface ActiveServer {
  config: {
    id: number;
    type: string;
    name: string;
    base_url: string;
    api_key?: string;
    user_id?: string;
  };
  client: ReturnType<typeof createClient>;
}

/**
 * Single source of truth for iterating active, logged-in servers.
 * Every online handler must use this instead of hand-rolling the loop,
 * so auth checks and error handling stay consistent.
 * API keys come from the SecretStore; the plaintext column is legacy only.
 */
function getActiveServerClients(
  storage: ReturnType<typeof createStorage>,
  secretStore: SecretStore
): ActiveServer[] {
  return storage
    .getServers()
    .filter((s) => s.is_active && s.user_id)
    .map((server) => ({ server, apiKey: resolveServerApiKey(server, secretStore) }))
    .filter((entry): entry is { server: typeof entry.server; apiKey: string } => entry.apiKey !== null)
    .map(({ server, apiKey }) => ({
      config: { ...server, api_key: apiKey },
      client: createClient({
        type: server.type as 'jellyfin' | 'emby',
        baseUrl: server.base_url,
        apiKey,
        userId: server.user_id,
      }),
    }));
}

function describeNetworkError(err: unknown): string {
  const e = err as { code?: string; message?: string };
  const code = e?.code || '';
  if (code === 'ECONNREFUSED') return '连接被拒绝，请确认服务器地址和端口';
  if (code === 'ETIMEDOUT' || e?.message?.includes('timeout')) return '连接超时，请检查网络';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析地址，请检查服务器地址';
  if (code === 'ECONNRESET') return '连接被重置';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达，请检查 IP 地址';
  return e?.message ? `连接失败: ${e.message}` : '无法连接到服务器';
}

/** 自绘缩放热区允许的边/角缩写（QYP3-042）。 */
const RESIZE_EDGES = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

export interface IpcHandlerDeps {
  /**
   * qy-stream 路由表（QYP3-037）：与主进程入口注册的协议处理器共用同一实例。
   * 未注入时自查一份（测试/独立启动场景）。
   */
  streamRoutes?: StreamRouteCache;
  /** 静态资源路由池（Subsonic 封面 / Trickplay 雪碧图），与音频池隔离防 LRU 驱逐。 */
  assetRoutes?: StreamRouteCache;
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

  ipcMain.handle(IPC_CHANNELS.LICENSE.GET_STATUS, () => ok(licenseService.getStatus()));
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.ACTIVATE_ONLINE,
    async (_event, input: { licenseKey?: string; serverUrl?: string }) =>
      licenseService.activateOnline(input?.licenseKey ?? '', input?.serverUrl)
  );
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.ACTIVATE_OFFLINE,
    (_event, input: { token?: string }) => licenseService.activateOffline(input?.token ?? '')
  );
  ipcMain.handle(IPC_CHANNELS.LICENSE.IMPORT_FILE, async () => {
    const { dialog } = await import('electron');
    const picked = await dialog.showOpenDialog({
      title: '选择离线授权文件',
      properties: ['openFile'],
      filters: [{ name: '授权文件 (*.lic, *.txt)', extensions: ['lic', 'txt'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return err('CANCELLED', '已取消选择授权文件');
    }
    try {
      const content = await readFile(picked.filePaths[0], 'utf8');
      if (Buffer.byteLength(content, 'utf8') > 64 * 1024) {
        return err('VALIDATION_FAILED', '授权文件体积异常，请检查是否选错文件');
      }
      return licenseService.activateOffline(content);
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '读取授权文件失败');
    }
  });
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.DEACTIVATE,
    async (_event, opts?: { forceLocal?: boolean }) =>
      licenseService.deactivate({ forceLocal: opts?.forceLocal === true })
  );
  ipcMain.handle(IPC_CHANNELS.LICENSE.CHECK_STATUS, async () =>
    licenseService.checkOnlineStatus({ force: true })
  );

  // 后台非阻塞软检查（7 天周期，断网静默保持现状）
  const softCheckTimer = setTimeout(() => {
    void licenseService.checkOnlineStatus({ force: false });
  }, 15_000);
  softCheckTimer.unref?.();

  // Secret storage: one-time legacy token migration happens here so that
  // plaintext api_key columns are cleared as soon as the app starts.
  // Failure must never block app startup: the legacy column stays as-is and
  // the next launch retries. The log must not contain the token itself.
  const secretStore = createSecretStore(db);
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

  // Auto-next cancel (user / renderer reports no next episode).
  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.CANCEL, (_event, reason: unknown) => {
    autoNext.cancel(reason === 'no-next-episode' ? 'no-next-episode' : 'user');
    return ok({ cancelled: true });
  });

  // Skip intro/outro settings (剧集限定；main 侧每次命中实时读取)。
  ipcMain.handle(IPC_CHANNELS.APP.GET_VERSION, () =>
    ok({ version: formatAppDisplayVersion(app.getVersion()) })
  );
  ipcMain.handle(IPC_CHANNELS.APP.GET_MEMORY, () => ok(totalmem()));

  // 音乐库（QYP3-008/055）：范围 = 音乐域来源（purpose='music'，见
  // listMusicSourceIds）——域与用途绑定，影视来源（含 QYP3-041 拆域遗留）
  // 扫出的音轨不进音乐界面
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_ALBUMS, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200); // 页 ≤200（§16.4）
    return ok({ albums: catalogRepo.listMusicAlbums(catalogRepo.listMusicSourceIds(), limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_ALBUM_TRACKS,
    (_event, args: { albumartist: string; album: string }) => {
      return ok({
        tracks: catalogRepo.listAlbumTracks(
          catalogRepo.listMusicSourceIds(),
          args.albumartist,
          args.album
        ),
      });
    }
  );

  // 当前播放的音乐（QYP3-053）：只存"上次在放哪首 + 放到哪"，**不写历史**。
  // 用户诉求：音频不需要记录进度，也不要进播放历史；下次启动只是把播放条
  // 恢复出来（不自动出声），点同一首从头播。校验复用 parseNowPlaying——
  // 落盘与读回共用同一套规则，坏数据在入口就被挡住。
  ipcMain.handle(IPC_CHANNELS.MUSIC.SET_NOW_PLAYING, (_event, args: unknown) => {
    const candidate =
      args && typeof args === 'object'
        ? { ...(args as Record<string, unknown>), updatedAt: Date.now() }
        : args;
    const record = parseNowPlaying(JSON.stringify(candidate));
    if (!record) return err('VALIDATION_FAILED', '音乐状态参数不合法');
    writeNowPlaying(storage, record);
    return ok({ saved: true });
  });

  // 清除"当前播放的音乐"（QYP3-068p）：会话结束时把待播记录一并作废，
  // 否则下次启动又会把播放条恢复出来（用户以为已经结束了）。
  ipcMain.handle(IPC_CHANNELS.MUSIC.CLEAR_NOW_PLAYING, () => {
    clearNowPlaying(storage);
    return ok({ cleared: true });
  });

  // 启动恢复（QYP3-053）：把记录补成渲染层可直接入队的 MusicTrackInput。
  // 音轨/来源已被删除时清掉记录并回 null——恢复出一条点不动的曲目更糟。
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_NOW_PLAYING, () => {
    const record = readNowPlaying(storage);
    if (!record) return ok({ record: null });
    // QYP3-068p：音乐播放条只属于音乐模式（切回影视即结束会话）。记忆里
    // 上次不是音乐模式时，这条待播记录恢复出来也没有归属——作废它，免得
    // 影视界面上挂着一条不属于它的播放条。
    if (readWindowMemory(storage)?.music !== true) {
      clearNowPlaying(storage);
      return ok({ record: null });
    }
    if (record.type === 'server') {
      // 服务器被删掉时同样作废记录（对称于下面的音轨分支）
      const provider = record.provider ?? 'jellyfin';
      const alive = storage
        .getServers()
        .some((s) => s.id === record.serverId && s.type === provider);
      if (!alive) {
        clearNowPlaying(storage);
        return ok({ record: null });
      }
      return ok({
        record: {
          type: 'server',
          position: record.position,
          duration: record.duration ?? null,
          updatedAt: record.updatedAt,
          input: {
            trackId: 0,
            sourceId: 0,
            serverId: record.serverId,
            provider,
            itemId: record.itemId,
            title: record.title,
            artist: record.artist ?? null,
            albumartist: record.albumartist ?? null,
            duration: record.duration ?? null,
            path: '',
            codec: null,
          },
        },
      });
    }
    const track = catalogRepo.getMusicTrack(record.sourceId!, record.trackId!);
    // 来源必须仍是音乐域（QYP3-055）：来源被转成影视域后音轨已不可播，
    // 恢复出一条点不动的曲目更糟——作废记录
    const source = track
      ? catalogRepo
          .listSources()
          .find((s) => s.id === record.sourceId && s.purpose === 'music')
      : undefined;
    if (!track || !source) {
      clearNowPlaying(storage);
      return ok({ record: null });
    }
    return ok({
      record: {
        type: 'track',
        position: record.position,
        duration: record.duration ?? track.duration ?? null,
        updatedAt: record.updatedAt,
        input: {
          trackId: track.id,
          sourceId: track.source_id,
          title: track.title,
          artist: track.artist,
          albumartist: track.albumartist,
          duration: record.duration ?? track.duration ?? null,
          path: track.path,
          codec: track.codec,
        },
      },
    });
  });

  // 服务器音乐会话（QYP3-038）：webaudio 播放不经 LOAD_FILE，Sessions/Playing
  // 要在这里发起。playSessionId 返回给渲染层，Progress/Stopped 必须携带同一
  // id（Emby 缺失 → 400，UserData 永不更新——实测教训）。严格按 serverId 路由。
  ipcMain.handle(
    IPC_CHANNELS.MUSIC.START_SERVER_SESSION,
    (_event, args: {
      serverId?: number;
      provider?: 'jellyfin' | 'emby';
      itemId?: string;
      mediaSourceId?: string;
      title?: string;
    }) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' && args.itemId ? args.itemId : null;
      const provider = args?.provider === 'emby' ? 'emby' : 'jellyfin';
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '服务器音乐会话参数不合法');
      }
      const server = storage
        .getServers()
        .find((s) => s.id === serverId && s.type === provider && s.is_active && s.user_id);
      if (!server) return err('NOT_FOUND', '服务器不存在或未激活');
      const apiKey = resolveServerApiKey(server, secretStore);
      if (!apiKey) return err('AUTH_REQUIRED', '服务器未登录，请先在媒体库中完成登录');
      const playSessionId = randomUUID();
      const client = createClient({
        type: server.type as 'jellyfin' | 'emby',
        baseUrl: server.base_url,
        apiKey,
        userId: server.user_id,
      });
      // fire-and-forget：报告失败只损失服务端会话展示，不阻塞起播
      void client
        .reportPlayingStart(itemId, args?.mediaSourceId || itemId, playSessionId, 'DirectPlay')
        .catch(() => {});
      return ok({ playSessionId });
    }
  );

  // 服务器音乐进度（QYP3-038）：只回传服务器（QYP3-053 起不再落本地两表
  // ——音乐不进播放历史，本地只留"当前播放的音乐"一条状态）。
  ipcMain.handle(
    IPC_CHANNELS.MUSIC.REPORT_SERVER_PROGRESS,
    (_event, args: {
      serverId?: number;
      provider?: 'jellyfin' | 'emby';
      itemId?: string;
      mediaSourceId?: string;
      title?: string;
      position: number;
      duration?: number;
      isFinished?: boolean;
      /** 收尾（跳曲/停止/换曲）：走 Stopped 端点落位，是否看完由比率另算。 */
      isStopped?: boolean;
      playSessionId?: string;
    }) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' && args.itemId ? args.itemId : null;
      const provider = args?.provider === 'emby' ? 'emby' : 'jellyfin';
      const position = Number(args?.position);
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '服务器音乐进度参数不合法');
      }
      if (!Number.isFinite(position) || position < 0) {
        return err('VALIDATION_FAILED', '进度参数不合法');
      }
      const duration = Number(args?.duration);
      const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : undefined;
      const isFinished =
        args?.isFinished === true ||
        (safeDuration !== undefined && safeDuration > 0 && position / safeDuration > 0.9);
      // 回传服务器：严格按 serverId 路由，失败静默。收尾一律 Stopped
      //（Emby 仅在 Stopped 时把 PositionTicks 写入 UserData——实测教训）；
      // 是否标记看完由位置比率决定，与 mpv 引擎的回传语义一致。
      const server = storage
        .getServers()
        .find((s) => s.id === serverId && s.type === provider && s.is_active && s.user_id);
      if (server) {
        const apiKey = resolveServerApiKey(server, secretStore);
        if (apiKey) {
          const client = createClient({
            type: server.type as 'jellyfin' | 'emby',
            baseUrl: server.base_url,
            apiKey,
            userId: server.user_id,
          });
          void client
            .reportProgress(
              itemId,
              args?.mediaSourceId || itemId,
              Math.floor(position * 10000000),
              isFinished || args?.isStopped === true,
              false,
              'DirectPlay',
              args?.playSessionId
            )
            .catch(() => {});
        }
      }
      return ok({ saved: true });
    }
  );

  // ------------------------------------------------------------------
  // 睡眠定时（P2）：到点暂停播放（音乐/视频通用）
  // ------------------------------------------------------------------
  const sleepTimer = new SleepTimer({
    now: () => Date.now(),
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (handle) => clearTimeout(handle),
    onExpire: () => {
      // 先取消可能正在倒计时的自动连播（否则"停止"后下一集仍会起播）；
      // 复用 'user' 原因：语义就是"用户主动停止"，overlay 据此收起
      autoNext.cancel('user');
      // mpv（视频或 mpv 引擎音乐）直接暂停；renderer 引擎音乐由
      // renderer 收到 ON_EXPIRED 后自行暂停
      if (player.isReady()) void player.pause().catch(() => {});
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.SLEEP.ON_EXPIRED);
      }
    },
  });

  ipcMain.handle(IPC_CHANNELS.SLEEP.GET_STATE, () => ok(sleepTimer.state()));

  ipcMain.handle(IPC_CHANNELS.SLEEP.SET, (_event, args: { minutes?: number | 'end-of-item' }) => {
    sleepTimer.set(args?.minutes);
    return ok(sleepTimer.state());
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

  // 精简模式浮窗（QYP3-035）：主窗口原地缩小/复原（renderer 侧 state 由
  // 渲染层持有；这里只管窗口几何，跨进程无频谱转发）
  ipcMain.handle(IPC_CHANNELS.WINDOW.SET_COMPACT_MODE, (_event, enabled: boolean) => {
    if (enabled) {
      const gate = licenseService.requireFeature('compact-mode');
      if (!gate.ok) return gate;
    }
    const compact = setCompactMode(getMainWindow?.(), Boolean(enabled));
    return ok({ compact });
  });

  // 音乐模式窗口（QYP3-044）：主窗口原地改成竖窄屏；几何与精简浮窗共用
  // 同一份"正常几何"记忆（ui-shell/compact-window.ts）
  ipcMain.handle(IPC_CHANNELS.WINDOW.SET_MUSIC_MODE, (_event, enabled: boolean) => {
    const music = setMusicMode(getMainWindow?.(), Boolean(enabled));
    return ok({ music });
  });

  // 渲染层 reload（dev 热重载）后回填：窗口几何在主进程，store 在渲染层，
  // 不回填就会在小窗口里画出完整影视界面
  ipcMain.handle(IPC_CHANNELS.WINDOW.GET_PROFILE, () => ok(getWindowProfile()));

  // 系统资源压力（QYP3-036）：性能保护据此降帧。取值为主进程最近一次采样，
  // 变化时由主进程主动推送（ON_PRESSURE）。
  ipcMain.handle(IPC_CHANNELS.RESOURCE.GET_PRESSURE, () => ok(getResourcePressure()));

  // ---- 无边框窗口控制（QYP3-042）----------------------------------------
  // 窗口没有系统边框后，最小化/最大化/关闭与"拖边缘缩放"都得自己来。
  // 关闭按钮走 win.close()：window-all-closed → app.quit()（关闭主窗口=退出
  // 应用，托盘不可靠，见 AGENTS.md 硬性约束 5）。
  ipcMain.handle(IPC_CHANNELS.WINDOW.MINIMIZE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) win.minimize();
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.CLOSE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) win.close();
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.IS_MAXIMIZED, () => {
    const win = getMainWindow?.();
    return ok(Boolean(win && !win.isDestroyed() && win.isMaximized()));
  });

  /**
   * 自绘缩放热区（QYP3-042）：渲染层只报"鼠标位移增量"，真实 bounds 由主进程
   * 从当前窗口几何算——渲染层拿不到窗口在屏幕上的位置，坐标换算会漂。
   * 最大化状态下忽略（此时不应改尺寸）。
   */
  ipcMain.handle(
    IPC_CHANNELS.WINDOW.RESIZE_DELTA,
    (_event, args: { edge?: string; dx?: number; dy?: number }) => {
      const edge = String(args?.edge ?? '');
      if (!RESIZE_EDGES.has(edge)) return err('VALIDATION_FAILED', '缩放方向不合法');
      const dx = Number(args?.dx) || 0;
      const dy = Number(args?.dy) || 0;
      const win = getMainWindow?.();
      if (!win || win.isDestroyed() || win.isMaximized()) return ok(false);
      const [minW, minH] = win.getMinimumSize();
      const b = win.getBounds();
      let { x, y, width, height } = b;
      if (edge.includes('e')) width = b.width + dx;
      if (edge.includes('s')) height = b.height + dy;
      if (edge.includes('w')) width = b.width - dx;
      if (edge.includes('n')) height = b.height - dy;
      width = Math.max(minW, Math.round(width));
      height = Math.max(minH, Math.round(height));
      // 被最小尺寸夹住时，左/上边不能跟着鼠标继续漂（否则窗口会"跑"）
      if (edge.includes('w')) x = b.x + (b.width - width);
      if (edge.includes('n')) y = b.y + (b.height - height);
      win.setBounds({ x, y, width, height });
      return ok(true);
    }
  );

  // ------------------------------------------------------------------
  // 歌单（QYP3-015/016/017）
  // ------------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.PLAYLIST.LIST, () => ok({ playlists: catalogRepo.listPlaylists() }));

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.CREATE, (_event, args: { name: string }) => {
    const name = typeof args?.name === 'string' ? args.name.trim().slice(0, 128) : '';
    if (!name) return err('VALIDATION_FAILED', '歌单名不能为空');
    return ok({ id: catalogRepo.createPlaylist(name) });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.RENAME, (_event, args: { id: number; name: string }) => {
    const id = Number(args?.id);
    const name = typeof args?.name === 'string' ? args.name.trim().slice(0, 128) : '';
    if (!Number.isInteger(id) || id <= 0 || !name) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    return ok({ updated: catalogRepo.renamePlaylist(id, name) });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.DELETE, (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    catalogRepo.deletePlaylist(id);
    return ok({ deleted: true });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.GET_ITEMS, (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return ok({ items: catalogRepo.listPlaylistItems(id) });
  });

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.ADD_ITEMS,
    (_event, args: { id: number; refs: string[] }) => {
      const id = Number(args?.id);
      const refs = Array.isArray(args?.refs)
        ? args.refs.filter((r): r is string => isPlaylistItemRef(r))
        : [];
      if (!Number.isInteger(id) || id <= 0 || refs.length === 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const added = catalogRepo.addManyToPlaylist(id, refs);
      return ok({ added });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.REMOVE_ITEM,
    (_event, args: { id: number; position: number }) => {
      const id = Number(args?.id);
      const position = Number(args?.position);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(position) || position < 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      return ok({ removed: catalogRepo.removeFromPlaylist(id, position) });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.REORDER,
    (_event, args: { id: number; from: number; to: number }) => {
      const id = Number(args?.id);
      const from = Number(args?.from);
      const to = Number(args?.to);
      if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
      return ok({ reordered: catalogRepo.reorderPlaylistItem(id, from, to) });
    }
  );

  // 导出（QYP3-016/017）：保存对话框 → 生成内容 → 写盘。凭据永不内嵌。
  ipcMain.handle(IPC_CHANNELS.PLAYLIST.EXPORT_M3U8, async (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return exportPlaylistFile(id, 'm3u8', catalogRepo);
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.EXPORT_XSPF, async (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return ok(await exportPlaylistXspf(id, catalogRepo, catalogRepo.listPlaylists().find((p) => p.id === id)?.name ?? 'playlist'));
  });


  // 歌词（QYP3-019/021）：读歌词缓存（扫描期从标签落盘；无词返回 hasLyrics=false）
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_LYRICS, async (_event, args: { trackId: number }) => {
    const trackId = Number(args?.trackId);
    if (!Number.isInteger(trackId) || trackId <= 0) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    const content = await readLyricsCache(trackId, lyricsDir);
    return ok({ hasLyrics: content !== null, content });
  });

  // 服务器曲目歌词（QYP3-020b）：Jellyfin 10.9+ `/Audio/{id}/Lyrics` →
  // 归一成 LRC 文本（面板/桌面歌词与本地歌词共用同一份解析）。
  // 无词/端点不存在（Emby）/网络失败一律 hasLyrics=false，绝不阻塞播放。
  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_SERVER_LYRICS,
    async (
      _event,
      args: {
        serverId: number;
        itemId: string;
        provider?: 'jellyfin' | 'emby' | 'subsonic';
        artist?: string;
        title?: string;
      }
    ) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' ? args.itemId.trim() : '';
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      try {
        if (args?.provider === 'subsonic') {
          const client = createSubsonicStore(db, secretStore).createClient(serverId);
          const content = await client.getLyrics({
            songId: itemId,
            artist: typeof args.artist === 'string' ? args.artist : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
          });
          return ok({ hasLyrics: content !== null, content });
        }
        const binding = bindServerById(storage, secretStore, serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const lyrics = await client.getLyrics(itemId);
        const content = lyricsToLrc(lyrics);
        return ok({ hasLyrics: content !== null, content });
      } catch (e) {
        console.error('[LYRICS] 服务器歌词获取失败:', e instanceof Error ? e.message : e);
        return ok({ hasLyrics: false, content: null });
      }
    }
  );

  // 手动导入歌词（QYP3-021）：.lrc 文本 → <lyricsDir>/<trackId>.lrc。
  // 歌词属人工编辑资产（受保护分区），导入即覆盖，返回内容供面板立即显示。
  ipcMain.handle(IPC_CHANNELS.MUSIC.IMPORT_LYRICS, async (_event, args: { trackId: number }) => {
    const trackId = Number(args?.trackId);
    if (!Number.isInteger(trackId) || trackId <= 0) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: '歌词', extensions: ['lrc', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return ok({ imported: false, content: null });
    }
    const { readFile } = await import('node:fs/promises');
    let content: string;
    try {
      content = await readFile(result.filePaths[0], 'utf8');
    } catch {
      return err('INTERNAL', '读取歌词文件失败');
    }
    if (content.trim().length === 0) {
      return err('VALIDATION_FAILED', '歌词文件为空');
    }
    const saved = await saveLyricsFromTags(trackId, lyricsDir, content);
    if (!saved) {
      return err('INTERNAL', '保存歌词失败');
    }
    return ok({ imported: true, content });
  });

  // ---- 桌面歌词（ADR-0008 / QYP3-022）------------------------------------
  // 样式与位置持久化在 app_config：deskLyrics.fontSize / .locked / .pos
  const DESKLYRICS_KEY = {
    fontSize: 'deskLyrics.fontSize',
    locked: 'deskLyrics.locked',
    pos: 'deskLyrics.pos',
  };
  function readDeskLyricsConfig(): { fontSize: number; locked: boolean; pos: { x: number; y: number } | null } {
    let pos: { x: number; y: number } | null = null;
    try {
      const raw = storage.getConfig(DESKLYRICS_KEY.pos);
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: number; y?: number };
        if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          pos = { x: Number(parsed.x), y: Number(parsed.y) };
        }
      }
    } catch {
      pos = null;
    }
    const fontSize = Number(storage.getConfig(DESKLYRICS_KEY.fontSize));
    return {
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 28,
      locked: storage.getConfig(DESKLYRICS_KEY.locked) !== 'false',
      pos,
    };
  }
  setDeskLyricsPersistence({
    onMove: (pos) => {
      try {
        storage.setConfig(DESKLYRICS_KEY.pos, JSON.stringify(pos));
      } catch {
        // 位置丢失不影响功能
      }
    },
  });

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.SHOW, () => {
    const gate = licenseService.requireFeature('desk-lyrics');
    if (!gate.ok) return gate;
    if (!isDesktopLyricsSupported()) {
      return err('UNAVAILABLE', '当前会话不支持透明置顶窗口（Wayland 会话下不可用）');
    }
    const cfg = readDeskLyricsConfig();
    openDeskLyrics({ ...(cfg.pos ?? {}), style: { fontSize: cfg.fontSize, locked: cfg.locked } });
    setDeskLyricsStyle({ fontSize: cfg.fontSize, locked: cfg.locked });
    return ok({ open: true, ...cfg });
  });

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.HIDE, () => {
    closeDeskLyrics();
    return ok({ open: false });
  });

  ipcMain.handle(
    IPC_CHANNELS.DESKLYRICS.STATE,
    (_event, args: { title?: string; content?: string | null; position?: number; isPlaying?: boolean }) => {
      pushDeskLyricsState({
        title: typeof args?.title === 'string' ? args.title : '',
        content: typeof args?.content === 'string' ? args.content : null,
        position: Number(args?.position) || 0,
        isPlaying: args?.isPlaying === true,
      });
      return ok({ delivered: isDeskLyricsOpen() });
    }
  );

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.SET_STYLE, (_event, args: { fontSize?: number; locked?: boolean }) => {
    const current = readDeskLyricsConfig();
    const fontSize = Number(args?.fontSize);
    const next = {
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? Math.round(fontSize) : current.fontSize,
      locked: typeof args?.locked === 'boolean' ? args.locked : current.locked,
    };
    try {
      storage.setConfig(DESKLYRICS_KEY.fontSize, String(next.fontSize));
      storage.setConfig(DESKLYRICS_KEY.locked, next.locked ? 'true' : 'false');
    } catch {
      // 持久化失败不阻断当次生效
    }
    setDeskLyricsStyle(next);
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.SET_ENGINE_ACTIVE, (_event, value: unknown) => {
    setMusicEngineActive(value === true);
    return ok({ value: Boolean(value) });
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_TRACKS, (_event, args: { offset?: number; limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200); // 页 ≤200（§16.4）
    const offset = Math.max(Number(args?.offset) || 0, 0);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ tracks: catalogRepo.listMusicTracksPaged(sourceIds, offset, limit) });
  });

  // 歌手聚合 + 单歌手专辑（QYP3-008a）
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_ARTISTS, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ artists: catalogRepo.listMusicArtists(sourceIds, limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_ARTIST_ALBUMS,
    (_event, args: { albumartist: string; limit?: number }) => {
      const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
      if (typeof args?.albumartist !== 'string') {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const sourceIds = catalogRepo.listMusicSourceIds();
      return ok({ albums: catalogRepo.listArtistAlbums(sourceIds, args.albumartist, limit) });
    }
  );

  // 收藏（QYP3-008a）：music 条目不在 catalog_user_state 域内，标记落在音轨行
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_FAVORITES, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ tracks: catalogRepo.listFavoriteMusicTracks(sourceIds, limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.SET_FAVORITE,
    (_event, args: { trackId: number; favorite: boolean }) => {
      const trackId = Number(args?.trackId);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const favorite = args?.favorite === true;
      catalogRepo.setMusicFavorite(trackId, favorite);
      return ok({ trackId, favorite });
    }
  );

  // 播放期回填真实时长（QYP3-052）：渲染层在拿到真实 duration 后报一次，
  // 只对本地/WebDAV 曲目（服务器曲目 trackId = 0，不落本地库）
  ipcMain.handle(
    IPC_CHANNELS.MUSIC.SET_TRACK_DURATION,
    (_event, args: { trackId: number; duration: number }) => {
      const trackId = Number(args?.trackId);
      const duration = Number(args?.duration);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      if (!Number.isFinite(duration) || duration <= 0 || duration > 24 * 3600) {
        return err('VALIDATION_FAILED', '时长不合法');
      }
      catalogRepo.setMusicTrackDuration(trackId, duration);
      return ok({ trackId, duration });
    }
  );

  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.GET_SETTINGS, () => {
    return ok({
      skipIntro: storage.getConfig('playback.skipIntro') !== 'false',
      skipOutro: storage.getConfig('playback.skipOutro') === 'true',
    });
  });
  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.SET_SETTING, (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) return err('VALIDATION_FAILED', '参数不合法');
    const { key, enabled } = input as { key?: unknown; enabled?: unknown };
    if (key !== 'skipIntro' && key !== 'skipOutro') return err('VALIDATION_FAILED', '不支持的设置项');
    if (typeof enabled !== 'boolean') return err('VALIDATION_FAILED', '开关值不合法');
    storage.setConfig(`playback.${key}`, enabled ? 'true' : 'false');
    return ok({ key, enabled });
  });

  // 剧集自定义片头/片尾（migration 006，scope=series 整剧生效）。
  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.GET_OVERRIDE, (_event, input: unknown) => {
    if (!isSkipOverrideRef(input)) return err('VALIDATION_FAILED', '引用不合法');
    const ref = input as { serverType: 'jellyfin' | 'emby'; serverId: number; itemId: string; seriesName: string };
    return ok({ override: storage.getSkipOverride(ref.serverType, ref.serverId, ref.itemId, ref.seriesName) });
  });
  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.SET_OVERRIDE, (_event, input: unknown) => {
    if (!isSkipOverrideRef(input)) return err('VALIDATION_FAILED', '引用不合法');
    const ref = input as {
      serverType: 'jellyfin' | 'emby';
      serverId: number;
      itemId: string;
      seriesName: string;
      intro?: { start?: unknown; end?: unknown } | null;
      outro?: { start?: unknown; end?: unknown } | null;
    };
    const parseRange = (r: { start?: unknown; end?: unknown } | null | undefined) => {
      if (typeof r !== 'object' || r === null) return null;
      const start = Number(r.start);
      const end = Number(r.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0 || start >= end) return null;
      return { start, end };
    };
    // 两个类型都未提供/非法 → 整行清除语义（storage 写 null 值）。
    storage.setSkipOverride(ref.serverType, ref.serverId, 'series', ref.seriesName, {
      intro: parseRange(ref.intro),
      outro: parseRange(ref.outro),
    });
    return ok({ saved: true });
  });

  // ---- Diagnostics (QYP2-037): redacted, shareable snapshot ----
  // qy-file://audio 协议桥注册（QYP3-010）：local 来源 → resolveInside
  // 适配器；每次调用即时查表（来源删除即刻失效，无陈旧句柄）。
  {
    registerAudioSourceProvider((sourceId) => {
      const source = catalogRepo.getSource(sourceId);
      if (!source || source.kind !== 'local') return undefined;
      return LocalSourceAdapter.fromSource(sourceId, source.root);
    });
  }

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
  // QYP3-005：音乐封面（派生缓存，可清扫后按需再生成）
  registerCoversPartition(cacheManager, join(app.getPath('userData'), 'covers'));
  // 在线媒体库海报与封面磁盘缓存（派生缓存，256MB 配额，mtime-LRU，可清扫）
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
  // QYP3-019：歌词（人工可编辑，永不清扫）
  registerLyricsPartition(cacheManager, lyricsDir);
  // QYP4-010/011：在线视频本地挂载字幕（受保护，永不清扫）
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

  // 离线频谱（QYP3-050）：mpv 音源的真频谱，ffmpeg 预算后落盘；派生缓存，
  // 可清扫（删了下次播放重算）。没有 ffmpeg 的机器上这个目录永远是空的。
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
    sweep: () => cacheManager.sweep('music-spectrum', MUSIC_SPECTRUM_QUOTA_BYTES),
    onSettled: (event) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.MUSIC.ON_SPECTRUM_READY, event);
      }
    },
  });
  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_SPECTRUM, () => {
    // 非关键路径：永远返回结果（ready/pending/unavailable/failed/none），
    // 不抛错、不弹窗——拿不到就是"这条曲目还是没有频谱"。
    return ok(musicSpectrum?.get() ?? { status: 'none' });
  });

  const qosMetrics = new QosMetricsCollector();
  player.on('buffering', (isBuffering: boolean) => {
    qosMetrics.recordPauseForCache(isBuffering);
  });
  player.on('file-loaded', () => {
    qosMetrics.markFileLoaded();
  });

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS.SUMMARY, () => {
    return ok(
      buildDiagnosticsSummary({
        appVersion: app.getVersion(),
        servers: storage.getServers(),
        cacheManager,
        subsystems: [
          { id: 'sqlite', ok: Boolean(db), detail: '已打开' },
          { id: 'player', ok: player.isReady(), detail: player.isReady() ? 'mpv 就绪' : '未启动' },
          { id: 'license', ok: true, detail: licenseService.isPro() ? 'Pro 已激活' : '免费基础版' },
        ],
        license: licenseService.getDiagnostics(),
      })
    );
  });

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS.QOS, () => {
    return ok(qosMetrics.getSnapshot());
  });

  ipcMain.handle(IPC_CHANNELS.CACHE.LIST, () => {
    const summary = buildDiagnosticsSummary({
      appVersion: app.getVersion(),
      servers: [],
      cacheManager,
      subsystems: [],
    });
    return ok(summary.caches);
  });

  ipcMain.handle(IPC_CHANNELS.CACHE.SWEEP, (_event, partitionId?: string) => {
    try {
      if (partitionId) {
        const part = cacheManager.list().find((p) => p.id === partitionId);
        if (!part) return err('NOT_FOUND', `未找到缓存分区: ${partitionId}`);
        if (!part.sweepable) return ok({ deletedFiles: 0, freedBytes: 0 });
        return ok(cacheManager.sweep(partitionId, Number.MAX_SAFE_INTEGER));
      }
      let deletedFiles = 0;
      let freedBytes = 0;
      for (const part of cacheManager.list()) {
        if (!part.sweepable || !part.rootDir) continue;
        const r = cacheManager.sweep(part.id, Number.MAX_SAFE_INTEGER);
        deletedFiles += r.deletedFiles;
        freedBytes += r.freedBytes;
      }
      return ok({ deletedFiles, freedBytes });
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '缓存清理失败');
    }
  });

  const remoteMountStore = createRemoteMountStore(db, secretStore);

  ipcMain.handle(IPC_CHANNELS.REMOTE.LIST_MOUNTS, (_event, kind?: 'openlist' | '115') => {
    return ok(remoteMountStore.list(kind));
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SAVE_OPENLIST,
    (
      _event,
      input: {
        id?: number;
        name: string;
        baseUrl: string;
        rootPath?: string;
        username?: string;
        password?: string;
        token?: string;
        purpose?: 'video' | 'music';
      }
    ) => {
      if (!input?.name?.trim() || !input?.baseUrl?.trim()) {
        return err('VALIDATION_FAILED', '名称与 OpenList 服务地址不能为空');
      }
      const gate = licenseService.requireFeature('remote-mounts');
      if (!gate.ok) return gate;
      return ok(remoteMountStore.saveOpenList(input));
    }
  );

  ipcMain.handle(IPC_CHANNELS.REMOTE.REMOVE_MOUNT, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效挂载 ID');
    return ok(remoteMountStore.remove(id));
  });

  ipcMain.handle(IPC_CHANNELS.REMOTE.SET_MOUNT_ENABLED, (_event, id: number, enabled: boolean) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效挂载 ID');
    return ok(remoteMountStore.setEnabled(id, Boolean(enabled)));
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.TEST_OPENLIST,
    async (
      _event,
      input: { baseUrl: string; rootPath?: string; username?: string; password?: string; token?: string }
    ) => {
      if (!input?.baseUrl?.trim()) return err('VALIDATION_FAILED', '服务地址不能为空');
      try {
        const client = new OpenListClient({
          url: input.baseUrl.trim(),
          username: input.username?.trim() || undefined,
          password: input.password || undefined,
          token: input.token?.trim() || undefined,
        });
        if (!client.getToken() && input.username && input.password) {
          await client.login();
        }
        const res = await client.listFiles(input.rootPath?.trim() || '/', 1, 20);
        return ok({ count: res.total });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : 'OpenList 连接测试失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SAVE_115,
    (
      _event,
      input: { id?: number; name?: string; cookies?: string; userName?: string; purpose?: 'video' | 'music' }
    ) => {
      if (!input?.name?.trim()) {
        return err('VALIDATION_FAILED', '115 挂载名称不能为空');
      }
      if (!input.id && !input.cookies?.trim()) {
        return err('VALIDATION_FAILED', 'Cookie 不能为空');
      }
      const gate = licenseService.requireFeature('remote-mounts');
      if (!gate.ok) return gate;
      return ok(
        remoteMountStore.savePan115({
          id: input.id,
          name: input.name.trim(),
          cookies: input.cookies?.trim(),
          userName: input.userName?.trim(),
          purpose: input.purpose,
        })
      );
    }
  );

  ipcMain.handle(IPC_CHANNELS.REMOTE.START_115_QR, async () => {
    const gate = licenseService.requireFeature('remote-mounts');
    if (!gate.ok) return gate;
    try {
      const client = new Pan115Client();
      const token = await client.getQrCodeToken();
      return ok(token);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '获取 115 登录二维码失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.POLL_115_QR,
    async (
      _event,
      input: { uid: string; sign: string; time: number; mountName?: string; mountId?: number }
    ) => {
      if (!input?.uid || !input?.sign) {
        return err('VALIDATION_FAILED', '二维码参数缺失');
      }
      try {
        const client = new Pan115Client();
        const result = await client.checkQrCodeStatus({
          uid: input.uid,
          sign: input.sign,
          time: Number(input.time),
        });
        if (result.status === 'success' && result.cookies) {
          const savedMount = remoteMountStore.savePan115({
            id: input.mountId,
            name: input.mountName?.trim() || '115 云盘',
            cookies: result.cookies,
            userName: result.user?.userName,
          });
          return ok({
            status: result.status,
            userName: result.user?.userName,
            savedMount,
          });
        }
        return ok({ status: result.status, errorMsg: result.errorMsg });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '检查扫码状态失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.TEST_115,
    async (_event, input: { mountId?: number; cookies?: string }) => {
      try {
        let cookieStr = input?.cookies?.trim() ?? '';
        if (!cookieStr && input?.mountId) {
          const raw = secretStore.getSecret('pan115', String(input.mountId));
          if (raw) {
            const parsed = JSON.parse(raw) as { cookies?: string };
            cookieStr = parsed.cookies ?? '';
          }
        }
        const client = new Pan115Client(cookieStr);
        const valid = await client.checkLoginStatus();
        if (!valid) return err('AUTH_REQUIRED', '115 Cookie 无效或已过期');
        return ok({ valid: true });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '验证 115 状态失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.LIST_TREE,
    async (
      _event,
      input: { provider: 'openlist' | 'webdav-tree' | '115'; sourceId: number; dirPath?: string; page?: number }
    ) => {
      if (!input || !Number.isInteger(input.sourceId) || input.sourceId <= 0) {
        return err('VALIDATION_FAILED', '挂载参数不合法');
      }
      try {
        if (input.provider === 'openlist') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount) return err('NOT_FOUND', 'OpenList 挂载不存在');
          return ok(await listOpenListTree(mount, secretStore, input.dirPath, input.page ?? 1));
        }
        if (input.provider === 'webdav-tree') {
          const src = catalogRepo.getSource(input.sourceId);
          if (!src || src.kind !== 'webdav') return err('NOT_FOUND', 'WebDAV 来源不存在');
          return ok(await listWebDavTree({ id: src.id, root: src.root }, secretStore, input.dirPath ?? ''));
        }
        if (input.provider === '115') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount || mount.kind !== '115') return err('NOT_FOUND', '115 挂载不存在');
          return ok(await listPan115Tree(mount, secretStore, input.dirPath ?? '/', input.page ?? 1));
        }
        return err('UNAVAILABLE', '不支持的远程目录类型');
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '读取远程目录失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SEARCH_TREE,
    async (
      _event,
      input: { provider: 'openlist' | 'webdav-tree' | '115'; sourceId: number; keyword: string; dirPath?: string }
    ) => {
      if (!input?.keyword?.trim() || !Number.isInteger(input.sourceId) || input.sourceId <= 0) {
        return ok([]);
      }
      try {
        if (input.provider === 'openlist') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount) return err('NOT_FOUND', 'OpenList 挂载不存在');
          return ok(
            await searchOpenListTree(mount, secretStore, input.keyword.trim(), input.dirPath ?? '/')
          );
        }
        if (input.provider === '115') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount || mount.kind !== '115') return err('NOT_FOUND', '115 挂载不存在');
          return ok(await searchPan115Tree(mount, secretStore, input.keyword.trim(), input.dirPath ?? '/'));
        }
        return ok([]);
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '搜索远程目录失败');
      }
    }
  );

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
  // §12.3: 可在设置中关闭（app_config playback.autoNext，默认开）。
  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.GET_ENABLED, () => {
    return ok({ enabled: storage.getConfig('playback.autoNext') !== 'false' });
  });
  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.SET_ENABLED, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return err('VALIDATION_FAILED', '开关值不合法');
    storage.setConfig('playback.autoNext', enabled ? 'true' : 'false');
    return ok({ enabled });
  });

  // 剧集自定义片头/片尾（migration 006，scope=series 整剧生效）。
  function isSkipOverrideRef(input: unknown): boolean {
    if (typeof input !== 'object' || input === null) return false;
    const ref = input as { serverType?: unknown; serverId?: unknown; itemId?: unknown; seriesName?: unknown };
    return (
      (ref.serverType === 'jellyfin' || ref.serverType === 'emby') &&
      typeof ref.serverId === 'number' && Number.isInteger(ref.serverId) &&
      typeof ref.itemId === 'string' && ref.itemId.length > 0 && ref.itemId.length <= 128 &&
      typeof ref.seriesName === 'string' && ref.seriesName.length > 0 && ref.seriesName.length <= 256
    );
  }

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
        const snap = playbackStateManager?.getMediaSnapshot();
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
      const snap = playbackStateManager?.getMediaSnapshot();
      const key = snap && !isMpvMusicActive() ? resolveBookmarkKey(snap) : null;
      if (player.isReady() && key && key.mediaType === input.mediaType && key.mediaId === input.mediaId) {
        await player.seek(Math.max(0, input.positionSec), 'absolute').catch(() => {});
        await player.showText(`已跳转至书签 ${formatBookmarkTime(input.positionSec)}`, 1500).catch(() => {});
        return ok({ seeked: true });
      }
      return ok({ seeked: false });
    }
  );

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
    filePath: string
  ): Promise<void> => {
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
    const rawHwdec = decodeConfigValue(storage.getConfig('playback.hwdec'));
    const hwdec = typeof rawHwdec === 'string' ? rawHwdec : 'no';
    const rawAlang = decodeConfigValue(storage.getConfig('playback.preferredAudioLang'));
    const rawSlang = decodeConfigValue(storage.getConfig('playback.preferredSubLang'));
    const alang = typeof rawAlang === 'string' && rawAlang.trim() ? rawAlang.trim() : '';
    const slang = typeof rawSlang === 'string' && rawSlang.trim() ? rawSlang.trim() : '';
    const langExtraArgs = [
      ...(alang ? [`--alang=${alang}`] : []),
      ...(slang ? [`--slang=${slang}`] : []),
    ];
    if (!player.isReady()) {
      await player.start({ hwdec, extraArgs: langExtraArgs });
    } else {
      void player.setHwdec(hwdec);
      if (alang) void player.setProperty('alang', alang).catch(() => {});
      if (slang) void player.setProperty('slang', slang).catch(() => {});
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
        await injectAttachedSubtitles(player, catalogRepo, 'local', effectivePath).catch(() => {});
        if (!audioChain) {
          suppressTrackRecordUntil = Date.now() + 1200;
          await applySeriesTrackPreferences(player, trackPrefStore, activePreferenceScope).catch(() => {});
          void autoLoadDanmakuForVideo(
            { ...mediaContext, mediaType: trackMediaType, mediaId: trackMediaId, title: mediaContext?.title ?? title },
            effectivePath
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
          if (mediaType === 'webdav') {
            await injectAttachedSubtitles(player, catalogRepo, mediaType, mediaId).catch(() => {});
          } else if (mediaType === 'openlist' || mediaType === 'webdav-tree' || mediaType === '115') {
            const subs = Array.isArray(mediaContext?.sidecarSubtitles) ? mediaContext.sidecarSubtitles : [];
            for (let i = 0; i < subs.length; i += 1) {
              await player.addSubtitle(subs[i], i === 0 ? 'select' : 'auto').catch(() => {});
            }
          } else if (mediaType === 'jellyfin' || mediaType === 'emby') {
            await injectOnlineLocalSubtitles(
              player,
              storage,
              mediaType,
              mediaContext?.serverId,
              mediaId
            ).catch(() => {});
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
          if (!audioChain) {
            suppressTrackRecordUntil = Date.now() + 1200;
            await applySeriesTrackPreferences(player, trackPrefStore, activePreferenceScope).catch(() => {});
            void autoLoadDanmakuForVideo({ ...mediaContext, mediaType, mediaId }, path);
          }
        })();
      }
    }
  });

  // Sync playback progress back to Emby/Jellyfin servers
  playbackStateManager.setOnProgressSaved(async (payload) => {
    if (payload.mediaType !== 'jellyfin' && payload.mediaType !== 'emby') return;

    const servers = storage.getServers().filter((s) => s.is_active && s.type === payload.mediaType && s.user_id);
    if (servers.length === 0) return;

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
          'DirectPlay',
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
              storage.getConfig('playback.musicEngine') === 'compat-first'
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

  ipcMain.handle(
    IPC_CHANNELS.PLAYER.SET_SECONDARY_SUB,
    async (_event, id: number | 'no') => {
      if (id !== 'no') {
        const gate = licenseService.requireFeature('dual-subtitles');
        if (!gate.ok) return gate;
      }
      const res = await player.setSecondarySubtitle(id);
      if (res.supported && activePreferenceScope) {
        const tracks = (await player.getTracks().catch(() => [])) as MpvTrackInfo[];
        const picked = typeof id === 'number' && id > 0 ? tracks.find((t) => t.type === 'sub' && t.id === id) : undefined;
        trackPrefStore.upsert(activePreferenceScope, {
          secondarySubLang: picked?.lang ?? null,
          secondarySubTitle: picked?.title ?? null,
        });
      }
      return ok(res);
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYER.OPEN_DUAL_SUB_MENU, async () => {
    const gate = licenseService.requireFeature('dual-subtitles');
    if (!gate.ok) return gate;
    if (!player.isReady()) return err('UNAVAILABLE', '播放器未启动');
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
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.SET_QUALITY, async (_event, presetId: string) => {
    if (presetId !== 'original' && presetId !== 'direct') {
      const gate = licenseService.requireFeature('quality-switch');
      if (!gate.ok) return gate;
    }
    const applied = await runQualitySwitch(presetId);
    if (!applied) return err('UNAVAILABLE', '当前会话不支持动态切换清晰度');
    return ok({ presetId: applied });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYER.GET_QUALITY, () => {
    return ok({
      presetId: activeVideoSession?.qualityPreset ?? 'direct',
      active: Boolean(activeVideoSession),
    });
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
      return ok(listOnlineLocalSubtitles(storage, serverType, serverId, itemId));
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
      const removed = removeOnlineLocalSubtitle(storage, serverType, serverId, itemId, subId);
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

  ipcMain.handle(IPC_CHANNELS.LIBRARY.CLEAR_HISTORY, () => {
    storage.clearWatchHistory();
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
    storage.setConfig(key, encodeConfigValue(value));
    if (key === 'playback.hwdec' && typeof value === 'string') {
      void player.setHwdec(value);
    }
    if (key === 'playback.preferredAudioLang' && typeof value === 'string' && player.isReady()) {
      void player.setProperty('alang', value).catch(() => {});
    }
    if (key === 'playback.preferredSubLang' && typeof value === 'string' && player.isReady()) {
      void player.setProperty('slang', value).catch(() => {});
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

  ipcMain.handle(IPC_CHANNELS.THEME.GET_SYSTEM, () =>
    ok({ shouldUseDarkColors: nativeTheme.shouldUseDarkColors })
  );

  ipcMain.handle(IPC_CHANNELS.SETTINGS.GET_SERVERS, () => {
    return storage.getServers().map((server) => sanitizeServerForRenderer(server, secretStore));
  });

  // Capability flag (not a secret): whether secrets survive a restart. The
  // WebDAV form uses it to set storage expectations honestly (plan §8.3).
  ipcMain.handle(IPC_CHANNELS.SETTINGS.SECRETS_PERSISTENT, () => secretStore.isPersistent());

  ipcMain.handle(IPC_CHANNELS.SETTINGS.SAVE_SERVER, async (_event, server: ServerConfig & { password?: string }) => {
    if (!server.id && storage.getServers().length >= FREE_MAX_SERVERS) {
      const gate = licenseService.requireFeature('unlimited-servers');
      if (!gate.ok) {
        throw new Error(`LICENSE_REQUIRED: 免费版最多添加 ${FREE_MAX_SERVERS} 个媒体服务器，请激活 Pro 解锁无限服务器`);
      }
    }
    // QYP2-015: the renderer passes the password (not a token). The main
    // process authenticates and stores the token in the SecretStore; tokens
    // never round-trip through the renderer anymore. Editing without a new
    // password keeps the stored secret untouched.
    let userId = server.userId;
    let freshToken: string | undefined;
    if (server.password) {
      if (!server.username) throw new Error('保存需要用户名');
      const client = createClient({
        type: server.type,
        baseUrl: server.baseUrl,
      });
      const auth = await client.authenticate(server.username, server.password);
      userId = auth.userId;
      freshToken = auth.accessToken;
    }
    const id = storage.saveServer({
      id: server.id,
      type: server.type,
      name: server.name ?? '',
      baseUrl: server.baseUrl,
      username: server.username,
      userId,
      isActive: server.isActive,
    });
    if (freshToken) {
      // Throws on readback failure; nothing is cleared before that.
      secretStore.setSecret(MEDIA_SERVER_NAMESPACE, String(id), freshToken);
    }
    return id;
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.TEST_SERVER, async (_event, server: ServerConfig & { password?: string }) => {
    try {
      const client = createClient(server);
      await client.discover();
      // If credentials provided, verify them and return the token
      if (server.username && server.password) {
        try {
          await client.authenticate(server.username, server.password);
          // QYP2-015: credentials are verified here, but the token never
          // leaves the main process — SAVE_SERVER authenticates again and
          // stores directly into the SecretStore.
          return { ok: true };
        } catch (authErr) {
          console.error('[SERVER-TEST] 认证失败:', authErr);
          const status = (authErr as { response?: { status?: number } })?.response?.status;
          if (status === 401) {
            return { ok: false, error: '用户名或密码错误' };
          }
          if (status === 400) {
            return { ok: false, error: `认证请求被拒绝 (HTTP 400)，服务器返回: ${(authErr as { response?: { data?: string } })?.response?.data || '无详情'}` };
          }
          return { ok: false, error: `认证失败 (HTTP ${status ?? '无响应'})，请查看日志` };
        }
      }
      return { ok: true };
    } catch (err) {
      console.error('[SERVER-TEST] 连接失败:', err);
      return { ok: false, error: describeNetworkError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.DETECT_SERVER, async (_event, rawUrl: string) => {
    try {
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return err('VALIDATION_FAILED', '请输入服务器地址');
      }
      const detected = await detectServer(rawUrl);
      return ok(detected);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '自动识别失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS.DISCOVER_LAN,
    async (_event, customSubnetPrefix?: string) => {
      try {
        const list = await discoverLanServers(
          typeof customSubnetPrefix === 'string' && customSubnetPrefix.trim()
            ? { customSubnetPrefix: customSubnetPrefix.trim() }
            : {}
        );
        return ok(list);
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : '局域网扫描失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SETTINGS.PING_SOURCES, async () => {
    const t0 = performance.now();
    try {
      const rtts = await pingActiveSources(db);
      qosMetrics.recordApiLatency(performance.now() - t0);
      return ok(rtts);
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '测速失败');
    }
  });

  // 媒体服务器结构与条目内存缓存（网络故障/超时兜底，限定容量防内存泄漏）
  const serverViewsCache = new Map<number, JellyfinLibrary[]>();
  const serverItemsCache = new Map<string, unknown[]>();
  const MAX_SERVER_ITEMS_CACHE = 80;
  const setServerItemsCache = (key: string, items: unknown[]): void => {
    if (serverItemsCache.has(key)) serverItemsCache.delete(key);
    else if (serverItemsCache.size >= MAX_SERVER_ITEMS_CACHE) {
      const oldest = serverItemsCache.keys().next().value;
      if (oldest !== undefined) serverItemsCache.delete(oldest);
    }
    serverItemsCache.set(key, items);
  };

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

  // Online handlers
  const trickplayRouteIds = new Map<string, string>();
  ipcMain.handle(
    IPC_CHANNELS.ONLINE.GET_TRICKPLAY,
    async (_event, serverId: number, itemId: string, positionSec = 0, mediaSourceId?: string) => {
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', 'Trickplay 参数不合法');
      }
      try {
        const binding = bindServerById(storage, secretStore, serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const details = await client.getItemDetails(itemId);
        const info = extractBestTrickplayInfo(details, mediaSourceId);
        if (!info) return ok(null);
        const tile = buildTrickplayTileUrl({
          baseUrl: binding.baseUrl,
          apiPrefix: binding.type === 'emby' ? 'emby' : '',
          itemId,
          info,
          positionSec,
        });
        const cacheKey = `tp:${binding.id}:${itemId}:${info.width}:${tile.tileIndex}`;
        let routeId = trickplayRouteIds.get(cacheKey);
        if (!routeId) {
          if (trickplayRouteIds.size >= 256) {
            const oldest = trickplayRouteIds.keys().next().value;
            if (oldest !== undefined) trickplayRouteIds.delete(oldest);
          }
          routeId = randomUUID();
          trickplayRouteIds.set(cacheKey, routeId);
        }
        assetRoutes.put(routeId, {
          url: tile.url,
          headers: { 'X-Emby-Token': binding.apiKey },
        });
        return ok({ info, ...tile, url: buildAssetStreamUrl(routeId) });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '获取 Trickplay 预览失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.ONLINE.GET_LIBRARIES, async (_event, targetServerId?: number) => {
    const activeServers = storage
      .getServers()
      .filter((s) => s.is_active && (!targetServerId || s.id === targetServerId));
    return Promise.all(
      activeServers.map(async (serverConfig) => {
        const apiKey = resolveServerApiKey(serverConfig, secretStore);
        if (!apiKey || !serverConfig.user_id) {
          return {
            serverId: serverConfig.id,
            serverName: serverConfig.name,
            serverType: serverConfig.type,
            baseUrl: serverConfig.base_url,
            views: [],
            error: '服务器未登录，请到媒体库中编辑并填写密码以完成登录',
          };
        }
        try {
          const client = createClient({
            type: serverConfig.type as 'jellyfin' | 'emby',
            baseUrl: serverConfig.base_url,
            apiKey,
            userId: serverConfig.user_id,
          });
          const t0 = performance.now();
          const views = await client.getViews();
          qosMetrics.recordApiLatency(performance.now() - t0);
          serverViewsCache.set(serverConfig.id, views);
          return {
            serverId: serverConfig.id,
            serverName: serverConfig.name,
            serverType: serverConfig.type,
            baseUrl: serverConfig.base_url,
            views,
          };
        } catch (err) {
          console.error(`[GET-LIBRARIES] 服务器 ${serverConfig.name} 获取失败:`, err);
          const cachedViews = serverViewsCache.get(serverConfig.id);
          if (cachedViews && cachedViews.length > 0) {
            return {
              serverId: serverConfig.id,
              serverName: serverConfig.name,
              serverType: serverConfig.type,
              baseUrl: serverConfig.base_url,
              views: cachedViews,
            };
          }
          return {
            serverId: serverConfig.id,
            serverName: serverConfig.name,
            serverType: serverConfig.type,
            baseUrl: serverConfig.base_url,
            views: [],
            error: describeNetworkError(err),
          };
        }
      })
    );
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE.GET_ITEMS, async (_event, parentId: string, options?: unknown, serverId?: number) => {
    // QYP2-015: strict routing when the caller knows the server.
    const cacheKey = `${serverId || 'all'}:${parentId || 'root'}:${JSON.stringify(options || {})}`;
    if (Number.isInteger(serverId) && (serverId as number) > 0) {
      try {
        const binding = bindServerById(storage, secretStore, serverId as number);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const items = await client.getItems(parentId, options as Record<string, unknown>);
        setServerItemsCache(cacheKey, items);
        return items;
      } catch (e) {
        console.error('[GET-ITEMS] 服务器列表获取失败:', e instanceof Error ? e.message : e);
        const cached = serverItemsCache.get(cacheKey);
        if (cached) return cached;
        return [];
      }
    }
    for (const { config, client } of getActiveServerClients(storage, secretStore)) {
      try {
        const items = await client.getItems(parentId, options as Record<string, unknown>);
        setServerItemsCache(cacheKey, items);
        return items;
      } catch (err) {
        console.error(`[GET-ITEMS] 服务器 ${config.name} 获取失败:`, err);
        continue;
      }
    }
    const cached = serverItemsCache.get(cacheKey);
    if (cached) return cached;
    return [];
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE.GET_GENRES, async (_event, parentId?: string, serverId?: number) => {
    if (!Number.isInteger(serverId) || (serverId as number) <= 0) return [];
    try {
      const binding = bindServerById(storage, secretStore, serverId as number);
      const client = createClient({
        type: binding.type,
        baseUrl: binding.baseUrl,
        apiKey: binding.apiKey,
        userId: binding.userId,
      });
      return await client.getGenres(parentId);
    } catch {
      return [];
    }
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE.GET_ITEM_DETAILS, async (_event, itemId: string, serverId?: number) => {
    if (typeof itemId !== 'string' || !itemId.trim()) return null;
    // QYP2-015: when the caller knows the server, route strictly to it
    // (bindOnlineServer throws on mismatch; no cross-server fallthrough).
    if (Number.isInteger(serverId) && (serverId as number) > 0) {
      try {
        const binding = bindServerById(storage, secretStore, serverId as number);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        return await client.getItemDetails(itemId);
      } catch (e) {
        console.error('[GET-ITEM-DETAILS] 服务器详情获取失败:', e instanceof Error ? e.message : e);
        return null;
      }
    }
    for (const { config, client } of getActiveServerClients(storage, secretStore)) {
      try {
        return await client.getItemDetails(itemId);
      } catch (err) {
        console.error(`[GET-ITEM-DETAILS] 服务器 ${config.name} 获取详情失败:`, err);
        continue;
      }
    }
    console.error('[GET-ITEM-DETAILS] 所有服务器都无法获取详情');
    return null;
  });

  ipcMain.handle(
    IPC_CHANNELS.ONLINE.GET_SIMILAR,
    async (_event, itemId: string, serverId?: number, limit = 12) => {
      if (typeof itemId !== 'string' || !itemId) return [];
      if (Number.isInteger(serverId) && (serverId as number) > 0) {
        try {
          const binding = bindServerById(storage, secretStore, serverId as number);
          const client = createClient({
            type: binding.type,
            baseUrl: binding.baseUrl,
            apiKey: binding.apiKey,
            userId: binding.userId,
          });
          return await client.getSimilarItems(itemId, limit);
        } catch {
          return [];
        }
      }
      for (const { client } of getActiveServerClients(storage, secretStore)) {
        try {
          return await client.getSimilarItems(itemId, limit);
        } catch {
          continue;
        }
      }
      return [];
    }
  );

  // 服务器歌单条目（P2 只读）：必须在 serverId 上严格路由——歌单 id
  // 只在其所属服务器上有意义，跨服务器试等于拿别人的 id 乱问。
  ipcMain.handle(
    IPC_CHANNELS.ONLINE.GET_PLAYLIST_ITEMS,
    async (_event, playlistId: string, serverId: number) => {
      if (typeof playlistId !== 'string' || !playlistId) return [];
      if (!Number.isInteger(serverId) || serverId <= 0) return [];
      try {
        const binding = bindServerById(storage, secretStore, serverId);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        return await client.getPlaylistItems(playlistId);
      } catch (e) {
        console.error('[GET-PLAYLIST-ITEMS] 服务器歌单获取失败:', e instanceof Error ? e.message : e);
        return [];
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.ONLINE.MARK_PLAYED,
    async (_event, args: { serverId?: number; itemId: string; provider?: string }) => {
      try {
        if (args.provider === 'catalog') {
          const idNum = Number(args.itemId);
          if (!Number.isInteger(idNum) || idNum <= 0) return err('VALIDATION_FAILED', '无效条目 ID');
          const cur = catalogRepo.getUserState(idNum);
          catalogRepo.upsertUserState({
            itemId: idNum,
            position: cur?.position ?? 0,
            duration: cur?.duration ?? undefined,
            isFinished: true,
          });
          return ok({ played: true });
        }
        if (!Number.isInteger(args.serverId) || (args.serverId as number) <= 0) {
          return err('VALIDATION_FAILED', '无效服务器 ID');
        }
        const binding = bindServerById(storage, secretStore, args.serverId as number);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        await client.markPlayed(args.itemId);
        storage.saveProgress({
          mediaType: binding.type,
          mediaId: args.itemId,
          serverRefId: binding.id,
          position: 0,
          isFinished: true,
        });
        return ok({ played: true });
      } catch (e) {
        return err('UNAVAILABLE', e instanceof Error ? e.message : '标记已看失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.ONLINE.MARK_UNPLAYED,
    async (_event, args: { serverId?: number; itemId: string; provider?: string }) => {
      try {
        if (args.provider === 'catalog') {
          const idNum = Number(args.itemId);
          if (!Number.isInteger(idNum) || idNum <= 0) return err('VALIDATION_FAILED', '无效条目 ID');
          catalogRepo.upsertUserState({ itemId: idNum, position: 0, isFinished: false });
          return ok({ played: false });
        }
        if (!Number.isInteger(args.serverId) || (args.serverId as number) <= 0) {
          return err('VALIDATION_FAILED', '无效服务器 ID');
        }
        const binding = bindServerById(storage, secretStore, args.serverId as number);
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        await client.markUnplayed(args.itemId);
        storage.saveProgress({
          mediaType: binding.type,
          mediaId: args.itemId,
          serverRefId: binding.id,
          position: 0,
          isFinished: false,
        });
        return ok({ played: false });
      } catch (e) {
        return err('UNAVAILABLE', e instanceof Error ? e.message : '标记未看失败');
      }
    }
  );

  // 影视自定义片单（QYP4-003，与音乐歌单 playlists 表物理隔离）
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

  // Cleanup on app quit
  ipcMain.handle('app:quit', () => {
    closeDatabase();
  });

  // ---- QYP4-019: 外部播放器与局域网 DLNA 投屏 ----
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
          const knownCatalog = Boolean(
            db
              .prepare(
                `SELECT 1 FROM media_files f JOIN library_sources s ON s.id = f.source_id WHERE s.kind = 'local' AND (s.root || '/' || f.relative_path) = ? LIMIT 1`
              )
              .get(cleanUrl)
          );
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

  // ---- QYP4-020: Subsonic / OpenSubsonic (Navidrome) ----
  const subsonicStore = createSubsonicStore(db, secretStore);
  const subsonicCoverRouteIds = new Map<string, string>();
  const proxySubsonicCover = (serverId: number, client: SubsonicClient, coverId?: string): string | undefined => {
    const upstream = client.getCoverArtUrl(coverId, 320);
    if (!upstream) return undefined;
    const key = `${serverId}:${coverId ?? ''}`;
    let routeId = subsonicCoverRouteIds.get(key);
    if (!routeId) {
      if (subsonicCoverRouteIds.size >= 512) {
        const oldest = subsonicCoverRouteIds.keys().next().value;
        if (oldest !== undefined) subsonicCoverRouteIds.delete(oldest);
      }
      routeId = randomUUID();
      subsonicCoverRouteIds.set(key, routeId);
    }
    assetRoutes.put(routeId, { url: upstream, headers: {} });
    return buildAssetStreamUrl(routeId);
  };

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.LIST_SERVERS, () => {
    try {
      return ok(subsonicStore.list());
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '读取 Subsonic 服务器列表失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.SAVE_SERVER,
    (
      _event,
      input: {
        id?: number;
        name: string;
        baseUrl: string;
        username: string;
        password?: string;
        enabled?: boolean;
      }
    ) => {
      try {
        const gate = licenseService.requireFeature('subsonic-and-custom-music');
        if (!gate.ok) return gate;
        return ok(subsonicStore.save(input));
      } catch (e) {
        return err('VALIDATION_FAILED', e instanceof Error ? e.message : '保存 Subsonic 服务器失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.REMOVE_SERVER, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '服务器 ID 无效');
    try {
      subsonicStore.remove(id);
      return ok({ removed: true });
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '移除 Subsonic 服务器失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.TEST_CONNECTION,
    async (_event, input: { serverId?: number; baseUrl?: string; username?: string; password?: string }) => {
      try {
        let client: SubsonicClient;
        if (input?.serverId && Number.isInteger(input.serverId)) {
          client = subsonicStore.createClient(input.serverId);
        } else {
          if (!input?.baseUrl || !input?.username || !input?.password) {
            return err('VALIDATION_FAILED', '请填写完整的服务器地址、用户名与密码');
          }
          client = new SubsonicClient({
            baseUrl: input.baseUrl,
            username: input.username,
            password: input.password,
          });
        }
        await client.ping();
        return ok({ connected: true });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '连接 Subsonic 服务器失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ALBUMS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getAlbums();
      return ok(
        list.map((a) => ({
          ...a,
          coverUrl: proxySubsonicCover(serverId, client, a.coverArt ?? a.id),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载专辑失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ALBUM_SONGS, async (_event, serverId: number, albumId: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getAlbumSongs(albumId);
      return ok(
        list.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载专辑曲目失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ARTISTS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getArtists();
      return ok(
        list.map((ar) => ({
          ...ar,
          coverUrl: proxySubsonicCover(serverId, client, ar.coverArt ?? ar.id),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌手列表失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ARTIST_SONGS, async (_event, serverId: number, artistId: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getArtistSongs(artistId);
      return ok(
        list.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌手曲目失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_PLAYLISTS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getPlaylists();
      return ok(list);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌单失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.GET_PLAYLIST_SONGS,
    async (_event, serverId: number, playlistId: string) => {
      try {
        const client = subsonicStore.createClient(serverId);
        const list = await client.getPlaylistSongs(playlistId);
        return ok(
          list.map((s) => ({
            ...s,
            coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
          }))
        );
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌单曲目失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.SEARCH, async (_event, serverId: number, query: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const result = await client.search(query ?? '');
      return ok({
        songs: result.songs.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        })),
        albums: result.albums.map((a) => ({
          ...a,
          coverUrl: proxySubsonicCover(serverId, client, a.coverArt ?? a.id),
        })),
        artists: result.artists,
      });
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '搜索失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.SCROBBLE,
    async (_event, serverId: number, songId: string, submission = false) => {
      try {
        const client = subsonicStore.createClient(serverId);
        await client.scrobble(songId, Boolean(submission));
        return ok({ scrobbled: true });
      } catch {
        return ok({ scrobbled: false });
      }
    }
  );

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
        headers: headerLinesToRecord(stashed ? stashed.split(/[\r\n,]+/).filter(Boolean) : undefined),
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

  ipcMain.handle(IPC_CHANNELS.DOWNLOADS.SET_DIR, (_event, dirPath: string) => {
    const trimmed = typeof dirPath === 'string' ? dirPath.trim() : '';
    if (!trimmed) return err('VALIDATION_FAILED', '目录路径不能为空');
    storage.setConfig('downloads.dir', encodeConfigValue(trimmed));
    return ok(trimmed);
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
    if (!extra && (snap.mediaType === 'jellyfin' || snap.mediaType === 'emby') && snap.serverId) {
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

  // ---- QYP4-025: 豆瓣评分与短评实验插件（严格遵循 ADR-0006，默认关闭）----
  const doubanProvider = new DoubanExperimentalProvider(db, storage);
  ipcMain.handle(IPC_CHANNELS.DOUBAN.GET_STATUS, () => ok(doubanProvider.getStatus()));
  ipcMain.handle(IPC_CHANNELS.DOUBAN.SET_ENABLED, (_event, enabled: boolean) =>
    ok(doubanProvider.setEnabled(Boolean(enabled)))
  );
  ipcMain.handle(IPC_CHANNELS.DOUBAN.RESET_BREAKER, () => ok(doubanProvider.resetBreaker()));
  ipcMain.handle(IPC_CHANNELS.DOUBAN.CLEAR_CACHE, () => ok(doubanProvider.clearCache()));
  ipcMain.handle(
    IPC_CHANNELS.DOUBAN.LOOKUP,
    async (_event, input: { title?: string; year?: number }) => {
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

  // ---- QYP4-026: 受控自定义音乐音源沙箱（worker_threads + vm 白名单）----
  const CUSTOM_MUSIC_KEY = 'music.customSources';
  const loadCustomSources = (): CustomMusicSourceScript[] => {
    const raw = decodeConfigValue(storage.getConfig(CUSTOM_MUSIC_KEY));
    if (Array.isArray(raw)) return raw as CustomMusicSourceScript[];
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as CustomMusicSourceScript[]) : [];
      } catch {
        return [];
      }
    }
    return [];
  };
  const saveCustomSources = (list: CustomMusicSourceScript[]): void => {
    storage.setConfig(CUSTOM_MUSIC_KEY, encodeConfigValue(list));
  };

  ipcMain.handle(IPC_CHANNELS.CUSTOM_MUSIC.LIST, () => ok(loadCustomSources()));
  ipcMain.handle(
    IPC_CHANNELS.CUSTOM_MUSIC.SAVE,
    (_event, input: { id?: string; name?: string; code?: string }) => {
      const gate = licenseService.requireFeature('subsonic-and-custom-music');
      if (!gate.ok) return gate;
      const name = input?.name?.trim() ?? '';
      const code = input?.code ?? '';
      if (!name || !code.trim()) {
        return err('VALIDATION_FAILED', '音源名称与脚本代码不能为空');
      }
      const list = loadCustomSources();
      const id = input.id?.trim() || randomUUID();
      const idx = list.findIndex((s) => s.id === id);
      const entry: CustomMusicSourceScript = {
        id,
        name,
        enabled: idx >= 0 ? list[idx].enabled : false,
        code,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      if (idx >= 0) list[idx] = entry;
      else list.push(entry);
      saveCustomSources(list);
      return ok(entry);
    }
  );
  ipcMain.handle(IPC_CHANNELS.CUSTOM_MUSIC.TOGGLE, (_event, id: string, enabled: boolean) => {
    const list = loadCustomSources();
    const target = list.find((s) => s.id === id);
    if (!target) return err('NOT_FOUND', '脚本不存在');
    target.enabled = Boolean(enabled);
    target.updatedAt = Math.floor(Date.now() / 1000);
    saveCustomSources(list);
    return ok(target);
  });
  ipcMain.handle(IPC_CHANNELS.CUSTOM_MUSIC.REMOVE, (_event, id: string) => {
    const list = loadCustomSources().filter((s) => s.id !== id);
    saveCustomSources(list);
    return ok({ removed: true });
  });
  ipcMain.handle(IPC_CHANNELS.CUSTOM_MUSIC.SEARCH, async (_event, id: string, query: string) => {
    const script = loadCustomSources().find((s) => s.id === id);
    if (!script) return err('NOT_FOUND', '脚本不存在');
    if (!script.enabled) return err('UNAVAILABLE', '自定义音源未启用');
    const res = await executeCustomSourceAction(script.code, 'search', [String(query ?? '')]);
    return res.ok ? ok(res.result) : err('UNAVAILABLE', res.error);
  });
  ipcMain.handle(IPC_CHANNELS.CUSTOM_MUSIC.RESOLVE_URL, async (_event, id: string, songId: string) => {
    const script = loadCustomSources().find((s) => s.id === id);
    if (!script) return err('NOT_FOUND', '脚本不存在');
    if (!script.enabled) return err('UNAVAILABLE', '自定义音源未启用');
    const res = await executeCustomSourceAction(script.code, 'resolveUrl', [String(songId ?? '')]);
    if (!res.ok) return err('UNAVAILABLE', res.error);
    const rawUrl =
      typeof res.result === 'string'
        ? res.result
        : res.result && typeof res.result === 'object' && typeof (res.result as { url?: unknown }).url === 'string'
          ? (res.result as { url: string }).url
          : '';
    if (!rawUrl) return err('UNAVAILABLE', '自定义音源未返回有效播放地址');
    try {
      await assertSafePublicHttpUrl(rawUrl);
    } catch (e) {
      return err('VALIDATION_FAILED', e instanceof Error ? e.message : '自定义音源返回了非法播放地址');
    }
    return ok(res.result);
  });

  registerCatalogHandlers(db, secretStore, catalogRepo, licenseService);
}

// ---------------------------------------------------------------------------
// Catalog sources (plan §7; QYP2-008)
// ---------------------------------------------------------------------------

const LOCAL_SOURCE_CAPABILITIES: SourceCapabilities = {
  canSeek: true,
  canDelete: false, // deletion arrives with the safe-delete service (QYP2-024)
  supportsEtag: false,
  supportsRange: true,
};

const activeScanJobs = new Map<number, ScanJobController>();
/** One push callback per registered sender; keyed by webContents id. */
const scanEventSenders = new Map<number, (event: ScanProgressEvent) => void>();

function broadcastScanEvent(event: ScanProgressEvent): void {
  for (const push of scanEventSenders.values()) {
    try {
      push(event);
    } catch (err) {
      // One failing listener must not break the others.
      console.error('[SCAN-EVENTS] 监听器异常:', err instanceof Error ? err.message : err);
    }
  }
}

/**
 * Minimal per-entry indexer so the 008 UI already shows real results.
 * QYP2-009 replaces this with recursive traversal and movie/series
 * classification; until then only root-level files are indexed.
 */
function registerCatalogHandlers(
  db: ReturnType<typeof getDatabase>,
  secretStore: SecretStore,
  catalogRepo: ReturnType<typeof createCatalogRepository>,
  licenseService: LicenseService
): void {
  // Legacy tables (watch_history) live in the same database; the series
  // resume merge (RESUME.SERIES) needs them alongside the catalog repo.
  const storage = createStorage(db);
  // Subtitle attachments live under <userData>/subtitles/<itemId>/
  // (plan §13). Interrupted imports leave .tmp- files; sweep them once at
  // startup (restart recovery, QYP2-020).
  const subtitleManagedRoot = join(app.getPath('userData'), 'subtitles');
  const subtitleService = new SubtitleService({
    repo: catalogRepo,
    managedRoot: subtitleManagedRoot,
  });
  // Metadata editor (QYP2-023): images live under <userData>/images/.
  const metadataImagesDir = join(app.getPath('userData'), 'images');
  // QYP3-019：歌词缓存（扫描期从标签落盘，人工可编辑）
  const lyricsDir = join(app.getPath('userData'), 'lyrics');
  // Two-phase safe delete (QYP2-024, plan §14.2): short-lived single-use
  // tokens; renderer supplies only {sourceId, itemId}, never paths.
  const safeDelete = new SafeDeleteService({
    repo: catalogRepo,
    resolveInside: (id, relativePath) => {
      const { adapter } = getAdapterForSource(db, id, secretStore);
      if (!(adapter instanceof LocalSourceAdapter)) {
        throw new Error('非本地来源不支持本地路径解析');
      }
      return adapter.resolveInside(relativePath);
    },
    trashFn: async (absolutePath) => {
      const { shell } = await import('electron');
      // shell.trashItem throws when the trash move fails; the service
      // treats that as TRASH_FAILED and never falls back to a real delete.
      await shell.trashItem(absolutePath);
    },
    webdavDelete: async ({ sourceId, relativePath, ifMatch }) => {
      const { adapter } = getAdapterForSource(db, sourceId, secretStore);
      if (!(adapter instanceof WebDavSourceAdapter)) {
        throw new Error('非 WebDAV 来源不支持远程删除');
      }
      return adapter.deleteTree(relativePath, new AbortController().signal, ifMatch);
    },
    managedCacheRoots: [subtitleManagedRoot, metadataImagesDir],
    // Managed DB rows die with the item: subtitle associations and image
    // slots (the service already removed the files themselves).
    removeManagedCache: (deletedItemId) => {
      for (const row of catalogRepo.listSubtitlesByItem(deletedItemId)) {
        catalogRepo.deleteSubtitle(deletedItemId, row.id);
      }
      for (const field of ['poster', 'fanart']) {
        catalogRepo.deleteMetadataSource(deletedItemId, field, 'manual');
      }
    },
  });
  try {
    cleanupTempFiles(subtitleManagedRoot, new Set(catalogRepo.listAllSubtitlePaths()));
  } catch {
    // best effort; the next startup retries
  }
  const repo = catalogRepo;

  ipcMain.handle(IPC_CHANNELS.CATALOG.PICK_DIR, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择媒体库目录',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_LIST, () => {
    const entries: SourceListEntry[] = repo.listSources().map((source) => {
      const lastRun = repo.getLatestScanRun(source.id);
      const health = readPersistedHealth(source);
      return {
        id: source.id,
        kind: source.kind,
        name: source.name,
        root: source.root,
        readOnly: source.read_only === 1,
        // WebDAV never offers delete in phase 2; ETag/Range per plan §8.1.
        capabilities:
          source.kind === 'webdav'
            ? { canSeek: true, canDelete: false, supportsEtag: true, supportsRange: true }
            : { ...LOCAL_SOURCE_CAPABILITIES },
        hasCredential: source.secret_ref ? secretStore.hasSecretByRef(source.secret_ref) : false,
        purpose: source.purpose,
        enabled: source.enabled !== 0,
        ...(health
          ? {
              health: health.health,
              ...(health.checkedAt !== undefined ? { healthCheckedAt: health.checkedAt * 1000 } : {}),
            }
          : {}),
        ...(lastRun
          ? {
              lastRun: {
                status: lastRun.status,
                ...(lastRun.processed_count !== null ? { processed: lastRun.processed_count } : {}),
                ...(lastRun.total_count !== null ? { total: lastRun.total_count } : {}),
                ...(lastRun.error ? { message: lastRun.error } : {}),
                at: (lastRun.finished_at ?? lastRun.started_at ?? 0) * 1000,
              },
            }
          : {}),
      };
    });
    return entries;
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_TEST, async (_event, input: unknown): Promise<ActionResult<SourceCapabilities>> => {
    try {
      if (isCreateWebDavSourceInput(input)) {
        // Credentials travel once from the form; nothing here is logged.
        return ok(await testWebDavConnection(input));
      }
      if (isCreateLocalSourceInput(input)) {
        const root = LocalSourceAdapter.canonicalizeRoot(input.root);
        const adapter = LocalSourceAdapter.fromSource(0, root);
        return ok(await adapter.testConnection(new AbortController().signal));
      }
      return err('VALIDATION_FAILED', '来源输入不合法');
    } catch (e) {
      return err('UNAVAILABLE', e instanceof Error ? e.message : '连接不可用', { retryable: true });
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_SAVE, (_event, input: unknown): ActionResult<{ sourceId: number; root: string; name: string }> => {
    try {
      if (isCreateWebDavSourceInput(input)) {
        const gate = licenseService.requireFeature('remote-mounts');
        if (!gate.ok) return gate;
        return ok(createWebDavSource(db, secretStore, input));
      }
      if (isCreateLocalSourceInput(input)) {
        return ok(createLocalSourceFromSelection(db, input.root, { name: input.name, purpose: input.purpose }));
      }
      return err('VALIDATION_FAILED', '来源输入不合法');
    } catch (e) {
      return err('VALIDATION_FAILED', e instanceof Error ? e.message : '来源创建失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_REMOVE, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    activeScanJobs.get(sourceId)?.cancel();
    activeScanJobs.delete(sourceId);
    try {
      removeSource(db, sourceId, secretStore);
      return ok(true);
    } catch (e) {
      return err('NOT_FOUND', e instanceof Error ? e.message : '来源不存在');
    }
  });

  // 来源转域（QYP3-055）：把已有来源改成音乐/影视来源。只改用途标签——
  // 已索引的内容不动，音乐域的查询按 purpose 过滤后立即生效（不用重扫）。
  // 扫描进行中不允许转（半新半旧的索引说不清归属）。
  ipcMain.handle(
    IPC_CHANNELS.CATALOG.SOURCE_SET_PURPOSE,
    (_event, args: { sourceId: number; purpose: unknown }): ActionResult<{ purpose: string }> => {
      const sourceId = Number(args?.sourceId);
      if (!Number.isInteger(sourceId) || sourceId <= 0) {
        return err('VALIDATION_FAILED', '来源 ID 不合法');
      }
      if (!isSourcePurpose(args?.purpose)) {
        return err('VALIDATION_FAILED', '来源用途不合法');
      }
      const purpose = args.purpose;
      if (activeScanJobs.has(sourceId)) {
        return err('UNAVAILABLE', '正在扫描中，请等扫描结束再改');
      }
      const source = repo.getSource(sourceId);
      if (!source) return err('NOT_FOUND', '来源不存在');
      if (source.purpose === purpose) return ok({ purpose });
      repo.setSourcePurpose(sourceId, purpose);
      return ok({ purpose });
    }
  );

  // 来源启用/禁用状态切换
  ipcMain.handle(
    IPC_CHANNELS.CATALOG.SOURCE_SET_ENABLED,
    (_event, args: { sourceId: number; enabled: unknown }): ActionResult<{ enabled: boolean }> => {
      const sourceId = Number(args?.sourceId);
      if (!Number.isInteger(sourceId) || sourceId <= 0) {
        return err('VALIDATION_FAILED', '来源 ID 不合法');
      }
      if (typeof args?.enabled !== 'boolean') {
        return err('VALIDATION_FAILED', '启用状态不合法');
      }
      const source = repo.getSource(sourceId);
      if (!source) return err('NOT_FOUND', '来源不存在');
      const enabled = args.enabled;
      if (!enabled && activeScanJobs.has(sourceId)) {
        activeScanJobs.get(sourceId)?.cancel();
        activeScanJobs.delete(sourceId);
      }
      repo.setSourceEnabled(sourceId, enabled);
      return ok({ enabled });
    }
  );

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_HEALTH, async (_event, sourceId: number): Promise<ActionResult<string>> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    try {
      const { adapter } = getAdapterForSource(db, sourceId, secretStore);
      const capabilities = await adapter.testConnection(new AbortController().signal);
      const state: SourceHealthState = capabilities.canSeek ? 'ok' : 'degraded';
      persistSourceHealth(repo, sourceId, state);
      return ok(state);
    } catch (e) {
      // WebDAV 401/403 is auth failure, not offline (plan §6.1 health map).
      const status = (e as { status?: number }).status;
      const state: SourceHealthState = status === 401 || status === 403 ? 'auth-required' : 'offline';
      persistSourceHealth(repo, sourceId, state);
      if (status === 401 || status === 403) {
        return err('AUTH_REQUIRED', '认证失败：请检查用户名与密码');
      }
      return err('UNAVAILABLE', e instanceof Error ? e.message : '来源不可达', { retryable: true });
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SCAN_START, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    if (activeScanJobs.has(sourceId)) {
      return err('CONFLICT', '该来源已有扫描任务在运行');
    }
    const source = repo.getSource(sourceId);
    if (!source) return err('NOT_FOUND', '来源不存在');
    if (source.enabled === 0) {
      return err('UNAVAILABLE', '来源已禁用，无法扫描');
    }
    let adapter;
    try {
      ({ adapter } = getAdapterForSource(db, sourceId, secretStore));
    } catch (e) {
      return err('NOT_FOUND', e instanceof Error ? e.message : '来源不存在');
    }
    // Recursive walk over the adapter; deterministic order also drives the
    // movie-group flush and the resume cursor semantics (QYP2-009).
    // Depth 0/1 stays inside the webdav adapter; Depth infinity is forbidden.
    const scanningAdapter: SourceAdapter = {
      ...adapter,
      list: (path: string, signal: AbortSignal) => walkSourceTree(adapter, path, signal),
    };
    // 用途过滤（QYP3-039/041）：来源按域扫描，音乐源只索引音频，视频源只索引视频
    const purpose = repo.getSource(sourceId)?.purpose ?? 'video';
    const enableNfo = decodeConfigValue(storage.getConfig('scraper.enableNfo')) !== false;
    const preferNfoPoster = decodeConfigValue(storage.getConfig('scraper.preferNfoPoster')) !== false;
    const driver =
      adapter.kind === 'webdav'
        ? createWebDavScanDriver({
            repo,
            sourceId,
            adapter,
            purpose,
            enableNfo,
            preferNfoPoster,
            // QYP3-060：WebDAV 音频与本地同待遇——头部标签解析（bounded GET，
            // Range 0-524287）、封面/歌词落盘、时长解析版本闸门
            coversDir: join(app.getPath('userData'), 'covers'),
            lyricsDir,
            durationScanVersion: Number(storage.getConfig('music.durationScanVersion')) || 0,
            onDurationScanVersion: (version) => {
              try {
                storage.setConfig('music.durationScanVersion', String(version));
              } catch {
                // 写不进去只影响下一轮是否重复解析，不影响扫描结果
              }
            },
          })
        : createLocalScanDriver({
            repo,
            sourceId,
            purpose,
            enableNfo,
            preferNfoPoster,
            coversDir: join(app.getPath('userData'), 'covers'), // QYP3-005
            lyricsDir, // QYP3-019
            // NFO contents are read through the adapter's containment check,
            // so a stored relative path can never escape the source root.
            readNfo: async (relativePath) =>
              readFile((adapter as LocalSourceAdapter).resolveInside(relativePath)),
            readImage: async (relativePath) => {
              const targetPath = (adapter as LocalSourceAdapter).resolveInside(relativePath);
              const fh = (await openFile(targetPath, 'r')) as import('node:fs/promises').FileHandle;
              try {
                const st = await fh.stat();
                if (st.size <= 0 || st.size > 8 * 1024 * 1024) return null;
                const buf = Buffer.alloc(st.size);
                await fh.read(buf, 0, st.size, 0);
                return buf;
              } finally {
                await fh.close();
              }
            },
            // QYP3-004：本地音频读标签。只读头部 512 KiB（ID3v2/APIC/FLAC
            // 元数据块都在头部）。时长（QYP3-052）在扫描期尽力解析（mp3 的
            // Xing/TLEN、APE 的 MAC 头），解析不出来的由播放期回填
            readAudio: async (entry) => {
              const fh = (await openFile(
                (adapter as LocalSourceAdapter).resolveInside(entry.relativePath),
                'r'
              )) as import('node:fs/promises').FileHandle;
              try {
                const len = Math.min(512 * 1024, (await fh.stat()).size);
                const buf = Buffer.alloc(len);
                await fh.read(buf, 0, len, 0);
                return buf;
              } finally {
                await fh.close();
              }
            },
            // QYP3-006：CUE 文本（小文件，整读）
            readText: async (entry) =>
              (await readFile((adapter as LocalSourceAdapter).resolveInside(entry.relativePath))) as Buffer,
            // QYP3-052：时长解析能力版本——低于当前版本时，本轮会给"指纹没变
            // 但缺时长"的曲目强制补解析一次（收尾写回，只补这一轮）
            durationScanVersion: Number(storage.getConfig('music.durationScanVersion')) || 0,
            onDurationScanVersion: (version) => {
              try {
                storage.setConfig('music.durationScanVersion', String(version));
              } catch {
                // 写不进去只影响下一轮是否重复解析，不影响扫描结果
              }
            },
          });
    const controller = new ScanJobController({
      repo,
      adapter: scanningAdapter,
      driver,
      sourceId,
      root: repo.getSource(sourceId)?.root ?? '',
      onEvent: broadcastScanEvent,
    });
    activeScanJobs.set(sourceId, controller);
    void controller
      .start()
      .then((runId) => {
        // Availability downgrade to 'missing' happens only after a
        // successful FULL scan (plan §6.1); ipc has no resume path yet.
        const run = repo.getScanRun(runId);
        if (run?.status === 'completed') {
          // 仅音乐来源的批次里没有视频路径（QYP3-039），可用性降级会把
          // 存量视频条目全部误标 missing——必须跳过
          if (purpose !== 'music') {
            markAvailabilityAfterScan(repo, sourceId, driver.seen, { fullScan: true });
          }
          // Idempotent: legacy local_media progress migrates onto catalog
          // items once the files exist (plan §6.4 / QYP2-011 acceptance).
          try {
            const legacy = migrateLegacyProgressForSource(db, sourceId);
            if (legacy.migrated > 0) {
              console.log(`[SCAN] 来源 ${sourceId} 旧进度迁移完成: ${legacy.migrated} 条`);
            }
          } catch (e) {
            console.error('[SCAN] 旧进度迁移失败（不影响扫描结果）:', e instanceof Error ? e.message : e);
          }
        }
      })
      .catch((e) => {
        console.error(`[SCAN] 来源 ${sourceId} 扫描异常:`, e instanceof Error ? e.message : e);
      })
      .finally(() => {
        activeScanJobs.delete(sourceId);
      });
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SCAN_CANCEL, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    const job = activeScanJobs.get(sourceId);
    if (!job) {
      return err('NOT_FOUND', '该来源没有正在运行的扫描');
    }
    job.cancel();
    return ok(true);
  });

  // ---- Browse / search / detail / playback (QYP2-011) -------------------

  const queryService = createCatalogQueryService(db);

  ipcMain.handle(IPC_CHANNELS.CATALOG.LIST, (_event, input: CatalogBrowseQuery): ActionResult<unknown> => {
    if (!isCatalogBrowseQuery(input)) {
      return err('VALIDATION_FAILED', '浏览查询不合法');
    }
    const source = repo.getSource(input.sourceId);
    if (source && source.enabled === 0) {
      return err('UNAVAILABLE', '媒体来源已禁用');
    }
    try {
      return ok(queryService.listPage(input));
    } catch (e) {
      console.error('[CATALOG] 浏览失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '浏览目录失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SEARCH, (_event, input: CatalogSearchQuery): ActionResult<unknown> => {
    if (!isCatalogSearchQuery(input)) {
      return err('VALIDATION_FAILED', '搜索查询不合法');
    }
    try {
      return ok(queryService.search(input));
    } catch (e) {
      console.error('[CATALOG] 搜索失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '搜索失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.GET, (_event, sourceId: number, itemId: number): ActionResult<unknown> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0 || !Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '来源或条目 ID 不合法');
    }
    try {
      const detail = queryService.getDetail(sourceId, itemId);
      return detail ? ok(detail) : err('NOT_FOUND', '条目不存在');
    } catch (e) {
      console.error('[CATALOG] 详情失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '加载详情失败');
    }
  });

  // ---- Subtitles (QYP2-020, plan §13) ----
  ipcMain.handle(IPC_CHANNELS.SUBTITLES.PICK_FILE, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      title: '选择字幕文件',
      properties: ['openFile'],
      filters: [{ name: '字幕', extensions: ['srt', 'ass', 'ssa', 'sub', 'vtt'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.IMPORT, (_event, input: ImportSubtitleInput) => {
    return subtitleService.import({
      itemId: input?.itemId,
      sourcePath: input?.sourcePath,
      language: input?.language,
      title: input?.title,
      isDefault: input?.isDefault,
    });
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.LIST, (_event, itemId: number) => {
    return subtitleService.list(itemId);
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.REMOVE, (_event, itemId: number, rowId: number) => {
    return subtitleService.remove(itemId, rowId);
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.SET_DEFAULT, (_event, itemId: number, rowId: number) => {
    return subtitleService.setDefault(itemId, rowId);
  });

  // ---- Metadata editor (QYP2-023, plan §14.1) ----
  ipcMain.handle(IPC_CHANNELS.METADATA.GET, (_event, itemId: number) => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '条目 ID 无效');
    }
    if (!catalogRepo.getItem(itemId)) return err('NOT_FOUND', '条目不存在');
    return ok({ itemId, fields: describeItemFields(catalogRepo, itemId) });
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.SAVE, (_event, itemId: number, patches: ManualPatch[]) => {
    const gate = licenseService.requireFeature('metadata-editor');
    if (!gate.ok) return gate;
    // toEditorActionResult maps EditorResult (ok/conflict/validation) onto
    // the envelope without double wrapping - conflicts stay observable.
    return toEditorActionResult(itemId, patches, catalogRepo);
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.RESTORE, (_event, itemId: number, fields?: string[]) => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '条目 ID 无效');
    }
    const result = restoreManualFields(catalogRepo, itemId, fields);
    return ok({ cleared: result.cleared });
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.PICK_IMAGE, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      title: '选择图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(
    IPC_CHANNELS.METADATA.IMPORT_IMAGES,
    (_event, itemId: number, inputs: Array<{ kind: 'poster' | 'fanart'; sourcePath: string }>) => {
      const result = importItemImages(catalogRepo, itemId, metadataImagesDir, inputs);
      if (!result.ok) {
        return err(
          result.code === 'ITEM_NOT_FOUND' ? 'NOT_FOUND' : result.code === 'IO_ERROR' ? 'INTERNAL' : 'VALIDATION_FAILED',
          result.message
        );
      }
      return ok({ imported: result.imported });
    }
  );

  // ---- Series resume resolution (QYP2-034, plan §12.2) ----
  // The renderer never copies the algorithm: it collects the series'
  // episode snapshots (server UserData preferred, §12.1) and the pure
  // resolver decides target/position/reason main-side.
  ipcMain.handle(IPC_CHANNELS.RESUME.SERIES, (_event, episodes: unknown, mediaType?: unknown) => {
    if (!Array.isArray(episodes)) return err('VALIDATION_FAILED', '单集列表不合法');
    const inputs = [];
    for (const entry of episodes) {
      if (typeof entry !== 'object' || entry === null) return err('VALIDATION_FAILED', '单集条目不合法');
      const item = entry as Record<string, unknown>;
      if (typeof item.itemId !== 'string' && typeof item.itemId !== 'number') {
        return err('VALIDATION_FAILED', '单集 id 不合法');
      }
      inputs.push(item as unknown as ResumeEpisodeInput);
    }
    // 本地历史合并（防御：服务器同步可能失败/滞后——实测教训）。
    // 本地 watched_at 较新时覆盖服务器快照；决策仍全在 resolveSeriesResume。
    if (typeof mediaType === 'string' && (mediaType === 'jellyfin' || mediaType === 'emby')) {
      const ids = inputs.map((e) => String((e as { itemId: unknown }).itemId));
      const locals = storage.getWatchHistoryByMediaIds(mediaType, ids);
      for (const input of inputs) {
        const local = locals.get(String((input as { itemId: unknown }).itemId));
        if (!local) continue;
        const localMs = local.watched_at * 1000;
        const serverMs = (input as { progress?: { updatedAt?: number } }).progress?.updatedAt ?? -1;
        if (localMs > serverMs) {
          (input as { progress: unknown }).progress = {
            position: local.position,
            duration: local.duration ?? 0,
            isFinished: false, // 看完与否由 resolver 比例推导兜底
            updatedAt: localMs,
          };
        }
      }
    }
    return ok(resolveSeriesResume(inputs));
  });

  // ---- Next/previous-episode pick (QYP2-035 / QYP3-068q; pure main-side;
  // renderer owns the episode list it already loaded for the series page) ----
  // 方向由渲染层给（自动连播恒为 next；手动上一集传 prev），排序算法只在
  // 主进程这侧一份。
  ipcMain.handle(IPC_CHANNELS.RESUME.NEXT, (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) return err('VALIDATION_FAILED', '参数不合法');
    const { episodes, seasonNumber, episodeNumber, direction } = input as {
      episodes?: unknown;
      seasonNumber?: unknown;
      episodeNumber?: unknown;
      direction?: unknown;
    };
    if (!Array.isArray(episodes)) return err('VALIDATION_FAILED', '单集列表不合法');
    const clean: AutoNextEpisodeLike[] = [];
    for (const entry of episodes) {
      if (typeof entry !== 'object' || entry === null) continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.itemId !== 'string' && typeof item.itemId !== 'number') continue;
      const seasonOk = [null, undefined].includes(item.seasonNumber as never) || typeof item.seasonNumber === 'number';
      const episodeOk = [null, undefined].includes(item.episodeNumber as never) || typeof item.episodeNumber === 'number';
      if (seasonOk && episodeOk) {
        clean.push(item as unknown as AutoNextEpisodeLike);
      }
    }
    const season = typeof seasonNumber === 'number' ? seasonNumber : null;
    const episode = typeof episodeNumber === 'number' ? episodeNumber : null;
    const picked =
      direction === 'prev'
        ? pickPreviousEpisode(clean, season, episode)
        : pickNextEpisode(clean, season, episode);
    return ok(picked);
  });

  // ---- Safe delete (QYP2-024, plan §14.2) ----
  ipcMain.handle(IPC_CHANNELS.MEDIA.DELETE_PREVIEW, (_event, ref: { sourceId?: unknown; itemId?: unknown }) => {
    const sourceId = Number(ref?.sourceId);
    const itemId = Number(ref?.itemId);
    return mapDeletePreviewResult(safeDelete.preview(sourceId, itemId));
  });

  ipcMain.handle(
    IPC_CHANNELS.MEDIA.DELETE_EXECUTE,
    async (_event, args: { token?: unknown; confirmTitle?: unknown }) => {
      const gate = licenseService.requireFeature('safe-delete');
      if (!gate.ok) return gate;
      if (typeof args?.token !== 'string') {
        return err('VALIDATION_FAILED', '缺少确认令牌');
      }
      const result = await safeDelete.execute(args.token, {
        ...(typeof args.confirmTitle === 'string' ? { confirmTitle: args.confirmTitle } : {}),
      });
      return mapDeleteExecuteResult(result);
    }
  );

  // Media Favorites
  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.LIST,
    (): ActionResult<FavoriteItem[]> => {
      try {
        const list = storage.listMediaFavorites();
        return ok(list);
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.TOGGLE,
    (_event, item: FavoriteInput): ActionResult<{ isFavorite: boolean }> => {
      if (!item || !item.targetId || !item.title) {
        return err('VALIDATION_FAILED', '缺少收藏必要信息');
      }
      try {
        const result = storage.toggleMediaFavorite(item);
        return ok(result);
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.CHECK,
    (_event, targetId: string): ActionResult<{ isFavorite: boolean }> => {
      if (!targetId) {
        return ok({ isFavorite: false });
      }
      try {
        const isFav = storage.isMediaFavorite(targetId);
        return ok({ isFavorite: isFav });
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  // Push channel: renderers subscribe through preload (single dispatcher per
  // sender) and receive ScanProgressEvent payloads (<= 4Hz by controller).
  // Registration is deduped per sender: repeat subscribes stay single-shot.
  ipcMain.on(IPC_CHANNELS.CATALOG.SCAN_EVENTS, (event) => {
    if (scanEventSenders.has(event.sender.id)) return;
    const push = (e: ScanProgressEvent): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.CATALOG.SCAN_EVENTS, e);
      }
    };
    scanEventSenders.set(event.sender.id, push);
    event.sender.once('destroyed', () => {
      scanEventSenders.delete(event.sender.id);
    });
  });
}

/** 歌单导出编排（QYP3-016/017）：保存对话框 → 组装 → 写盘。 */
async function exportPlaylistFile(
  playlistId: number,
  format: 'm3u8',
  catalogRepo: ReturnType<typeof createCatalogRepository>
): Promise<{ ok: true; data: { canceled?: boolean; saved?: string; count?: number } }> {
  const { dialog } = await import('electron');
  const { writeFile } = await import('fs/promises');
  const result = await dialog.showSaveDialog({
    defaultPath: `playlist.${format}`,
    filters: [{ name: '播放列表', extensions: [format] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: true, data: { canceled: true } };
  }
  const tracks = await gatherExportTracks(playlistId, catalogRepo);
  const baseDir = result.filePath.split(/[\\/]/).slice(0, -1).join('/');
  const content = exportM3u8(tracks, baseDir);
  await writeFile(result.filePath, content, 'utf8');
  return { ok: true, data: { saved: result.filePath, count: tracks.length } };
}

async function exportPlaylistXspf(
  playlistId: number,
  catalogRepo: ReturnType<typeof createCatalogRepository>,
  playlistName: string
): Promise<{ canceled?: boolean; saved?: string; count?: number }> {
  const { dialog } = await import('electron');
  const { writeFile } = await import('fs/promises');
  const playlist = playlistName;
  const result = await dialog.showSaveDialog({
    defaultPath: `${playlist}.xspf`,
    filters: [{ name: 'XSPF 播放列表', extensions: ['xspf'] }],
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }
  const tracks = await gatherExportTracks(playlistId, catalogRepo);
  await writeFile(result.filePath, exportXspf(tracks, playlist), 'utf8');
  return { saved: result.filePath, count: tracks.length };
}

/** 组装导出行：歌单条目 → 联表 → location（本地绝对/WebDAV URL）。 */
async function gatherExportTracks(
  playlistId: number,
  catalogRepo: ReturnType<typeof createCatalogRepository>
): Promise<PlaylistTrackInfo[]> {
  const items = catalogRepo.listPlaylistItems(playlistId);
  const sourceCache = new Map<number, ReturnType<typeof catalogRepo.getSource>>();
  const rows: PlaylistTrackInfo[] = [];
  for (const item of items) {
    if (!item.track) continue; // 失效引用（音轨已删除）：导出时跳过
    let source = sourceCache.get(item.track.source_id);
    if (source === undefined && !sourceCache.has(item.track.source_id)) {
      source = catalogRepo.getSource(item.track.source_id);
      sourceCache.set(item.track.source_id, source);
    }
    if (!source) continue;
    rows.push(
      toExportInfo({
        trackId: item.track.id,
        sourceId: item.track.source_id,
        sourceKind: source.kind,
        sourceRoot: source.root,
        title: item.track.title,
        artist: item.track.artist,
        duration: item.track.duration,
        path: item.track.path,
      })
    );
  }
  return rows;
}
