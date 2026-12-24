import type { CatalogRepository } from '../catalog/repository';
import type { createClient } from '../online-connector';
import type { EpisodeNavState } from '../player-core';
import { findCatalogItemId } from '../player-core/playback-resolver';
import { resolveServerApiKey, type SecretStore } from '../security/secret-store';
import type { Storage } from '../storage/db';
import { pickNextEpisode, pickPreviousEpisode } from './auto-next';

export interface EpisodeNavTarget {
  provider: 'jellyfin' | 'emby' | 'catalog';
  itemId: string;
  serverId?: number;
  sourceId?: number;
  title?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

export interface OnlineEpisodeEntry {
  itemId: string;
  title?: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export interface AdjacentEpisodeResult {
  isEpisode: boolean;
  target: EpisodeNavTarget | null;
}

export interface OnlineEpisodeQuery {
  provider: 'jellyfin' | 'emby';
  serverId: number;
  seriesId: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export interface OnlineEpisodeApplyParams extends OnlineEpisodeQuery {
  client: Pick<ReturnType<typeof createClient>, 'getItems'>;
  isCurrent: () => boolean;
  player: { updateEpisodeButtons(nav: EpisodeNavState): Promise<void> };
}

export interface OnlineEpisodeServerApplyParams extends Omit<OnlineEpisodeApplyParams, 'client'> {
  storage: Pick<Storage, 'getServers'>;
  secretStore: SecretStore;
  createClient: typeof createClient;
}

const ONLINE_CACHE_TTL_MS = 5 * 60 * 1000;
const ONLINE_CACHE_MAX_ENTRIES = 32;

function cacheKeyOf(provider: 'jellyfin' | 'emby', serverId: number, seriesId: string): string {
  return `${provider}:${serverId}:${seriesId}`;
}

function toOnlineTarget(
  provider: 'jellyfin' | 'emby',
  serverId: number,
  picked: { itemId: number | string; title?: string | null; seasonNumber?: number | null; episodeNumber?: number | null } | null
): EpisodeNavTarget | null {
  if (!picked) return null;
  return {
    provider,
    serverId,
    itemId: String(picked.itemId),
    title: picked.title ?? null,
    seasonNumber: picked.seasonNumber ?? null,
    episodeNumber: picked.episodeNumber ?? null,
  };
}

/**
 * 主进程权威剧集切集导航器：
 * 统一计算并缓存当前播放剧集的上一集 / 下一集目标（本地/WebDAV 扫描库与 Jellyfin/Emby），
 * 避免依赖详情页是否停留或渲染层 provider 是否注册。
 */
export class EpisodeNavigator {
  private current: { isEpisode: boolean; prev: EpisodeNavTarget | null; next: EpisodeNavTarget | null } = {
    isEpisode: false,
    prev: null,
    next: null,
  };

  private readonly onlineCache = new Map<string, { fetchedAt: number; episodes: OnlineEpisodeEntry[] }>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  clear(): void {
    this.current = { isEpisode: false, prev: null, next: null };
  }

  getAdjacent(direction: 'prev' | 'next'): AdjacentEpisodeResult {
    if (!this.current.isEpisode) {
      return { isEpisode: false, target: null };
    }
    return {
      isEpisode: true,
      target: direction === 'prev' ? this.current.prev : this.current.next,
    };
  }

