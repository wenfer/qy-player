import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { isRemoteTreeProvider } from '../../shared/source-capabilities';
import { err, ok } from '../../shared/types';
import type { Storage } from '../modules/storage/db';
import type { SecretStore } from '../modules/security/secret-store';
import type { JellyfinItem } from '../modules/online-connector/jellyfin-client';
import type { registerRemoteMountsHandlers } from './register-remote-mounts';
import { getActiveServerClients } from './register-online';
import { searchOpenListMounts } from '../modules/remote-mounts/tree-service';
import {
  createUnifiedQueryService,
  type OnlineContinueInput,
} from '../modules/catalog/unified-query';

export interface RegisterUnifiedDeps {
  db: Database.Database;
  storage: Storage;
  secretStore: SecretStore;
  remoteMountStore: ReturnType<typeof registerRemoteMountsHandlers>;
}

function mapOnlineItem(
  provider: 'jellyfin' | 'emby',
  serverId: number,
  item: JellyfinItem,
  opts?: {
    kindOverride?: string;
    includePlaybackTicks?: boolean;
    updatedAt?: number;
    includeEpisodeMeta?: boolean;
  }
): OnlineContinueInput {
  const primaryTag = item.ImageTags?.Primary || item.PrimaryImageTag;
  const imageItemId =
    !item.ImageTags?.Primary && item.PrimaryImageItemId ? item.PrimaryImageItemId : undefined;
  return {
    provider,
    serverId,
    itemId: item.Id,
    title: item.Name,
    kind: opts?.kindOverride ?? item.Type,
    year: item.ProductionYear,
    rating: item.CommunityRating,
    ...(opts?.includePlaybackTicks
      ? {
          positionTicks: item.UserData?.PlaybackPositionTicks,
          runtimeTicks: item.RunTimeTicks,
        }
      : {}),
    primaryTag,
    ...(imageItemId ? { imageItemId } : {}),
    ...(opts?.updatedAt !== undefined ? { updatedAt: opts.updatedAt } : {}),
    ...(opts?.includeEpisodeMeta
      ? {
          seriesName: item.SeriesName,
          seasonNumber: item.ParentIndexNumber,
          episodeNumber: item.IndexNumber,
        }
      : {}),
  };
}

/** 注册统一跨来源首页/搜索 IPC 处理器（Continue Watching / Recent / Search / Next Up / BoxSets）。 */
export function registerUnifiedHandlers(deps: RegisterUnifiedDeps): void {
  const { db, storage, secretStore, remoteMountStore } = deps;

  const queryServers = async (
    label: string,
    fetchForClient: (
      provider: 'jellyfin' | 'emby',
      serverId: number,
      client: ReturnType<typeof getActiveServerClients>[number]['client']
    ) => Promise<OnlineContinueInput[]>
  ): Promise<OnlineContinueInput[]> => {
    const clients = getActiveServerClients(storage, secretStore);
    const settled = await Promise.allSettled(
      clients.map(({ config, client }) =>
        fetchForClient(config.type as 'jellyfin' | 'emby', config.id, client)
      )
    );
    const rows: OnlineContinueInput[] = [];
    settled.forEach((res, idx) => {
      if (res.status === 'fulfilled') rows.push(...res.value);
      else {
        console.error(
          `[UNIFIED] 服务器 ${clients[idx].config.name} ${label}失败:`,
          res.reason instanceof Error ? res.reason.message : res.reason
        );
      }
    });
    return rows;
  };

  const unified = createUnifiedQueryService({
    db,
    remoteContinueWatching: () => {
      const enabledMounts = new Set(
        remoteMountStore.list().filter((m) => m.enabled).map((m) => m.id)
      );
      const historyRows = storage.getWatchHistory(60);
      return historyRows
        .filter((row) => {
          if (
            row.media_type !== 'openlist' &&
            row.media_type !== 'webdav-tree' &&
            row.media_type !== '115'
          ) {
            return false;
          }
          if (!row.position || row.position < 30) return false;
          if (row.duration && row.duration > 0 && row.position / row.duration > 0.9) return false;
          if (isRemoteTreeProvider(row.media_type)) {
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
    onlineContinueWatching: () =>
      queryServers('继续观看', async (provider, serverId, client) => {
        const items = await client.getContinueWatching();
        return items.map((item) =>
          mapOnlineItem(provider, serverId, item, {
            includePlaybackTicks: true,
            includeEpisodeMeta: true,
            updatedAt: item.UserData?.LastPlayedDate
              ? Date.parse(item.UserData.LastPlayedDate) || 0
              : 0,
          })
        );
      }),
    onlineSearch: (query: string) =>
      queryServers('搜索', async (provider, serverId, client) => {
        const items = await client.getItems(undefined, {
          searchTerm: query,
          includeItemTypes: 'Movie,Series,Episode',
          recursive: true,
          limit: 100,
        });
        return items.map((item) =>
          mapOnlineItem(provider, serverId, item, { includeEpisodeMeta: true })
        );
      }),
    onlineRecent: () =>
      queryServers('最近添加', async (provider, serverId, client) => {
        const items = await client.getItems(undefined, {
          sortBy: 'DateCreated',
          sortOrder: 'Descending',
          includeItemTypes: 'Movie,Series',
          recursive: true,
          limit: 50,
        });
        return items.map((item) =>
          mapOnlineItem(provider, serverId, item, {
            updatedAt: item.DateCreated ? Date.parse(item.DateCreated) || 0 : 0,
          })
        );
      }),
    onlineNextUp: () =>
      queryServers('Next Up', async (provider, serverId, client) => {
        const items = await client.getNextUp(20);
        return items.map((item) =>
          mapOnlineItem(provider, serverId, item, { includeEpisodeMeta: true })
        );
      }),
    onlineBoxSets: () =>
      queryServers('合集', async (provider, serverId, client) => {
        const items = await client.getBoxSets(20);
        return items.map((item) =>
          mapOnlineItem(provider, serverId, item, {
            kindOverride: item.Type || 'BoxSet',
            updatedAt: item.DateCreated ? Date.parse(item.DateCreated) || 0 : 0,
          })
        );
      }),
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
}
