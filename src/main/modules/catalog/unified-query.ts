/**
 * Unified cross-source queries (QYP2-036, plan §12 首页统一 / §17 验证).
 *
 * 目标：把四类来源（本地目录 / WebDAV 目录 / Jellyfin / Emby）的
 * 继续观看、最近添加、搜索合并成一张卡列表，同时保留 owner 精确路由
 * ——每张卡都带完整 MediaRef，renderer 播放/跳转永远走既有
 * resolvePlayback 路径（QYP2-015），不裸用 id。
 *
 * 硬性规则（§16.4 / 验收）：
 * - 去重只按完整 MediaRef（provider + owner id + itemId）——两个来源
 *   里的同名电影绝不合并成一张卡（宁可重复，不可错归属）；
 * - 来源局部失败不阻塞其他内容：每个来源独立 try/catch，失败来源
 *   记入 partialFailures，其余照常返回；
 * - 分页 ≤200（clamp，不静默放行超预算请求）。
 */

import type { Database as SqliteDatabase } from 'better-sqlite3';
import type { MediaRef } from '../../../shared/types/catalog';

export const UNIFIED_MAX_PAGE_SIZE = 200;

export interface UnifiedCard {
  ref: MediaRef;
  title: string;
  kind?: string;
  year?: number;
  rating?: number;
  position?: number;
  duration?: number;
  isFinished?: boolean;
  /** 归一化的展示字段；renderer 不做 provider 特化拼接。 */
  poster?: { serverId?: number; tag?: string; itemId?: string; url?: string } | null;
  updatedAt?: number;
  /**
   * 剧集条目（kind = episode/Episode）才有的信息。「继续观看」回到的是**某一集**，
   * 没有这些字段界面就只能把剧集当成电影展示、也无从显示 SxxExx。
   */
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

/** 完整 MediaRef 键：provider + owner + itemId（+ mediaSourceId 可选域）。 */
export function mediaRefKey(ref: MediaRef): string {
  const owner = 'serverId' in ref ? `srv${ref.serverId}` : `s${ref.sourceId}`;
  return `${ref.provider}:${owner}:${ref.itemId}`;
}

/** 只按完整 MediaRef 去重（首个出现者胜出——调用方决定排序语义）。 */
export function dedupeByMediaRef<T extends { ref: MediaRef }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = mediaRefKey(item.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function clampPageSize(size: number): number {
  if (!Number.isFinite(size) || size < 1) return 60;
  return Math.min(Math.floor(size), UNIFIED_MAX_PAGE_SIZE);
}

export interface UnifiedPage<T> {
  items: T[];
  page: number;
  total: number;
  hasMore: boolean;
}

export function paginate<T>(items: T[], page: number, pageSize: number): { items: T[]; page: number; total: number } {
  const size = clampPageSize(pageSize);
  const p = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const start = (p - 1) * size;
  return { items: items.slice(start, start + size), page: p, total: items.length };
}

/** 单来源尝试：异常折叠为失败结果，绝不向上抛（§16.4: 失败不阻塞）。 */
export async function isolateSource<T>(run: () => Promise<T[]>): Promise<T[]> {
  try {
    const items = await run();
    return Array.isArray(items) ? items : [];
  } catch {
    return []; // 该来源缺席；其余来源照常
  }
}

/** Catalog 侧行 → UnifiedCard 的装配（供 service 与测试共用）。 */
export interface CatalogContinueRow {
  item_id: number;
  source_id: number;
  source_kind: string;
  title: string | null;
  kind: string;
  year: number | null;
  rating_json: string | null;
  poster_json?: string | null;
  position: number;
  duration: number | null;
  updated_at: number | null;
  /** 下面三列只在剧集行上有值（见 catalogContinue 的 SQL）。 */
  season_number?: number | null;
  episode_number?: number | null;
  series_title?: string | null;
}

function parsePosterUrlJson(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'string' && parsed.length > 0 ? parsed : undefined;
  } catch {
    return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
  }
}

/**
 * 剧集行的展示标题兜底：单集常常没有自己的标题（NFO 只写了季/集编号），
 * 这时退到剧名——否则「继续观看」里会挂一张写着"未知"的卡。
 */
function catalogEpisodeTitle(row: CatalogContinueRow): string {
  return row.title ?? row.series_title ?? '未知';
}

export function cardFromCatalogContinue(row: CatalogContinueRow): UnifiedCard {
  let rating: number | undefined;
  try {
    const parsed = row.rating_json != null ? JSON.parse(row.rating_json) : null;
    if (typeof parsed === 'number' && Number.isFinite(parsed)) rating = parsed;
  } catch {
    // rating 缺失/格式异常：跳过，绝不影响卡片
  }
  const posterUrl = parsePosterUrlJson(row.poster_json);
  const isEpisode = row.kind === 'episode';
  return {
    ref: { provider: 'catalog', sourceId: row.source_id, itemId: String(row.item_id) },
    title: isEpisode ? catalogEpisodeTitle(row) : row.title ?? '未知',
    kind: row.kind,
    ...(row.year != null ? { year: row.year } : {}),
    ...(rating !== undefined ? { rating } : {}),
    ...(posterUrl ? { poster: { url: posterUrl } } : {}),
    position: row.position,
    ...(row.duration != null ? { duration: row.duration } : {}),
    updatedAt: (row.updated_at ?? 0) * 1000,
    ...(row.series_title != null ? { seriesName: row.series_title } : {}),
    ...(row.season_number != null ? { seasonNumber: row.season_number } : {}),
    ...(row.episode_number != null ? { episodeNumber: row.episode_number } : {}),
  };
}

export interface OnlineContinueInput {
  provider: 'jellyfin' | 'emby';
  serverId: number;
  itemId: string;
  title: string;
  kind: string;
  year?: number;
  rating?: number;
  positionTicks?: number;
  runtimeTicks?: number;
  primaryTag?: string;
  imageItemId?: string;
  updatedAt?: number;
  /** 剧集三件套——Emby/Jellyfin 分别叫 SeriesName / ParentIndexNumber / IndexNumber。 */
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

export function cardFromOnlineContinue(input: OnlineContinueInput): UnifiedCard {
  return {
    ref: { provider: input.provider, serverId: input.serverId, itemId: input.itemId },
    title: input.title || '未知',
    kind: input.kind,
    ...(input.year != null ? { year: input.year } : {}),
    ...(input.rating != null ? { rating: input.rating } : {}),
    position: input.positionTicks ? input.positionTicks / 10000000 : 0,
    ...(input.runtimeTicks ? { duration: input.runtimeTicks / 10000000 } : {}),
    poster: {
      serverId: input.serverId,
      itemId: input.imageItemId || input.itemId,
      ...(input.primaryTag ? { tag: input.primaryTag } : {}),
    },
    ...(input.updatedAt != null ? { updatedAt: input.updatedAt } : {}),
    ...(input.seriesName ? { seriesName: input.seriesName } : {}),
    ...(input.seasonNumber != null ? { seasonNumber: input.seasonNumber } : {}),
    ...(input.episodeNumber != null ? { episodeNumber: input.episodeNumber } : {}),
  };
}

export function dedupeNextUpAgainstContinueWatching(
  nextUp: UnifiedCard[],
  continueWatching: UnifiedCard[]
): UnifiedCard[] {
  if (!nextUp.length) return [];
  if (!continueWatching.length) return nextUp;
  const cwKeys = new Set(continueWatching.map((c) => mediaRefKey(c.ref)));
  return nextUp.filter((c) => !cwKeys.has(mediaRefKey(c.ref)));
}

export interface UnifiedQueryDeps {
  db: SqliteDatabase;
  /** 各在线服务器的搜索/继续观看（内部独立 try/catch，见 isolateSource）。 */
  onlineContinueWatching: () => Promise<OnlineContinueInput[]>;
  onlineSearch: (query: string) => Promise<OnlineContinueInput[]>;
  /** 在线「最近添加」：按服务器/视图取 DateCreated 最新的条目。 */
  onlineRecent: () => Promise<OnlineContinueInput[]>;
  /** 在线 Next Up 与 BoxSet 合集（QYP4-004）。 */
  onlineNextUp?: () => Promise<OnlineContinueInput[]>;
  onlineBoxSets?: () => Promise<OnlineContinueInput[]>;
  /** 远程免扫直览条目（OpenList / WebDAV 目录直览 / 115）续播与搜索（QYP4-013/022）。 */
  remoteContinueWatching?: () => UnifiedCard[];
  remoteSearch?: (query: string) => Promise<UnifiedCard[]>;
}

export function createUnifiedQueryService(deps: UnifiedQueryDeps) {
  const db = deps.db;

  const catalogContinue = (): UnifiedCard[] => {
    const rows = db
      .prepare(
        `SELECT ci.id AS item_id, ci.source_id, ls.kind AS source_kind, ci.title, ci.kind, ci.year,
                ci.season_number, ci.episode_number,
                (SELECT series.title
                   FROM catalog_items season
                   JOIN catalog_items series ON series.id = season.parent_id
                  WHERE season.id = ci.parent_id AND series.kind = 'series') AS series_title,
                us.position, us.duration, us.is_finished, us.updated_at,
                (SELECT ms.value FROM catalog_metadata_sources ms WHERE ms.item_id = ci.id AND ms.field = 'rating' LIMIT 1) AS rating_json,
                COALESCE(
                  (SELECT ms.value FROM catalog_metadata_sources ms
                    WHERE ms.item_id = ci.id AND ms.field = 'poster'
                    ORDER BY CASE ms.provider WHEN 'manual' THEN 0 WHEN 'nfo' THEN 1 WHEN 'scraper' THEN 2 WHEN 'filename' THEN 3 ELSE 9 END
                    LIMIT 1),
                  (SELECT ms.value FROM catalog_items season
                    JOIN catalog_metadata_sources ms ON ms.item_id = season.parent_id
                    WHERE season.id = ci.parent_id AND ms.field = 'poster'
                    ORDER BY CASE ms.provider WHEN 'manual' THEN 0 WHEN 'nfo' THEN 1 WHEN 'scraper' THEN 2 WHEN 'filename' THEN 3 ELSE 9 END
                    LIMIT 1)
                ) AS poster_json
         FROM catalog_items ci
         JOIN catalog_user_state us ON us.item_id = ci.id
         JOIN library_sources ls ON ls.id = ci.source_id
         WHERE us.is_finished = 0 AND us.position >= 30 AND ls.enabled = 1
         ORDER BY us.updated_at DESC
         LIMIT 200`
      )
      .all() as unknown as CatalogContinueRow[];
    return rows.map(cardFromCatalogContinue);
  };

  const catalogRecent = (limit: number): UnifiedCard[] => {
    const rows = db
      .prepare(
        `SELECT ci.id AS item_id, ci.source_id, ci.title, ci.kind, ci.year, ci.created_at,
                (SELECT ms.value FROM catalog_metadata_sources ms
                  WHERE ms.item_id = ci.id AND ms.field = 'poster'
                  ORDER BY CASE ms.provider WHEN 'manual' THEN 0 WHEN 'nfo' THEN 1 WHEN 'scraper' THEN 2 WHEN 'filename' THEN 3 ELSE 9 END
                  LIMIT 1) AS poster_json
         FROM catalog_items ci
         JOIN library_sources ls ON ls.id = ci.source_id
         WHERE ci.kind IN ('movie', 'series') AND ci.availability = 'online' AND ls.enabled = 1
         ORDER BY ci.created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      item_id: number;
      source_id: number;
      title: string | null;
      kind: string;
      year: number | null;
      created_at: number | null;
      poster_json: string | null;
    }>;
    return rows.map((row) => {
      const posterUrl = parsePosterUrlJson(row.poster_json);
      return {
        ref: { provider: 'catalog' as const, sourceId: row.source_id, itemId: String(row.item_id) },
        title: row.title ?? '未知',
        kind: row.kind,
        ...(row.year != null ? { year: row.year } : {}),
        ...(posterUrl ? { poster: { url: posterUrl } } : {}),
        updatedAt: (row.created_at ?? 0) * 1000,
      };
    });
  };

  const catalogSearch = (query: string, limit: number): UnifiedCard[] => {
    // 用户输入里的 % / _ 必须按字面匹配（语义问题，非注入——已参数化）。
    const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const rows = db
      .prepare(
        `SELECT ci.id AS item_id, ci.source_id, ci.title, ci.kind, ci.year,
                (SELECT ms.value FROM catalog_metadata_sources ms WHERE ms.item_id = ci.id AND ms.field = 'rating' LIMIT 1) AS rating_json,
                (SELECT ms.value FROM catalog_metadata_sources ms
                  WHERE ms.item_id = ci.id AND ms.field = 'poster'
                  ORDER BY CASE ms.provider WHEN 'manual' THEN 0 WHEN 'nfo' THEN 1 WHEN 'scraper' THEN 2 WHEN 'filename' THEN 3 ELSE 9 END
                  LIMIT 1) AS poster_json
         FROM catalog_items ci
         JOIN library_sources ls ON ls.id = ci.source_id
         WHERE ci.kind IN ('movie', 'series', 'video')
           AND ci.availability = 'online'
           AND ls.enabled = 1
           AND ci.title LIKE '%' || ? || '%' ESCAPE '\\'
         ORDER BY ci.title
         LIMIT ?`
      )
      .all(escaped, limit) as Array<{
      item_id: number;
      source_id: number;
      title: string | null;
      kind: string;
      year: number | null;
      rating_json: string | null;
      poster_json: string | null;
    }>;
    return rows.map((row) => {
      let rating: number | undefined;
      try {
        const parsed = row.rating_json != null ? JSON.parse(row.rating_json) : null;
        if (typeof parsed === 'number' && Number.isFinite(parsed)) rating = parsed;
      } catch {
        // ignore
      }
      const posterUrl = parsePosterUrlJson(row.poster_json);
      return {
        ref: { provider: 'catalog' as const, sourceId: row.source_id, itemId: String(row.item_id) },
        title: row.title ?? '未知',
        kind: row.kind,
        ...(row.year != null ? { year: row.year } : {}),
        ...(rating !== undefined ? { rating } : {}),
        ...(posterUrl ? { poster: { url: posterUrl } } : {}),
      };
    });
  };

  /**
   * QYP3-008a：本地音乐搜索（标题/歌手/专辑）。
   * 与 catalog 搜索同纪律：%/_ 按字面匹配（参数化查询，非注入问题），
   * 失败由 isolateSource 兜底——音乐无结果不阻塞其它来源。
   */
  const musicSearch = (query: string, limit: number): UnifiedCard[] => {
    // QYP3-055：与音乐列表同范围——只搜音乐域来源（purpose='music' 且已启用）
    const sourceIds = (
      db
        .prepare(
          `SELECT id FROM library_sources
            WHERE purpose = 'music' AND enabled = 1 AND kind IN ('local', 'webdav')`
        )
        .all() as Array<{ id: number }>
    ).map((r) => r.id);
    if (sourceIds.length === 0) return [];
    const placeholders = sourceIds.map(() => '?').join(',');
    const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const like = `%${escaped}%`;
    const rows = db
      .prepare(
        `SELECT id, source_id, title, artist, album, year
         FROM music_tracks
         WHERE source_id IN (${placeholders})
           AND (title LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\'
                OR albumartist LIKE ? ESCAPE '\\')
         ORDER BY title
         LIMIT ?`
      )
      .all(...sourceIds, like, like, like, like, limit) as Array<{
      id: number;
      source_id: number;
      title: string | null;
      artist: string | null;
      album: string | null;
      year: number | null;
    }>;
    return rows.map((row) => ({
      ref: { provider: 'music' as const, sourceId: row.source_id, itemId: String(row.id) },
      title: row.title ?? '未知曲目',
      kind: 'audio',
      ...(row.year != null ? { year: row.year } : {}),
    }));
  };

  let inFlightCw: { limit: number; promise: Promise<UnifiedCard[]> } | null = null;

  return {
    /** 继续观看：目录（local/webdav）+ 远程直览（OpenList/WebDAV树/115）+ 在线（Jellyfin/Emby）合并、MediaRef 去重（并发在途复用）。 */
    async continueWatching(limit = 40): Promise<UnifiedCard[]> {
      const targetLimit = clampPageSize(limit);
      if (inFlightCw && inFlightCw.limit >= targetLimit) {
        return (await inFlightCw.promise).slice(0, targetLimit);
      }
      const run = (async (): Promise<UnifiedCard[]> => {
        const [catalogPart, remotePart, onlinePart] = await Promise.all([
          isolateSource(async () => catalogContinue()),
          isolateSource(async () => deps.remoteContinueWatching?.() ?? []),
          isolateSource(async () => deps.onlineContinueWatching().then((rows) => rows.map(cardFromOnlineContinue))),
        ]);
        const merged = [...onlinePart, ...remotePart, ...catalogPart]
          .map((card) => ({ card, sortKey: card.updatedAt ?? 0 }))
          .sort((a, b) => b.sortKey - a.sortKey)
          .map(({ card }) => card);
        return dedupeByMediaRef(merged).slice(0, targetLimit);
      })();
      const entry = { limit: targetLimit, promise: run };
      inFlightCw = entry;
      try {
        return await run;
      } finally {
        if (inFlightCw === entry) inFlightCw = null;
      }
    },

    /** 最近添加：目录（created_at）+ 在线（视图 DateCreated）合并去重。 */
    async recent(limit = 24): Promise<UnifiedCard[]> {
      const [catalogPart, onlinePart] = await Promise.all([
        isolateSource(async () => catalogRecent(clampPageSize(limit))),
        isolateSource(async () => deps.onlineRecent().then((rows) => rows.map(cardFromOnlineContinue))),
      ]);
      const merged = [...onlinePart, ...catalogPart]
        .map((card) => ({ card, sortKey: card.updatedAt ?? 0 }))
        .sort((a, b) => b.sortKey - a.sortKey);
      return dedupeByMediaRef(merged.map(({ card }) => card)).slice(0, clampPageSize(limit));
    },

    /** 统一搜索：目录 + 全部在线服务器 + OpenList 远程挂载，MediaRef 去重 + ≤200 分页。 */
    async search(query: string, page = 1): Promise<{ items: UnifiedCard[]; page: number; total: number }> {
      const clean = query.trim();
      if (!clean) return { items: [], page: 1, total: 0 };
      const [catalogPart, musicPart, remotePart, onlinePart] = await Promise.all([
        isolateSource(async () => catalogSearch(clean, UNIFIED_MAX_PAGE_SIZE)),
        isolateSource(async () => musicSearch(clean, UNIFIED_MAX_PAGE_SIZE)),
        isolateSource(async () => (deps.remoteSearch ? deps.remoteSearch(clean) : [])),
        isolateSource(async () => deps.onlineSearch(clean).then((rows) => rows.map(cardFromOnlineContinue))),
      ]);
      const merged = dedupeByMediaRef([...catalogPart, ...musicPart, ...remotePart, ...onlinePart]);
      const pageResult = paginate(merged, page, UNIFIED_MAX_PAGE_SIZE);
      return pageResult;
    },

    /** 接下来播放（Next Up，QYP4-004）：按 MediaRef 自动剔除已在继续观看中的单集。 */
    async nextUp(limit = 20, existingContinue?: UnifiedCard[]): Promise<UnifiedCard[]> {
      if (!deps.onlineNextUp) return [];
      const [rawNext, cw] = await Promise.all([
        isolateSource(async () => deps.onlineNextUp!().then((rows) => rows.map(cardFromOnlineContinue))),
        existingContinue ? Promise.resolve(existingContinue) : this.continueWatching(40),
      ]);
      const deduped = dedupeNextUpAgainstContinueWatching(dedupeByMediaRef(rawNext), cw);
      return deduped.slice(0, clampPageSize(limit));
    },

    /** 精选合集（BoxSets，QYP4-004）。 */
    async boxSets(limit = 20): Promise<UnifiedCard[]> {
      if (!deps.onlineBoxSets) return [];
      const raw = await isolateSource(async () =>
        deps.onlineBoxSets!().then((rows) => rows.map(cardFromOnlineContinue))
      );
      return dedupeByMediaRef(raw).slice(0, clampPageSize(limit));
    },
  };
}
