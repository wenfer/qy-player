import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { selectAudioEngine } from '../playback-engine/engine-selector';
import { getAdapterForSource } from '../catalog/source-service';
import { getQualityPreset } from '../../../shared/quality-presets';
import type {
  PlaybackResolution,
  ResolveMode,
  ResolvePlaybackInput,
} from '../../../shared/types';
import { createCatalogQueryService, type PlaybackIntent } from '../catalog/query-service';
import { LocalSourceAdapter } from '../library-sources/local-source';
import { loadWebDavSecret, type WebDavSourceAdapter } from '../library-sources/webdav-source';
import {
  createRemoteMountStore,
  resolveOpenListPlaybackInfo,
  resolvePan115PlaybackInfo,
  resolveWebDavTreeSidecars,
} from '../remote-mounts/tree-service';
import { createSubsonicStore } from '../music-source/subsonic-client';
import { getCompletedOfflineFile } from '../downloads/download-manager';
import { parseWebDavBaseUrl, relativePathToRequestPath } from '../library-sources/url-guard';
import { resolveServerApiKey, type SecretStore, type StreamHeaderCache } from '../security/secret-store';
import type { StreamRouteCache } from '../security/stream-route-cache';
import { buildStreamUrl } from '../playback-engine/stream-protocol';
import type { createStorage } from '../storage/db';
import { decodeConfigValue } from '../storage/config-value';
import {
  normalizeVersionPreference,
  selectBestMediaVersion,
  type VersionPreference,
  type VersionSelectOptions,
} from '../playback-state/version-selector';
import type { createClient } from '../online-connector';

/**
 * Unified PlaybackResolver (QYP2-015).
 *
 * Every playback decision is made main-side: the renderer only ever holds a
 * MediaRef and receives back a ready-to-load payload. Secrets never cross
 * the IPC boundary (headers travel via the opaque streamHeaders session),
 * URLs are built by main, and online sources are routed STRICTLY by
 * serverId — no more try-every-active-server fallthrough.
 */

export class ResolverError extends Error {
  readonly code:
    | 'SERVER_NOT_FOUND'
    | 'NO_CREDENTIAL'
    | 'ITEM_NOT_FOUND'
    | 'UNPLAYABLE'
    | 'UNAVAILABLE';
  constructor(code: ResolverError['code'], message: string) {
    super(message);
    this.name = 'ResolverError';
    this.code = code;
  }
}

/**
 * 判断 MediaSource 是否为缺少 HDR10/SDR 混合回退层的单层杜比视界（Dolby Vision Profile 5）。
 * 单层 DV 采用专有 IPTPQc2 色彩空间，非杜比专用硬件直解必然偏紫/偏红。
 */
export function isSingleLayerDolbyVision(source: {
  Name?: string;
  Path?: string;
  MediaStreams?: Array<{
    Type?: string;
    VideoRange?: string;
    VideoRangeType?: string;
    ExtendedVideoType?: string;
    ColorTransfer?: string | null;
    ColorPrimaries?: string | null;
  }>;
}): boolean {
  const video = source.MediaStreams?.find((st) => st.Type === 'Video');
  const range = (video?.VideoRange ?? '').toLowerCase();
  const extType = (video?.ExtendedVideoType ?? '').toLowerCase();
  const rangeType = (video?.VideoRangeType ?? '').toLowerCase();
  const name = (source.Name ?? '').toLowerCase();
  const path = (source.Path ?? '').toLowerCase();

  const isDovi =
    range.includes('dovi') ||
    range.includes('dolbyvision') ||
    extType.includes('dolbyvision') ||
    rangeType.includes('dovi');

  // 是否有 HDR10 / HLG / SDR 兼容回退层 (Profile 7/8/混合层)
  const hasFallback =
    rangeType.includes('hdr10') ||
    rangeType.includes('hlg') ||
    video?.ColorTransfer === 'smpte2084' ||
    video?.ColorTransfer === 'arib-std-b67' ||
    video?.ColorPrimaries === 'bt2020';

  if (isDovi && !hasFallback) return true;

  // 文件名/路径特征辅助判断：明确标注 DV 但无 HDR / HDR10 标示
  const hasDvTag = /(^|[-._\s])dv([-._\s]|$)/i.test(name) || /(^|[-._\s])dv([-._\s]|$)/i.test(path);
  const hasHdrTag = /hdr|smpte2084/i.test(name) || /hdr|smpte2084/i.test(path);
  if (hasDvTag && !hasHdrTag && !hasFallback) {
    return true;
  }

  return false;
}

/**
 * 智能选取最佳可播 MediaSource：
 * 1. 显式指定的 preferredId 永远最高优先；
 * 2. 避免常规屏幕直接播放单层杜比视界 Profile 5（无回退层）；若有兼容的 HDR10 或 SDR 备选源，优先避开 DV Profile 5；
 * 3. 在兼容备选源中保留排在前面或高品质的版本。
 */
