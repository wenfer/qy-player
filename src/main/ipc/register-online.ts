import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok, type ServerConfig } from '../../shared/types';
import type { Storage } from '../modules/storage/db';
import type { CatalogRepository } from '../modules/catalog/repository';
import type { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import {
  MEDIA_SERVER_NAMESPACE,
  resolveServerApiKey,
  sanitizeServerForRenderer,
  type SecretStore,
} from '../modules/security/secret-store';
import { bindServerById } from '../modules/player-core/playback-resolver';
import { createClient } from '../modules/online-connector';
import type { JellyfinLibrary } from '../modules/online-connector/jellyfin-client';
import { detectServer } from '../modules/online-connector/server-detector';
import { discoverLanServers } from '../modules/online-connector/lan-discovery';
import { pingActiveSources } from '../modules/online-connector/server-ping';

export interface ActiveServer {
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
 * API keys come from SecretStore; the plaintext column is legacy only.
 */
export function getActiveServerClients(
  storage: Storage,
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

export function describeNetworkError(e: unknown): string {
  const errObj = e as { code?: string; message?: string };
  const code = errObj?.code || '';
  const msg = errObj?.message || '';
  if (code === 'ECONNREFUSED') return '连接被拒绝，请确认服务器地址和端口';
  if (code === 'ETIMEDOUT' || msg.includes('timeout')) return '连接超时，请检查网络';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析地址，请检查服务器地址';
  if (code === 'ECONNRESET' || msg.toLowerCase().includes('aborted') || msg.includes('socket hang up')) {
    return '连接被中断或重置，请重试';
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达，请检查 IP 地址';
  if (
    code === 'CERT_HAS_EXPIRED' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  ) {
    return 'TLS 证书校验失败，请检查 HTTPS 证书或域名配置';
  }
  if (msg.includes('protocol mismatch')) {
    return '代理协议不兼容，请检查系统 HTTP/SOCKS 代理配置';
  }
  return msg ? `连接失败: ${msg}` : '无法连接到服务器';
}

/** 将认证请求的异常转换为可读的中文错误提示。 */
export function describeAuthError(authErr: unknown): string {
  const status = (authErr as { response?: { status?: number; data?: unknown } })?.response?.status;
  if (status === 401) {
    return '用户名或密码错误';
  }
  if (status === 400) {
    return `认证请求被拒绝 (HTTP 400)，服务器返回: ${(authErr as { response?: { data?: string } })?.response?.data || '无详情'}`;
  }
  if (typeof status === 'number') {
    return `认证失败 (HTTP ${status})，请检查服务器地址或类型`;
  }
  return describeNetworkError(authErr);
}

export interface RegisterOnlineDeps {
  db: Database.Database;
  storage: Storage;
  secretStore: SecretStore;
  catalogRepo: CatalogRepository;
  qosMetrics: QosMetricsCollector;
}

/** 注册 Jellyfin/Emby 服务器配置管理、测速与在线媒体查询/已看标记 IPC 处理器。 */
export function registerOnlineHandlers(deps: RegisterOnlineDeps): void {
  const { db, storage, secretStore, catalogRepo, qosMetrics } = deps;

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

  ipcMain.handle(IPC_CHANNELS.SETTINGS.GET_SERVERS, () => {
    return storage.getServers().map((server) => sanitizeServerForRenderer(server, secretStore));
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.SECRETS_PERSISTENT, () => secretStore.isPersistent());

  ipcMain.handle(IPC_CHANNELS.SETTINGS.SAVE_SERVER, async (_event, server: ServerConfig & { password?: string }) => {
    const baseUrl = typeof server.baseUrl === 'string' ? server.baseUrl.trim() : server.baseUrl;
    let userId = server.userId;
    let freshToken: string | undefined;
    if (server.password) {
      if (!server.username) throw new Error('保存需要用户名');
      const client = createClient({
        type: server.type,
        baseUrl,
      });
      try {
        const auth = await client.authenticate(server.username, server.password);
        userId = auth.userId;
        freshToken = auth.accessToken;
      } catch (authErr) {
        console.error('[SERVER-SAVE] 认证失败:', authErr);
        throw new Error(describeAuthError(authErr));
      }
    }
    const id = storage.saveServer({
      id: server.id,
      type: server.type,
      name: server.name ?? '',
      baseUrl,
      username: server.username,
      userId,
      isActive: server.isActive,
    });
    if (freshToken) {
      secretStore.setSecret(MEDIA_SERVER_NAMESPACE, String(id), freshToken);
    }
    return id;
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.DELETE_SERVER, (_event, rawId: unknown) => {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('无效的服务器 ID');
    }
    try {
      secretStore.deleteSecret(MEDIA_SERVER_NAMESPACE, String(id));
    } catch {
      // 凭据可能不存在，不阻塞删库
    }
    serverViewsCache.delete(id);
    for (const key of serverItemsCache.keys()) {
      if (key.startsWith(`${id}:`)) {
        serverItemsCache.delete(key);
      }
    }
    storage.deleteServer(id);
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS.TEST_SERVER, async (_event, server: ServerConfig & { password?: string }) => {
    try {
      const client = createClient(server);
      await client.discover();
      if (server.username && server.password) {
        try {
          await client.authenticate(server.username, server.password);
          return { ok: true };
        } catch (authErr) {
          console.error('[SERVER-TEST] 认证失败:', authErr);
          return { ok: false, error: describeAuthError(authErr) };
        }
      }
      return { ok: true };
    } catch (e) {
      console.error('[SERVER-TEST] 连接失败:', e);
      return { ok: false, error: describeNetworkError(e) };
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
        } catch (e) {
          console.error(`[GET-LIBRARIES] 服务器 ${serverConfig.name} 获取失败:`, e);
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
            error: describeNetworkError(e),
          };
        }
      })
    );
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE.GET_ITEMS, async (_event, parentId: string, options?: unknown, serverId?: number) => {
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
      } catch (e) {
        console.error(`[GET-ITEMS] 服务器 ${config.name} 获取失败:`, e);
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
      } catch (e) {
        console.error(`[GET-ITEM-DETAILS] 服务器 ${config.name} 获取详情失败:`, e);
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
}
