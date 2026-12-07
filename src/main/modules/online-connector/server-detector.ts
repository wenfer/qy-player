import axios from 'axios';
import { createHttpsAgentPair, pickHttpsAgent, resolveAxiosProxy } from '../security/net-guard';
import type { DetectedServerInfo } from '../../../shared/types/discovery';

const detectorHttpsAgents = createHttpsAgentPair({ keepAlive: false });

export interface PublicSystemInfoLike {
  Id?: string;
  ServerName?: string;
  ProductName?: string;
  Version?: string;
}

const DEFAULT_TIMEOUT_MS = 3000;

/**
 * 规范化用户输入的服务器地址（补全 http://、去尾斜杠并校验 HTTP/HTTPS）。
 * 若输入为纯 host / IP:port 也能正常补全为可用基地址。
 */
export function normalizeServerUrl(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname) return null;
  // 去掉末尾多余斜杠（保留子路径，如 http://host:8096/jellyfin）
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

/**
 * 根据服务端返回的 ProductName / ServerName / Version 推断 Jellyfin 或 Emby。
 * Emby 版本号通常在 3.x / 4.x；Jellyfin 从 10.x 起步。
 */
export function determineServerType(
  info: PublicSystemInfoLike,
  fromEmbyPrefix = false
): 'jellyfin' | 'emby' {
  const product = (info.ProductName ?? '').toLowerCase();
  const server = (info.ServerName ?? '').toLowerCase();
  if (product.includes('yijie') || server.includes('yijie')) return 'jellyfin';
  if (product.includes('emby') || server.includes('emby')) return 'emby';
  if (product.includes('jellyfin') || server.includes('jellyfin')) return 'jellyfin';
  const major = Number.parseInt((info.Version ?? '').split('.')[0] ?? '', 10);
  if (Number.isFinite(major) && major > 0 && major < 10) return 'emby';
  if (fromEmbyPrefix) return 'emby';
  return 'jellyfin';
}

export type HttpJsonGetFn = (
  url: string,
  timeoutMs: number
) => Promise<PublicSystemInfoLike | null>;

async function defaultHttpJsonGet(url: string, timeoutMs: number): Promise<PublicSystemInfoLike | null> {
  try {
    const res = await axios.get<PublicSystemInfoLike>(url, {
      timeout: timeoutMs,
      httpsAgent: pickHttpsAgent(url, detectorHttpsAgents),
      proxy: resolveAxiosProxy(url),
      headers: { Accept: 'application/json' },
      validateStatus: (status) => status >= 200 && status < 300,
    });
    if (res.data && typeof res.data === 'object' && (res.data.Id || res.data.ServerName || res.data.ProductName)) {
      return res.data;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 并发探测 `/System/Info/Public` 与 `/emby/System/Info/Public`，
 * 自动识别服务端类型（Jellyfin / Emby）、回填服务器名称与规范化 URL。
 */
export async function detectServer(
  rawUrl: string,
  options: { timeoutMs?: number; httpGet?: HttpJsonGetFn } = {}
): Promise<DetectedServerInfo> {
  const normalizedUrl = normalizeServerUrl(rawUrl);
  if (!normalizedUrl) {
    throw new Error('请输入有效的服务器地址');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const httpGet = options.httpGet ?? defaultHttpJsonGet;
  const hasEmbyPath = /\/emby$/i.test(normalizedUrl);
  const baseUrl = hasEmbyPath ? normalizedUrl.replace(/\/emby$/i, '') : normalizedUrl;

  const probeRoot = async (): Promise<DetectedServerInfo | null> => {
    const info = await httpGet(`${baseUrl}/System/Info/Public`, timeoutMs);
    if (!info) return null;
    const serverType = determineServerType(info, hasEmbyPath);
    return {
      serverType,
      serverName: info.ServerName || (serverType === 'emby' ? 'Emby Server' : 'Jellyfin Server'),
      normalizedUrl: baseUrl,
      ...(info.Version ? { version: info.Version } : {}),
      ...(info.Id ? { serverId: info.Id } : {}),
    };
  };

  const probeEmbyPrefix = async (): Promise<DetectedServerInfo | null> => {
    const info = await httpGet(`${baseUrl}/emby/System/Info/Public`, timeoutMs);
    if (!info) return null;
    const serverType = determineServerType(info, true);
    return {
      serverType,
      serverName: info.ServerName || 'Emby Server',
      normalizedUrl: baseUrl,
      ...(info.Version ? { version: info.Version } : {}),
      ...(info.Id ? { serverId: info.Id } : {}),
    };
  };

  const [rootRes, embyRes] = await Promise.all([probeRoot(), probeEmbyPrefix()]);
  // 若用户输入里明确带 /emby 或仅 /emby/System/Info/Public 响应，则以它为准
  if (hasEmbyPath && embyRes) return embyRes;
  if (rootRes) return rootRes;
  if (embyRes) return embyRes;

  throw new Error('无法识别该地址，未检测到 Jellyfin 或 Emby 服务');
}