export function selectOptimalMediaSource<T extends {
  Id: string;
  Name?: string;
  Size?: number;
  Path?: string;
  Bitrate?: number;
  Container?: string;
  MediaStreams?: Array<{
    Type?: string;
    Codec?: string;
    Width?: number;
    Height?: number;
    Channels?: number;
    BitRate?: number;
    VideoRange?: string;
    VideoRangeType?: string;
    ExtendedVideoType?: string;
    ColorTransfer?: string | null;
    ColorPrimaries?: string | null;
    AudioSpatialFormat?: string;
    DisplayTitle?: string;
    Language?: string;
  }>;
}>(sources: T[], preferredId?: string, options?: VersionSelectOptions): T | undefined {
  if (!sources || sources.length === 0) return undefined;
  if (preferredId) {
    const pinned = sources.find((s) => s.Id === preferredId);
    if (pinned) return pinned;
  }
  if (sources.length === 1) return sources[0];

  if (options && (options.preference !== undefined || options.hwdec !== undefined)) {
    return selectBestMediaVersion(sources, { ...options, preferredId });
  }

  const compatible = sources.filter((s) => !isSingleLayerDolbyVision(s));
  if (compatible.length > 0) {
    return compatible[0];
  }

  return sources[0];
}

export interface ResolverDeps {
  db: Database.Database;
  storage: ReturnType<typeof createStorage>;
  secretStore: SecretStore;
  streamHeaders: StreamHeaderCache;
  /** qy-stream 路由表（QYP3-037）：服务器/WebDAV 音频直解时的认证代理路由。 */
  streamRoutes: StreamRouteCache;
  getResumePosition: (mediaType: string, mediaId: string) => number;
  createOnlineClient: typeof createClient;
  newSessionId?: () => string;
  /**
   * 剧集分段获取（跳过片头/片尾）。解析到剧集子项后 fire-and-forget，
   * 失败永不影响播放；由主进程注入（内部注册 SkipController 存储）。
   * ctx.serverId/seriesName 用于整剧自定义设定查找（自定义优先于服务器识别）。
   */
  /** 引擎偏好（QYP3-009：拾音器优先/兼容性优先），缺省拾音器优先。 */
  getEnginePreference?: () => 'spectrum-first' | 'compat-first';
  fetchSkipSegments?: (ctx: {
    client: ReturnType<typeof createClient>;
    serverId: number;
    serverType: 'jellyfin' | 'emby';
    itemId: string;
    seriesName?: string;
  }) => void;
}

interface OnlineServerBinding {
  id: number;
  type: 'jellyfin' | 'emby';
  baseUrl: string;
  apiKey: string;
  userId?: string;
}

/**
 * STRICT server lookup by id without a provider assumption (display
 * channels: one lookup by id, then bind with the record's actual type —
 * no provider-array probing, no cross-server fallthrough).
 */
export function bindServerById(
  storage: ResolverDeps['storage'],
  secretStore: SecretStore,
  serverId: number
): OnlineServerBinding {
  const record = storage.getServers().find((s) => s.id === serverId);
  if (!record || (record.type !== 'jellyfin' && record.type !== 'emby')) {
    throw new ResolverError('SERVER_NOT_FOUND', '服务器不存在或已被移除');
  }
  return bindOnlineServer(storage, secretStore, record.type, serverId);
}

// ---------------------------------------------------------------------------
// Subtitle injection (QYP2-021, plan §13): sidecar + imported subtitles are
// attached to the loaded media best-effort; failures never block playback.
// ---------------------------------------------------------------------------

/** Structural repo surface needed for subtitle lookup (tests may stub). */
export interface SubtitleLookupRepo {
  listSources(): Array<{ id: number; kind: string; root: string }>;
  getFileByPath(sourceId: number, relativePath: string): { item_id: number } | undefined;
  listSubtitlesByItem(itemId: number): Array<{
    id: number;
    managed_path: string;
    is_default: number;
    status: 'ok' | 'missing' | 'corrupt';
  }>;
}

/** Structural player surface for sub-add (tests may stub). */
export interface SubtitleInjectionPlayer {
  addSubtitle(path: string, flag?: 'select' | 'auto'): Promise<void>;
}

/**
 * Map a playback key to its catalog item: WebDAV keys are
 * `<sourceId>:<relativePath>`, local files are the absolute path under a
 * source root. Online (Jellyfin/Emby) media has no catalog item → null.
 */
export function findCatalogItemId(
  repo: SubtitleLookupRepo,
  mediaType: string | undefined,
  mediaId: string | undefined
): number | null {
  if (mediaType === 'webdav' && mediaId) {
    const parsed = parseWebDavMediaId(mediaId);
    if (!parsed) return null;
    return repo.getFileByPath(parsed.sourceId, parsed.relativePath)?.item_id ?? null;
  }
  if (mediaType === 'local' && mediaId) {
    // Nested sources (one root inside another) need every candidate
    // tried, not just the first prefix hit.
    for (const source of repo.listSources()) {
      if (source.kind !== 'local') continue;
      const root = source.root.endsWith('/') ? source.root : `${source.root}/`;
      if (!mediaId.startsWith(root)) continue;
      const relative = mediaId.slice(root.length);
      const found = repo.getFileByPath(source.id, relative)?.item_id;
      if (found !== undefined) return found;
    }
  }
  return null;
}