  resolveCatalogEpisode(repo: CatalogRepository, mediaType: string, mediaId: string): EpisodeNavState | null {
    const catalogItemId = findCatalogItemId(repo, mediaType, mediaId);
    if (catalogItemId === null) return null;
    const row = repo.getItem(catalogItemId);
    if (!row || row.kind !== 'episode' || row.parent_id === null) return null;
    const parent = repo.getItem(row.parent_id);
    if (!parent) return null;

    let candidates;
    if (parent.kind === 'season' && parent.parent_id !== null) {
      const seriesChildren = repo.listByParent(parent.parent_id, row.source_id);
      const seasonIds = seriesChildren.filter((c) => c.kind === 'season').map((c) => c.id);
      const seasonEpisodes = seasonIds.length > 0 ? repo.listByParents(seasonIds, row.source_id) : [];
      const directEpisodes = seriesChildren.filter((c) => c.kind === 'episode');
      candidates = [...directEpisodes, ...seasonEpisodes].filter(
        (c) => c.kind === 'episode' && c.availability !== 'missing'
      );
    } else if (parent.kind === 'series' || parent.kind === 'season') {
      candidates = repo
        .listByParent(parent.id, row.source_id)
        .filter((c) => c.kind === 'episode' && c.availability !== 'missing');
    } else {
      return null;
    }

    const likes = candidates.map((ep) => ({
      itemId: ep.id,
      seasonNumber: ep.season_number,
      episodeNumber: ep.episode_number,
      title: ep.title ?? ep.source_key,
    }));
    const prev = pickPreviousEpisode(likes, row.season_number, row.episode_number);
    const next = pickNextEpisode(likes, row.season_number, row.episode_number);

    this.current = {
      isEpisode: true,
      prev: prev
        ? {
            provider: 'catalog',
            sourceId: row.source_id,
            itemId: String(prev.itemId),
            title: prev.title ?? null,
            seasonNumber: prev.seasonNumber ?? null,
            episodeNumber: prev.episodeNumber ?? null,
          }
        : null,
      next: next
        ? {
            provider: 'catalog',
            sourceId: row.source_id,
            itemId: String(next.itemId),
            title: next.title ?? null,
            seasonNumber: next.seasonNumber ?? null,
            episodeNumber: next.episodeNumber ?? null,
          }
        : null,
    };

    return {
      isEpisode: true,
      hasPrev: Boolean(prev),
      hasNext: Boolean(next),
    };
  }

  private readOnlineCache(key: string): OnlineEpisodeEntry[] | null {
    const entry = this.onlineCache.get(key);
    if (!entry) return null;
    if (this.now() - entry.fetchedAt > ONLINE_CACHE_TTL_MS) {
      this.onlineCache.delete(key);
      return null;
    }
    return entry.episodes;
  }

  private writeOnlineCache(key: string, episodes: OnlineEpisodeEntry[]): void {
    if (this.onlineCache.has(key)) {
      this.onlineCache.delete(key);
    } else if (this.onlineCache.size >= ONLINE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.onlineCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.onlineCache.delete(oldestKey);
      }
    }
    this.onlineCache.set(key, { fetchedAt: this.now(), episodes });
  }

  private applyOnlineEpisodes(params: OnlineEpisodeQuery, episodes: OnlineEpisodeEntry[]): EpisodeNavState {
    const prev = pickPreviousEpisode(episodes, params.seasonNumber, params.episodeNumber);
    const next = pickNextEpisode(episodes, params.seasonNumber, params.episodeNumber);
    this.current = {
      isEpisode: true,
      prev: toOnlineTarget(params.provider, params.serverId, prev),
      next: toOnlineTarget(params.provider, params.serverId, next),
    };
    return {
      isEpisode: true,
      hasPrev: Boolean(prev),
      hasNext: Boolean(next),
    };
  }

  resolveOnlineFromCache(params: OnlineEpisodeQuery): EpisodeNavState | null {
    const cached = this.readOnlineCache(cacheKeyOf(params.provider, params.serverId, params.seriesId));
    if (!cached) return null;
    return this.applyOnlineEpisodes(params, cached);
  }

