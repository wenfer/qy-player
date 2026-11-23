import { JellyfinClient } from './jellyfin-client';
import { EmbyClient } from './emby-client';

export { JellyfinClient, EmbyClient };
export type * from './jellyfin-client';

/** Main-side client config (QYP2-015): tokens live here, never in shared types. */
export interface OnlineClientConfig {
  type: 'jellyfin' | 'emby';
  baseUrl: string;
  apiKey?: string;
  userId?: string;
}

const CLIENT_CACHE_MAX = 32;
const clientCache = new Map<string, JellyfinClient | EmbyClient>();

export function createClient(server: OnlineClientConfig): JellyfinClient | EmbyClient {
  const key = `${server.type}|${server.baseUrl}|${server.apiKey ?? ''}|${server.userId ?? ''}`;
  const cached = clientCache.get(key);
  if (cached) return cached;

  const client =
    server.type === 'emby'
      ? new EmbyClient(server.baseUrl, server.apiKey, server.userId)
      : new JellyfinClient(server.baseUrl, server.apiKey, server.userId);

  if (clientCache.size >= CLIENT_CACHE_MAX) {
    const oldest = clientCache.keys().next().value;
    if (oldest !== undefined) clientCache.delete(oldest);
  }
  clientCache.set(key, client);
  return client;
}
