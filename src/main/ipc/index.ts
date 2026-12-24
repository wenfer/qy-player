import { app } from 'electron';
import { join } from 'path';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { LicenseService } from '../modules/license';
import { PlayerCore } from '../modules/player-core';
import { getDatabase, createStorage } from '../modules/storage/db';
import { decodeConfigValue } from '../modules/storage/config-value';
import { PlaybackStateManager } from '../modules/playback-state';
import { isServerLibraryProvider } from '../../shared/source-capabilities';
import { registerCatalogHandlers } from './register-catalog';
import { registerDanmakuHandlers } from './register-danmaku';
import { registerExtrasHandlers } from './register-extras';
import { registerLxMusicHandlers } from './register-lx-music';
import { registerMpvMenuHandlers } from './register-mpv-menus';
import { registerMusicLibraryHandlers } from './register-music-library';
import { registerOnlineHandlers } from './register-online';
import { registerPlayerControlHandlers } from './register-player-control';
import { registerPlayerPlaybackHandlers } from './register-player-playback';
import { registerRemoteMountsHandlers } from './register-remote-mounts';
import { registerSubsonicHandlers } from './register-subsonic';
import { registerSubtitlesAndSettingsHandlers } from './register-subtitles-and-settings';
import { registerSystemHandlers } from './register-system';
import { registerUnifiedHandlers } from './register-unified';
import {
  createSecretStore,
  createStreamHeaderCache,
  migrateServerTokensToSecretStore,
  type SecretStore,
  type StreamHeaderCache,
} from '../modules/security/secret-store';
import { createStreamRouteCache, type StreamRouteCache } from '../modules/security/stream-route-cache';
import { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import { LocalSourceAdapter } from '../modules/library-sources/local-source';
import { createCatalogRepository } from '../modules/catalog/repository';
import { findCatalogItemId, parseWebDavMediaId } from '../modules/player-core/playback-resolver';
import { CacheManager, MUSIC_SPECTRUM_QUOTA_BYTES } from '../modules/cache/cache-manager';
import { MusicSpectrumService } from '../modules/music-spectrum';
import { registerAudioSourceProvider } from '../modules/playback-engine/audio-url';
import { isMpvMusicActive } from '../modules/playback-engine/music-active';
import { registerCoversPartition, registerLyricsPartition } from '../modules/library-scanner/cover-service';
import { AutoNextController, wireAutoNext } from '../modules/playback-state/auto-next';
import { EpisodeNavigator } from '../modules/playback-state/episode-navigator';
import { SkipController } from '../modules/playback-state/skip-segments';
import { createBookmarkStore } from '../modules/playback-state/bookmarks';
import { createTrackPreferenceStore } from '../modules/playback-state/track-preferences';
import { SleepTimer } from '../modules/ui-shell/sleep-timer';
import { registerShutdownHook } from '../modules/platform/lifecycle';

export let playbackStateManager: PlaybackStateManager | null = null;

/**
 * 离线频谱服务（QYP3-050）：mpv 音源的频谱由主进程后台用 ffmpeg 预算。
 * 退出时经 LifecycleRegistry 同步杀掉正在跑的解码。
 */
export let musicSpectrum: MusicSpectrumService | null = null;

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

export interface IpcHandlerDeps {
  /**
   * qy-stream 路由表（QYP3-037）：与主进程入口注册的协议处理器共用同一实例。
   * 未注入时自建一份（测试/独立启动场景）。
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

/** 主进程 IPC 组合根：实例化 L0 单例并向各域注册器分发依赖。 */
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

  const secretStore = deps.secretStore ?? createSecretStore(db);
  try {
    migrateServerTokensToSecretStore(db, storage.getServers(), secretStore);
  } catch (err) {
    console.error('[SECRET-MIGRATION] 服务器令牌迁移失败，将在下次启动重试:', err instanceof Error ? err.message : err);
  }

  const streamHeaders: StreamHeaderCache = createStreamHeaderCache();
  const streamRoutes: StreamRouteCache = deps.streamRoutes ?? createStreamRouteCache();
  const assetRoutes: StreamRouteCache =
    deps.assetRoutes ?? createStreamRouteCache({ maxEntries: 512, ttlMs: 2 * 60 * 60 * 1000 });
  const lyricsDir = join(app.getPath('userData'), 'lyrics');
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
    () => isMpvMusicActive()
  );
  playbackStateManager.init();

  registerLxMusicHandlers({ db, streamRoutes, getMainWindow });

  const sleepTimer = new SleepTimer({
    now: () => Date.now(),
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (handle) => clearTimeout(handle),
    onExpire: () => {
      autoNext.cancel('user');
      if (player.isReady()) {
        void player.pause().catch(() => {
          // 播放器未就绪时忽略
        });
      }
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.SLEEP.ON_EXPIRED);
      }
    },
  });

  const readCountdownMs = (): number => {
    const raw = decodeConfigValue(storage.getConfig('playback.autoNextCountdownSec'));
    const sec =
      typeof raw === 'number' && Number.isFinite(raw) ? Math.min(15, Math.max(3, Math.round(raw))) : 5;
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
      void player.seek(seekTo).catch(() => {
        // seek 容错
      });
      void player.showText(type === 'intro' ? '已跳过片头' : '已跳过片尾');
    },
  });
  player.on('time-pos', (pos: number) => {
    skipController.onTime(pos, player.getState().duration || undefined);
  });

  registerAudioSourceProvider((sourceId) => {
    const source = catalogRepo.getSource(sourceId);
    if (!source || source.kind !== 'local') return undefined;
    return LocalSourceAdapter.fromSource(sourceId, source.root);
  });

  const cacheManager = new CacheManager();
  const userDataDir = app.getPath('userData');
  const spectrumDir = join(userDataDir, 'music-spectrum');
  for (const partition of [
    { id: 'probe', description: '技术信息探测缓存（内存 LRU+TTL）', rootDir: null, quota: { maxEntries: 256 }, sweepable: false },
    { id: 'subtitles', description: '人工导入字幕（受保护，永不清扫）', rootDir: join(userDataDir, 'subtitles'), quota: {}, sweepable: false },
    { id: 'image-cache', description: '在线媒体库海报与封面磁盘缓存（mtime-LRU）', rootDir: join(userDataDir, 'image-cache'), quota: { maxBytes: 256 * 1024 * 1024 }, sweepable: true },
    { id: 'online-subtitles', description: '在线视频挂载本地字幕（受保护，永不清扫）', rootDir: join(userDataDir, 'online-subtitles'), quota: {}, sweepable: false },
    { id: 'music-spectrum', description: '离线频谱（mpv 音源，ffmpeg 预算；可清扫后重算）', rootDir: spectrumDir, quota: { maxBytes: MUSIC_SPECTRUM_QUOTA_BYTES }, sweepable: true },
  ]) {
    cacheManager.register(partition, []);
  }
  registerCoversPartition(cacheManager, join(userDataDir, 'covers'));
  registerLyricsPartition(cacheManager, lyricsDir);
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
  registerShutdownHook('music-spectrum', () => {
    musicSpectrum?.cancelAll();
  });

  const qosMetrics = new QosMetricsCollector();
  player.on('buffering', (isBuffering: boolean) => qosMetrics.recordPauseForCache(isBuffering));
  player.on('file-loaded', () => qosMetrics.markFileLoaded());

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

  registerUnifiedHandlers({ db, storage, secretStore, remoteMountStore });

  const bookmarkStore = createBookmarkStore(db);
  const trackPrefStore = createTrackPreferenceStore(db);
  const episodeNavigator = new EpisodeNavigator();
  const resolveBookmarkKey = (snap: { mediaType: string; mediaId: string; serverId?: number | null }) => {
    if (isServerLibraryProvider(snap.mediaType)) {
      return { mediaType: snap.mediaType, mediaId: snap.mediaId, serverId: snap.serverId ?? 0 };
    }
    const catId = findCatalogItemId(catalogRepo, snap.mediaType, snap.mediaId);
    if (catId !== null) {
      return { mediaType: 'catalog', mediaId: String(catId), serverId: 0 };
    }
    return { mediaType: snap.mediaType, mediaId: snap.mediaId, serverId: 0 };
  };

  const danmaku = registerDanmakuHandlers({
    db,
    storage,
    player,
    playbackStateManager,
    licenseService,
  });

  const playback = registerPlayerPlaybackHandlers({
    storage,
    secretStore,
    catalogRepo,
    licenseService,
    player,
    playbackStateManager,
    streamHeaders,
    streamRoutes,
    autoNext,
    episodeNavigator,
    skipController,
    trackPrefStore,
    qosMetrics,
    danmaku,
    getMusicSpectrum: () => musicSpectrum,
    getMainWindow,
  });
  notifyPressureToPlayer = playback.notifyPressure;

  const control = registerPlayerControlHandlers({
    db,
    storage,
    secretStore,
    licenseService,
    player,
    playbackStateManager,
    streamHeaders,
    streamRoutes,
    episodeNavigator,
    skipController,
    notifyAudioOnlyState: playback.notifyAudioOnlyState,
    getMainWindow,
  });

  registerMpvMenuHandlers({
    player,
    storage,
    sleepTimer,
    autoNext,
    playbackStateManager,
    bookmarkStore,
    resolveBookmarkKey,
    trackPrefStore,
    danmaku,
    getActivePreferenceScope: playback.getActivePreferenceScope,
    isSuppressingTrackRecord: playback.isSuppressingTrackRecord,
    runQualitySwitch: control.runQualitySwitch,
    setAudioOnlyVideoMode: playback.setAudioOnlyVideoMode,
  });

  registerSubtitlesAndSettingsHandlers({
    storage,
    secretStore,
    catalogRepo,
    licenseService,
    player,
    applyVideoTuningToMpv: playback.applyVideoTuningToMpv,
  });

  registerOnlineHandlers({ db, storage, secretStore, licenseService, catalogRepo, qosMetrics });
  registerSubsonicHandlers({ db, secretStore, licenseService, assetRoutes });
  registerExtrasHandlers({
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
  registerCatalogHandlers(db, secretStore, catalogRepo, licenseService);
}