  resolveInitialNav(params: {
    audioChain: boolean;
    mediaContext?: {
      mediaType?: string;
      serverId?: number;
      seriesId?: string;
      seriesName?: string;
      seasonNumber?: number;
      episodeNumber?: number;
    };
    catalogRepo: CatalogRepository;
    catalogLookup: { mediaType: 'local' | 'webdav'; mediaId: string } | null;
    onlineProvider: 'jellyfin' | 'emby' | null;
  }): {
    episodeNav: EpisodeNavState;
    pendingOnlineNav: { provider: 'jellyfin' | 'emby'; serverId: number; seriesId: string } | null;
  } {
    if (params.audioChain) {
      this.clear();
      return { episodeNav: { isEpisode: false }, pendingOnlineNav: null };
    }
    if (params.catalogLookup) {
      const catalogNav = this.resolveCatalogEpisode(
        params.catalogRepo,
        params.catalogLookup.mediaType,
        params.catalogLookup.mediaId
      );
      if (catalogNav) {
        return { episodeNav: catalogNav, pendingOnlineNav: null };
      }
    }
    const ctx = params.mediaContext;
    const isEpisode =
      ctx?.mediaType === 'episode' ||
      Boolean((ctx?.seriesName || ctx?.seriesId) && ctx?.episodeNumber !== undefined);
    if (params.onlineProvider && isEpisode && ctx?.serverId && ctx?.seriesId) {
      const cachedNav = this.resolveOnlineFromCache({
        provider: params.onlineProvider,
        serverId: ctx.serverId,
        seriesId: ctx.seriesId,
        seasonNumber: ctx.seasonNumber ?? null,
        episodeNumber: ctx.episodeNumber ?? null,
      });
      if (cachedNav) {
        return { episodeNav: cachedNav, pendingOnlineNav: null };
      }
      this.clear();
      return {
        episodeNav: { isEpisode: true, hasPrev: false, hasNext: false },
        pendingOnlineNav: {
          provider: params.onlineProvider,
          serverId: ctx.serverId,
          seriesId: ctx.seriesId,
        },
      };
    }
    this.clear();
    return {
      episodeNav: isEpisode ? { isEpisode: true, hasPrev: false, hasNext: false } : { isEpisode: false },
      pendingOnlineNav: null,
    };
  }

  setOnlineEpisodesAndResolve(
    params: OnlineEpisodeQuery & { episodes: OnlineEpisodeEntry[] }
  ): EpisodeNavState {
    const key = cacheKeyOf(params.provider, params.serverId, params.seriesId);
    this.writeOnlineCache(key, params.episodes);
    return this.applyOnlineEpisodes(params, params.episodes);
  }

  async resolveOnlineWithClientAndApply(params: OnlineEpisodeApplyParams): Promise<EpisodeNavState | null> {
    const key = cacheKeyOf(params.provider, params.serverId, params.seriesId);
    const cached = this.readOnlineCache(key);
    if (cached) {
      if (!params.isCurrent()) return null;
      const buttons = this.applyOnlineEpisodes(params, cached);
      await params.player.updateEpisodeButtons(buttons);
      return buttons;
    }

    try {
      const raw = (await params.client.getItems(params.seriesId, {
        includeItemTypes: 'Episode',
        recursive: true,
      })) as Array<{
        Id?: string | number;
        Name?: string;
        ParentIndexNumber?: number | null;
        IndexNumber?: number | null;
      }>;
      const episodes: OnlineEpisodeEntry[] = (Array.isArray(raw) ? raw : [])
        .filter((ep) => ep && ep.Id !== undefined && ep.Id !== null)
        .map((ep) => ({
          itemId: String(ep.Id),
          title: ep.Name ?? null,
          seasonNumber: ep.ParentIndexNumber ?? null,
          episodeNumber: ep.IndexNumber ?? null,
        }));
      this.writeOnlineCache(key, episodes);
      if (!params.isCurrent()) return null;
      const buttons = this.applyOnlineEpisodes(params, episodes);
      await params.player.updateEpisodeButtons(buttons);
      return buttons;
    } catch {
      // 在线拉取剧集列表失败不阻塞播放（离线/权限受限时维持当前状态）
      return null;
    }
  }

  async resolveOnlineForServerAndApply(params: OnlineEpisodeServerApplyParams): Promise<EpisodeNavState | null> {
    try {
      const server = params.storage
        .getServers()
        .find(
          (s) => s.is_active && s.id === params.serverId && s.type === params.provider && s.user_id
        );
      if (!server || !server.user_id) return null;
      const apiKey = resolveServerApiKey(server, params.secretStore);
      if (!apiKey) return null;
      const client = params.createClient({
        type: params.provider,
        baseUrl: server.base_url,
        apiKey,
        userId: server.user_id,
      });
      return await this.resolveOnlineWithClientAndApply({
        client,
        provider: params.provider,
        serverId: params.serverId,
        seriesId: params.seriesId,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        isCurrent: params.isCurrent,
        player: params.player,
      });
    } catch {
      // 在线导航解析异常不阻塞播放
      return null;
    }
  }
}