/**
 * Attach every healthy subtitle row for the item to the freshly loaded
 * media. The default row (or the first) is selected; the rest join as
 * auto tracks. mpv 0.29/0.32 accept the select/auto flags (no cached).
 * Any failure is swallowed: subtitles must never block playback.
 */
export async function injectAttachedSubtitles(
  player: SubtitleInjectionPlayer,
  repo: SubtitleLookupRepo,
  mediaType: string | undefined,
  mediaId: string | undefined
): Promise<void> {
  try {
    const itemId = findCatalogItemId(repo, mediaType, mediaId);
    if (itemId === null) return;
    const rows = repo
      .listSubtitlesByItem(itemId)
      .filter((row) => row.status === 'ok');
    if (rows.length === 0) return;
    const primary = rows.find((row) => row.is_default === 1) ?? rows[0];
    // Per-track isolation: one failing sub-add must not stop the others.
    const attempts: Array<{ path: string; flag: 'select' | 'auto' }> = [
      { path: primary.managed_path, flag: 'select' },
      ...rows
        .filter((row) => row.id !== primary.id)
        .map((row) => ({ path: row.managed_path, flag: 'auto' as const })),
    ];
    for (const attempt of attempts) {
      try {
        await player.addSubtitle(attempt.path, attempt.flag);
      } catch {
        // keep attaching the remaining tracks
      }
    }
  } catch {
    // plan §13: subtitle problems must not prevent playback
  }
}

/**
 * Parse a WebDAV progress key `<sourceId>:<relativePath>` (see the sink in
 * ipc/index.ts and playback-state: both go through here).
 */
export function parseWebDavMediaId(mediaId: string): { sourceId: number; relativePath: string } | null {
  const sep = mediaId.indexOf(':');
  if (sep <= 0) return null;
  const sourceId = Number(mediaId.slice(0, sep));
  const relativePath = mediaId.slice(sep + 1);
  if (!Number.isInteger(sourceId) || !relativePath) return null;
  return { sourceId, relativePath };
}

/** STRICT server lookup by id (plan §4.1/§15: no cross-server fallthrough). */
export function bindOnlineServer(
  storage: ResolverDeps['storage'],
  secretStore: SecretStore,
  provider: 'jellyfin' | 'emby',
  serverId: number
): OnlineServerBinding {
  const servers = storage.getServers();
  const server = servers.find((s) => s.id === serverId);
  if (!server) {
    throw new ResolverError('SERVER_NOT_FOUND', '服务器不存在或已被移除');
  }
  if (server.type !== provider) {
    throw new ResolverError('SERVER_NOT_FOUND', '服务器类型不匹配');
  }
  if (!server.is_active) {
    throw new ResolverError('UNAVAILABLE', '媒体服务器已禁用');
  }
  const apiKey = resolveServerApiKey(server, secretStore);
  if (!apiKey) {
    throw new ResolverError('NO_CREDENTIAL', '服务器未登录，请先在媒体库中完成登录');
  }
  if (!server.user_id) {
    throw new ResolverError('NO_CREDENTIAL', '服务器缺少用户信息，请重新登录');
  }
  return {
    id: server.id,
    type: server.type as 'jellyfin' | 'emby',
    baseUrl: server.base_url,
    apiKey,
    userId: server.user_id,
  };
}

interface PlayableOnlineTarget {
  playId: string;
  title: string;
  seriesId?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  mediaSourceId: string;
}

type OnlineClient = ReturnType<typeof createClient>;

/** Resolve a container (Series/Season/Folder) to its first playable child. */
async function resolvePlayableChild(
  client: OnlineClient,
  containerId: string,
  preferredMediaSourceId?: string,
  versionOptions?: VersionSelectOptions
): Promise<PlayableOnlineTarget> {
  // Prefer the first episode with stable season/episode ordering.
  const episodes = (await client.getItems(containerId, {
    includeItemTypes: 'Episode',
    recursive: true,
    sortBy: 'ParentIndexNumber,IndexNumber',
    sortOrder: 'Ascending',
    limit: 1,
  })) as Array<{ Id: string; Name?: string; SeriesName?: string; ParentIndexNumber?: number; IndexNumber?: number }>;
  const first = episodes[0];
  if (first) {
    const details = await client.getItemDetails(first.Id);
    const ms = details.MediaSources ?? [];
    const chosen = selectOptimalMediaSource(ms, preferredMediaSourceId, versionOptions);
    if (chosen) {
      return {
        playId: first.Id,
        title: first.Name ?? details.Name,
        seriesId: (details as { SeriesId?: string }).SeriesId ?? (first as { SeriesId?: string }).SeriesId ?? containerId,
        seriesName: details.SeriesName ?? first.SeriesName,
        seasonNumber: details.ParentIndexNumber ?? first.ParentIndexNumber,
        episodeNumber: details.IndexNumber ?? first.IndexNumber,
        mediaSourceId: chosen.Id,
      };
    }
  }
  // Generic container fallback (e.g. Folder wrapping one movie).
  const children = (await client.getItems(containerId, {
    recursive: true,
    sortBy: 'SortName',
    limit: 20,
  })) as unknown as Array<Record<string, unknown>>;
  const playable = children.find(
    (it) => ((it.MediaSources as Array<unknown> | undefined)?.length ?? 0) > 0
  );
  if (playable) {
    const mediaSources = playable.MediaSources as Array<{ Id: string }>;
    return {
      playId: playable.Id as string,
      title: (playable.Name as string) ?? '',
      mediaSourceId: mediaSources[0].Id,
    };
  }
  throw new ResolverError('UNPLAYABLE', '未找到可播放的媒体文件');
}

export async function resolvePlayback(
  deps: ResolverDeps,
  input: ResolvePlaybackInput
): Promise<PlaybackResolution> {
  const ref = input.ref;

  // -- 离线缓存优先（QYP4-023）：命中本地已完成文件时零网络直连秒播，断网亦可用 --
  if (ref.provider !== 'music') {
    const offline = getCompletedOfflineFile(deps.db, ref);
    if (offline) {
      const mediaType =
        ref.provider === 'catalog'
          ? 'local'
          : (ref.provider as 'jellyfin' | 'emby' | 'openlist' | 'webdav-tree' | '115');
      const mediaId =
        ref.provider === 'jellyfin' || ref.provider === 'emby'
          ? offline.itemId
          : ref.provider === 'catalog'
            ? offline.filePath
            : `${offline.ownerId}:${offline.itemId}`;
      return {
        kind: 'local-file',
        url: offline.filePath,
        seekable: true,
        startPosition: deps.getResumePosition(mediaType, mediaId),
        mediaContext: {
          mediaType,
          mediaId,
          title: offline.title,
          ...(offline.seriesId ? { seriesId: offline.seriesId } : {}),
          ...(offline.seriesName ? { seriesName: offline.seriesName } : {}),
          ...(offline.seasonNumber !== undefined ? { seasonNumber: offline.seasonNumber } : {}),
          ...(offline.episodeNumber !== undefined ? { episodeNumber: offline.episodeNumber } : {}),
          ...(ref.provider === 'jellyfin' || ref.provider === 'emby' ? { serverId: ref.serverId } : {}),
        },
      };
    }
  }

  // -- 音乐（三期 QYP3-011/014）：music_tracks 按 id 解析 -------------------
  if (ref.provider === 'music') {
    const sourceId = ref.sourceId;
    const trackId = Number(ref.itemId);
    if (!Number.isInteger(sourceId) || !Number.isInteger(trackId) || trackId <= 0) {
      throw new ResolverError('ITEM_NOT_FOUND', '音轨不存在');
    }
    const track = deps.db
      .prepare('SELECT * FROM music_tracks WHERE id = ? AND source_id = ?')
      .get(trackId, sourceId) as
      | {
          path: string;
          title: string;
          artist: string | null;
          album: string | null;
          albumartist: string | null;
          codec: string | null;
          duration: number | null;
        }
      | undefined;
    if (!track) throw new ResolverError('ITEM_NOT_FOUND', '音轨不存在或已删除');
    const source = deps.db
      .prepare('SELECT kind, purpose, enabled FROM library_sources WHERE id = ?')
      .get(sourceId) as
      | { kind: 'local' | 'webdav'; purpose: string; enabled: number }
      | undefined;
    if (!source) throw new ResolverError('UNAVAILABLE', '来源不存在或已删除');
    if (source.enabled === 0) {
      throw new ResolverError('UNAVAILABLE', '该音轨所属的媒体来源已禁用');
    }
    // QYP3-055：域与用途绑定。影视来源（含 QYP3-041 拆域遗留）的音轨已退出
    // 音乐界面，同样不再可播——歌单里残留的旧引用会得到明确报错而不是静音
    if (source.purpose !== 'music') {
      throw new ResolverError('UNAVAILABLE', '该音轨的来源已不属于音乐库');
    }

    const engine =
      input.engineForce === 'mpv'
        ? ({ engine: 'mpv', reason: 'compat-first' } as const)
        : selectAudioEngine({
            codec: track.codec,
            sourceKind: source.kind === 'webdav' ? 'webdav' : 'local',
            preference: deps.getEnginePreference?.() ?? 'spectrum-first',
          });

    // 音乐续播已取消（QYP3-053）：音频不再有 per-track 进度，任何入口
    // 都从头播；"上次在放哪首/放到哪"只用于恢复播放条（恢复后的起播位置
    // 由渲染层显式传 startPosition，见 MusicMiniBar）。
    const startPosition = 0;

    const mediaContext = {
      mediaType: 'local',
      mediaId: track.path,
      title: track.title,
      seriesName: track.albumartist ?? undefined,
    };

    if (engine.engine === 'webaudio' && source.kind === 'local') {
      return {
        kind: 'music-direct',
        // renderer 引擎经 qy-file://audio 协议（containment 在协议层）
        url: `qy-file://audio/${sourceId}/${encodeURIComponent(track.path)}`,
        seekable: true,
        startPosition,
        mediaContext,
        engine: { engine: engine.engine, reason: engine.reason },
      };
    }

    if (source.kind === 'local') {
      let path: string;
      try {
        path = (getAdapterForSource(deps.db, sourceId, deps.secretStore).adapter as LocalSourceAdapter).resolveInside(
          track.path
        );
      } catch (err) {
        throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : '路径不可用');
      }
      return {
        kind: 'local-file',
        url: path,
        seekable: true,
        startPosition,
        mediaContext,
        engine: { engine: 'mpv', reason: engine.reason },
      };
    }

    // WebDAV 音频（QYP3-037）：直解格式改走 qy-stream 代理进渲染层内置引擎
    // （真频谱/真波形/均衡器，与本地一致）；非直解/兼容性优先仍走 mpv。
    const { adapter } = getAdapterForSource(deps.db, sourceId, deps.secretStore);
    const base = parseWebDavBaseUrl(getAdapterForSource(deps.db, sourceId, deps.secretStore).root);
    const requestPath = relativePathToRequestPath(track.path, base);
    const url = `${new URL(base.url).origin}${requestPath}`;
    const secret = loadWebDavSecret(deps.secretStore, sourceId);
    const newId = deps.newSessionId ?? randomUUID;

    if (engine.engine === 'webaudio') {
      // 认证头由主进程注入路由（token 不跨 IPC，也不进渲染层可见的 URL）；
      // 渲染层拿到的是不透明 qy-stream id，一首歌的多次 Range 请求都能复用。
      const routeId = newId();
      deps.streamRoutes.put(routeId, {
        url,
        headers: secret
          ? {
              Authorization: `Basic ${Buffer.from(`${secret.username}:${secret.password}`).toString('base64')}`,
            }
          : {},
      });
      void adapter;
      return {
        kind: 'music-direct',
        url: buildStreamUrl(routeId),
        seekable: true,
        startPosition,
        mediaContext: {
          ...mediaContext,
          mediaType: 'webdav',
          mediaId: `${sourceId}:${track.path}`,
        },
        engine: { engine: engine.engine, reason: engine.reason },
      };
    }

    // WebDAV 音频：mpv 直链 + 认证头会话（与视频同管线）
    let streamSessionId: string | undefined;
    if (secret) {
      streamSessionId = newId();
      const token = Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
      deps.streamHeaders.stash(streamSessionId, `Authorization: Basic ${token}`);
    }
    void adapter;
    return {
      kind: 'webdav-stream',
      url,
      ...(streamSessionId ? { streamSessionId } : {}),
      seekable: false,
      startPosition,
      mediaContext: {
        ...mediaContext,
        mediaType: 'webdav',
        mediaId: `${sourceId}:${track.path}`,
      },
      engine: { engine: 'mpv', reason: engine.reason },
    };
  }

  // -- Local / WebDAV catalog sources ------------------------------------
  if (ref.provider === 'catalog') {
    const sourceId = ref.sourceId;
    const itemId = Number(ref.itemId);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      throw new ResolverError('ITEM_NOT_FOUND', '条目不存在');
    }
    const sourceRow = deps.db
      .prepare('SELECT enabled FROM library_sources WHERE id = ?')
      .get(sourceId) as { enabled: number } | undefined;
    if (sourceRow && sourceRow.enabled === 0) {
      throw new ResolverError('UNAVAILABLE', '媒体来源已禁用');
    }
    let intent: PlaybackIntent | null;
    let adapter;
    let sourceRoot: string;
    try {
      const queryService = createCatalogQueryService(deps.db);
      intent = queryService.getPlayback(sourceId, itemId);
      ({ adapter, root: sourceRoot } = getAdapterForSource(deps.db, sourceId, deps.secretStore));
    } catch (err) {
      if (err instanceof ResolverError) throw err;
      throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : '来源不可用');
    }
    if (!intent) {
      throw new ResolverError('ITEM_NOT_FOUND', '条目不存在或没有可播放的文件');
    }

    if (adapter.kind === 'local') {
      // Containment-checked absolute path; the stored relative path can
      // never escape the source root.
      let path: string;
      try {
        path = (adapter as LocalSourceAdapter).resolveInside(intent.relativePath);
      } catch (err) {
        throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : '路径不可用');
      }
      // Progress keys stay path-based for local files (migration-compatible).
      const startPosition = deps.getResumePosition('local', path);
      return {
        kind: 'local-file',
        url: path,
        seekable: true,
        startPosition,
        mediaContext: {
          mediaType: 'local',
          mediaId: path,
          title: intent.title,
          seriesName: intent.seriesTitle,
          seasonNumber: intent.seasonNumber,
          episodeNumber: intent.episodeNumber,
        },
      };
    }

    // WebDAV: mpv streams the https URL; auth travels as a stashed header
    // the renderer hands back as an opaque session id.
    const base = parseWebDavBaseUrl(sourceRoot);
    const requestPath = relativePathToRequestPath(intent.relativePath, base);
    const url = `${new URL(base.url).origin}${requestPath}`;
    const secret = loadWebDavSecret(deps.secretStore, sourceId);
    const newId = deps.newSessionId ?? randomUUID;
    let streamSessionId: string | undefined;
    if (secret) {
      streamSessionId = newId();
      const token = Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
      deps.streamHeaders.stash(streamSessionId, `Authorization: Basic ${token}`);
    }
    // Seek probe (plan §8.1): a ranged open decides; only a 206 proves
    // Range support. Probe failures are auth/network errors, never a
    // verdict on the file — they propagate as resolver errors.
    let seekable = false;
    try {
      const probe = await (adapter as WebDavSourceAdapter).open(
        { sourceId, relativePath: intent.relativePath },
        AbortSignal.timeout(8000),
        'bytes=0-0'
      );
      seekable = probe.supportsRange;
      (probe.stream as unknown as { destroy?: () => void }).destroy?.();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 401 || status === 403) {
        throw new ResolverError('NO_CREDENTIAL', '认证失败或已过期，请检查用户名与密码');
      }
      if (status === 404) {
        throw new ResolverError('ITEM_NOT_FOUND', '文件在服务器上不存在');
      }
      throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : '服务器不可用');
    }
    const mediaId = `${sourceId}:${intent.relativePath}`;
    return {
      kind: 'webdav-stream',
      url,
      ...(streamSessionId ? { streamSessionId } : {}),
      seekable,
      startPosition: deps.getResumePosition('webdav', mediaId),
      mediaContext: {
        mediaType: 'webdav',
        mediaId,
        title: intent.title,
        seriesName: intent.seriesTitle,
        seasonNumber: intent.seasonNumber,
        episodeNumber: intent.episodeNumber,
      },
    };
  }

  // -- Remote mounts without pre-scanning (QYP4-013: OpenList & WebDAV tree) --
  if (ref.provider === 'openlist') {
    const mount = createRemoteMountStore(deps.db, deps.secretStore).get(ref.sourceId);
    if (!mount || mount.kind !== 'openlist') {
      throw new ResolverError('SERVER_NOT_FOUND', 'OpenList 挂载不存在');
    }
    if (!mount.enabled) {
      throw new ResolverError('UNAVAILABLE', 'OpenList 挂载已禁用');
    }
    let resolvedInfo: Awaited<ReturnType<typeof resolveOpenListPlaybackInfo>>;
    try {
      resolvedInfo = await resolveOpenListPlaybackInfo(mount, deps.secretStore, ref.itemId);
    } catch (err) {
      throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : 'OpenList 解析直链失败');
    }
    const mediaId = `${mount.id}:${ref.itemId}`;
    return {
      kind: 'online-direct',
      url: resolvedInfo.url,
      seekable: true,
      startPosition: deps.getResumePosition('openlist', mediaId),
      mediaContext: {
        mediaType: 'openlist',
        mediaId,
        title: resolvedInfo.title,
        ...(resolvedInfo.sidecarSubtitles.length > 0
          ? { sidecarSubtitles: resolvedInfo.sidecarSubtitles }
          : {}),
      },
    };
  }

  if (ref.provider === '115') {
    const mount = createRemoteMountStore(deps.db, deps.secretStore).get(ref.sourceId);
    if (!mount || mount.kind !== '115') {
      throw new ResolverError('SERVER_NOT_FOUND', '115 云盘挂载不存在');
    }
    if (!mount.enabled) {
      throw new ResolverError('UNAVAILABLE', '115 云盘挂载已禁用');
    }
    let resolvedInfo: Awaited<ReturnType<typeof resolvePan115PlaybackInfo>>;
    try {
      resolvedInfo = await resolvePan115PlaybackInfo(mount, deps.secretStore, ref.itemId);
    } catch (err) {
      throw new ResolverError('UNAVAILABLE', err instanceof Error ? err.message : '115 直链解析失败');
    }
    const newId = deps.newSessionId ?? randomUUID;
    const streamSessionId = newId();
    deps.streamHeaders.stash(streamSessionId, resolvedInfo.headerLines.join('\n'));
    const mediaId = `${mount.id}:${ref.itemId}`;
    return {
      kind: 'online-direct',
      url: resolvedInfo.url,
      streamSessionId,
      seekable: true,
      startPosition: deps.getResumePosition('115', mediaId),
      mediaContext: {
        mediaType: '115',
        mediaId,
        title: resolvedInfo.title,
        ...(resolvedInfo.sidecarSubtitles.length > 0
          ? { sidecarSubtitles: resolvedInfo.sidecarSubtitles }
          : {}),
      },
    };
  }

  if (ref.provider === 'webdav-tree') {
    const sourceId = ref.sourceId;
    const relPath = ref.itemId.replace(/^\/+/, '');
    const sourceRow = deps.db
      .prepare('SELECT enabled FROM library_sources WHERE id = ?')
      .get(sourceId) as { enabled: number } | undefined;
    if (sourceRow && sourceRow.enabled === 0) {
      throw new ResolverError('UNAVAILABLE', 'WebDAV 来源已禁用');
    }
    const { root: sourceRoot } = getAdapterForSource(deps.db, sourceId, deps.secretStore);
    const base = parseWebDavBaseUrl(sourceRoot);
    const requestPath = relativePathToRequestPath(relPath, base);
    const url = `${new URL(base.url).origin}${requestPath}`;
    const secret = loadWebDavSecret(deps.secretStore, sourceId);
    const newId = deps.newSessionId ?? randomUUID;
    let streamSessionId: string | undefined;
    if (secret) {
      streamSessionId = newId();
      const token = Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
      deps.streamHeaders.stash(streamSessionId, `Authorization: Basic ${token}`);
    }
    const mediaId = `${sourceId}:${relPath}`;
    const rawName = relPath.split('/').pop() || relPath;
    const sidecars = await resolveWebDavTreeSidecars({ id: sourceId, root: sourceRoot }, deps.secretStore, relPath);
    return {
      kind: 'webdav-stream',
      url,
      ...(streamSessionId ? { streamSessionId } : {}),
      seekable: true,
      startPosition: deps.getResumePosition('webdav-tree', mediaId),
      mediaContext: {
        mediaType: 'webdav-tree',
        mediaId,
        title: sidecars.title || rawName.replace(/\.[^/.]+$/, '').replace(/[._]/g, ' ').trim() || rawName,
        ...(sidecars.sidecarSubtitles.length > 0 ? { sidecarSubtitles: sidecars.sidecarSubtitles } : {}),
      },
    };
  }

  // -- Subsonic / OpenSubsonic (Navidrome) (QYP4-020): strict serverId + qy-stream --
  if (ref.provider === 'subsonic') {
    const subsonicStore = createSubsonicStore(deps.db, deps.secretStore);
    const server = subsonicStore.get(ref.serverId);
    if (!server) {
      throw new ResolverError('SERVER_NOT_FOUND', 'Subsonic 服务器不存在');
    }
    if (!server.enabled) {
      throw new ResolverError('UNAVAILABLE', 'Subsonic 服务器已禁用');
    }
    const password = subsonicStore.getPassword(ref.serverId);
    if (password === null) {
      throw new ResolverError('NO_CREDENTIAL', 'Subsonic 服务器凭据缺失，请重新保存密码');
    }
    const client = subsonicStore.createClient(ref.serverId);
    const upstream = client.getStreamUrl(ref.itemId);
    const pref = deps.getEnginePreference?.() ?? 'spectrum-first';
    const newId = deps.newSessionId ?? randomUUID;
    const forceMpv = input.engineForce === 'mpv' || pref === 'compat-first';
    if (!forceMpv) {
      const routeId = newId();
      deps.streamRoutes.put(routeId, { url: upstream, headers: {} });
      return {
        kind: 'music-direct',
        url: buildStreamUrl(routeId),
        seekable: true,
        startPosition: 0,
        mediaContext: {
          mediaType: 'subsonic',
          mediaId: ref.itemId,
          serverId: server.id,
        },
        engine: { engine: 'webaudio', reason: 'direct-codec' },
      };
    }
    const mpvRouteId = newId();
    deps.streamRoutes.put(mpvRouteId, { url: upstream, headers: {} });
    return {
      kind: 'online-direct',
      url: buildStreamUrl(mpvRouteId),
      seekable: true,
      startPosition: 0,
      mediaContext: {
        mediaType: 'subsonic',
        mediaId: ref.itemId,
        serverId: server.id,
      },
      engine: { engine: 'mpv', reason: 'compat-first' },
    };
  }

  // -- Jellyfin / Emby: strict serverId routing ----------------------------
  if (ref.provider !== 'jellyfin' && ref.provider !== 'emby') {
    throw new ResolverError('UNAVAILABLE', '不支持的播放来源类型');
  }
  const binding = bindOnlineServer(deps.storage, deps.secretStore, ref.provider, ref.serverId);
  const client = deps.createOnlineClient({
    type: binding.type,
    baseUrl: binding.baseUrl,
    apiKey: binding.apiKey,
    userId: binding.userId,
  });
  let details;
  try {
    details = await client.getItemDetails(ref.itemId);
  } catch (err) {
    // 遇到网络瞬时断开或 TLS 竞争时补偿重试一次
    try {
      await new Promise((r) => setTimeout(r, 300));
      details = await client.getItemDetails(ref.itemId);
    } catch (retryErr) {
      const finalErr = retryErr instanceof Error ? retryErr : (err instanceof Error ? err : new Error(String(retryErr)));
      throw new ResolverError('ITEM_NOT_FOUND', `获取详情失败: ${finalErr.message}`);
    }
  }
  if (!details) {
    throw new ResolverError('ITEM_NOT_FOUND', '条目不存在');
  }

  const getCfg = typeof deps.storage.getConfig === 'function' ? deps.storage.getConfig.bind(deps.storage) : undefined;
  const versionPreference: VersionPreference = normalizeVersionPreference(
    getCfg ? decodeConfigValue(getCfg('playback.versionPreference')) : undefined
  );
  const rawHwdec = getCfg ? decodeConfigValue(getCfg('playback.hwdec')) : undefined;
  const hwdec = typeof rawHwdec === 'string' ? rawHwdec : 'no';
  const versionOptions: VersionSelectOptions = { preference: versionPreference, hwdec };

  let target: PlayableOnlineTarget;
  // Series/Season containers always resolve to a playable child: a
  // container-level MediaSources entry is never a real episode to play.
  if (details.Type === 'Series' || details.Type === 'Season') {
    target = await resolvePlayableChild(client, ref.itemId, input.mediaSourceId, versionOptions);
  } else {
    const mediaSources = details.MediaSources ?? [];
    const direct = selectOptimalMediaSource(mediaSources, input.mediaSourceId, versionOptions);
    if (direct) {
      target = {
        playId: ref.itemId,
        title: details.Name,
        seriesId: (details as { SeriesId?: string }).SeriesId,
        seriesName: details.SeriesName,
        seasonNumber: details.ParentIndexNumber,
        episodeNumber: details.IndexNumber,
        mediaSourceId: direct.Id,
      };
    } else {
      target = await resolvePlayableChild(client, ref.itemId, input.mediaSourceId, versionOptions);
    }
  }

  // QYP3-037：音频条目按 codec 判定引擎。直解（含 codec 未知的乐观直解，
  // 用户决策：真频谱优先，解码失败由渲染层一次性回退 mpv 兜底）走
  // qy-stream 代理进渲染层内置引擎；视频/转码/非直解仍走 mpv。
  const chosenSource = details.MediaSources?.find((m) => m.Id === target.mediaSourceId);
  const audioCodec =
    chosenSource?.MediaStreams?.find((s) => s.Type === 'Audio')?.Codec ?? null;
  const newId = deps.newSessionId ?? randomUUID;
  const playSessionId = newId();
  const preset = input.qualityPreset ? getQualityPreset(input.qualityPreset) : null;
  const effectiveMode: ResolveMode = preset ? preset.mode : (input.mode ?? 'direct');
  const transcode = effectiveMode === 'transcode';
  const effectiveMaxBitrate = preset?.mode === 'transcode' ? preset.maxBitrate : undefined;
  const engine =
    input.engineForce === 'mpv'
      ? ({ engine: 'mpv', reason: 'compat-first' } as const)
      : details.Type === 'Audio' && audioCodec === null && !transcode
        ? // 乐观直解：MediaStreams 缺失/异常时不放弃内置引擎
          ({ engine: 'webaudio', reason: 'direct-codec' } as const)
        : selectAudioEngine({
            codec: audioCodec,
            sourceKind: 'server',
            transcode,
            preference: deps.getEnginePreference?.() ?? 'spectrum-first',
          });

  if (details.Type === 'Audio' && effectiveMode === 'direct' && engine.engine === 'webaudio') {
    // 认证头留在主进程路由里（X-Emby-Token），渲染层只见不透明 id——
    // 顺带修掉了 api_key 拼在直链 query 里进渲染层的问题。
    const upstream = client.getStreamingUrl(target.playId, target.mediaSourceId, 'direct', playSessionId);
    const routeId = newId();
    deps.streamRoutes.put(routeId, {
      url: upstream,
      headers: { 'X-Emby-Token': binding.apiKey },
    });
    return {
      kind: 'music-direct',
      url: buildStreamUrl(routeId),
      seekable: true,
      startPosition: deps.getResumePosition(binding.type, target.playId),
      mediaContext: {
        mediaType: binding.type,
        mediaId: target.playId,
        title: target.title,
        serverId: binding.id,
        mediaSourceId: target.mediaSourceId,
      },
      engine: { engine: 'webaudio', reason: engine.reason },
    };
  }

  const url = client.getStreamingUrl(
    target.playId,
    target.mediaSourceId,
    effectiveMode,
    playSessionId,
    effectiveMaxBitrate,
    preset?.mode === 'transcode' ? preset.maxWidth : undefined,
    preset?.mode === 'transcode' ? preset.maxHeight : undefined
  );
  let streamSessionId: string | undefined;
  if (effectiveMode === 'transcode') {
    // Transcode segments carry no api_key — the token is stashed main-side
    // as an mpv http header and handed back as an opaque session id.
    streamSessionId = newId();
    deps.streamHeaders.stash(streamSessionId, `X-Emby-Token: ${binding.apiKey}`);
  }
  const mediaType = binding.type;
  const startPosition = deps.getResumePosition(mediaType, target.playId);
  // 仅剧集拉取跳过分段；fire-and-forget，失败/旧版服务器 404 均静默
  if (target.seriesName && deps.fetchSkipSegments) {
    void Promise.resolve()
      .then(() =>
        deps.fetchSkipSegments!({
          client,
          serverId: binding.id,
          serverType: binding.type,
          itemId: target.playId,
          seriesName: target.seriesName,
        })
      )
      .catch(() => {}); // 无分段 = 不跳过，永不阻塞播放
  }
  return {
    kind: effectiveMode === 'transcode' ? 'online-transcode' : 'online-direct',
    url,
    ...(streamSessionId ? { streamSessionId } : {}),
    seekable: true,
    startPosition,
    mediaContext: {
      mediaType,
      mediaId: target.playId,
      title: target.title,
      ...(target.seriesId ? { seriesId: target.seriesId } : {}),
      ...(target.seriesName ? { seriesName: target.seriesName } : {}),
      ...(target.seasonNumber !== undefined ? { seasonNumber: target.seasonNumber } : {}),
      ...(target.episodeNumber !== undefined ? { episodeNumber: target.episodeNumber } : {}),
      mediaSourceId: target.mediaSourceId,
      // Sessions/Playing 系列回传按解析出的服务器精确路由
      serverId: binding.id,
    },
  };
}
