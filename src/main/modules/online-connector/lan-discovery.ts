import dgram from 'node:dgram';
import os from 'node:os';
import axios from 'axios';
import { isPrivateHost, resolveAxiosProxy } from '../security/net-guard';
import type { LanDiscoveredServer } from '../../../shared/types/discovery';
import { detectServer, normalizeServerUrl, type HttpJsonGetFn } from './server-detector';

export const LAN_DISCOVERY_MAX_CONCURRENCY = 24;
const DISCOVERY_PORTS = [8096, 8920, 5244] as const;

export interface LanDiscoveryOptions {
  /** 用户指定的子网前缀（如 "192.168.1"）或优先探测的 URL。 */
  customSubnetPrefix?: string;
  timeoutMs?: number;
  udpWindowMs?: number;
  maxConcurrency?: number;
  /** 测试注入点 */
  createUdpSocket?: () => dgram.Socket;
  httpGet?: HttpJsonGetFn;
  probeUrl?: (url: string, port: number, timeoutMs: number) => Promise<LanDiscoveredServer | null>;
  listLocalSubnets?: () => string[];
}

interface UdpDiscoveryPayload {
  Address?: string;
  Id?: string;
  Name?: string;
  EndpointAddress?: string;
}

function getDefaultLocalSubnets(): string[] {
  const prefixes = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const addr of list ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const parts = addr.address.split('.');
      if (parts.length === 4) {
        prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }
  return [...prefixes];
}

function normalizeSubnetPrefix(input: string | undefined): string | null {
  if (!input) return null;
  const cleaned = input.trim().replace(/\.$/, '');
  const match = cleaned.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.\d{1,3})?$/);
  if (!match) return null;
  const [a, b, c] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (a > 255 || b > 255 || c > 255) return null;
  // 仅允许 RFC1918 私网段，禁止扫公网 IP
  const isPrivate =
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return isPrivate ? `${a}.${b}.${c}` : null;
}

function parseUdpMessage(buf: Buffer, rinfoAddress: string): LanDiscoveredServer | null {
  try {
    const raw = JSON.parse(buf.toString('utf8')) as UdpDiscoveryPayload;
    const rawAddr = raw.Address || raw.EndpointAddress || `http://${rinfoAddress}:8096`;
    const url = normalizeServerUrl(rawAddr);
    if (!url) return null;
    try {
      if (!isPrivateHost(new URL(url).hostname)) return null;
    } catch {
      return null;
    }
    const name = raw.Name?.trim() || '局域网媒体服务器';
    const isEmby = name.toLowerCase().includes('emby');
    return {
      id: raw.Id || url,
      name,
      url,
      serverType: isEmby ? 'emby' : 'jellyfin',
      source: 'udp',
    };
  } catch {
    return null;
  }
}

async function discoverViaUdp(
  windowMs: number,
  createSocket: () => dgram.Socket
): Promise<LanDiscoveredServer[]> {
  const results: LanDiscoveredServer[] = [];
  const socket = createSocket();
  let closed = false;
  const safeClose = (): void => {
    if (closed) return;
    closed = true;
    try {
      socket.close();
    } catch {
      // socket already closed
    }
  };

  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        resolve();
      }, windowMs);

      socket.on('error', () => {
        clearTimeout(timer);
        resolve();
      });

      socket.on('message', (msg, rinfo) => {
        const hit = parseUdpMessage(msg, rinfo.address);
        if (hit) results.push(hit);
      });

      socket.bind(0, () => {
        try {
          socket.setBroadcast(true);
          const jellyfinQuery = Buffer.from('who is JellyfinServer?');
          const embyQuery = Buffer.from('who is EmbyServer?');
          socket.send(jellyfinQuery, 0, jellyfinQuery.length, 7359, '255.255.255.255');
          socket.send(embyQuery, 0, embyQuery.length, 7359, '255.255.255.255');
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  } finally {
    safeClose();
  }

  return results;
}

async function defaultProbeUrl(
  baseUrl: string,
  port: number,
  timeoutMs: number,
  httpGet?: HttpJsonGetFn
): Promise<LanDiscoveredServer | null> {
  if (port === 5244) {
    try {
      const res = await axios.get<{ code?: number; data?: { site_title?: string; version?: string } }>(
        `${baseUrl}/api/public/settings`,
        {
          timeout: timeoutMs,
          proxy: resolveAxiosProxy(baseUrl),
          validateStatus: (s) => s >= 200 && s < 300,
        }
      );
      if (res.data && typeof res.data === 'object' && res.data.code === 200) {
        return {
          id: `openlist:${baseUrl}`,
          name: res.data.data?.site_title || 'OpenList / AList',
          url: baseUrl,
          serverType: 'openlist',
          ...(res.data.data?.version ? { version: res.data.data.version } : {}),
          source: 'probe',
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  try {
    const info = await detectServer(baseUrl, { timeoutMs, httpGet });
    return {
      id: info.serverId || info.normalizedUrl,
      name: info.serverName,
      url: info.normalizedUrl,
      serverType: info.serverType,
      ...(info.version ? { version: info.version } : {}),
      source: 'probe',
    };
  } catch {
    return null;
  }
}

/**
 * 局域网服务器发现（2 秒预算内完成）：
 * 1. UDP 255.255.255.255:7359 广播发现 Jellyfin / Emby，结束时确保关闭 socket；
 * 2. 受控并发（≤24）对目标子网 / 本机 `:8096 / :8920 / :5244` 执行快速端口探测。
 */
export async function discoverLanServers(options: LanDiscoveryOptions = {}): Promise<LanDiscoveredServer[]> {
  const totalBudgetMs = Math.min(options.timeoutMs ?? 1800, 1950);
  const udpWindowMs = Math.min(options.udpWindowMs ?? 450, totalBudgetMs);
  const maxConcurrency = Math.max(1, Math.min(options.maxConcurrency ?? LAN_DISCOVERY_MAX_CONCURRENCY, LAN_DISCOVERY_MAX_CONCURRENCY));
  const createSocket = options.createUdpSocket ?? (() => dgram.createSocket('udp4'));
  const probeUrl =
    options.probeUrl ?? ((url: string, port: number, ms: number) => defaultProbeUrl(url, port, ms, options.httpGet));
  const listSubnets = options.listLocalSubnets ?? getDefaultLocalSubnets;

  const deadline = Date.now() + totalBudgetMs;
  const targets: Array<{ url: string; port: number }> = [];
  const seenTargets = new Set<string>();
  const addTarget = (host: string, port: number, scheme: 'http' | 'https' = 'http'): void => {
    const url = `${scheme}://${host}:${port}`;
    if (seenTargets.has(url)) return;
    seenTargets.add(url);
    targets.push({ url, port });
  };

  for (const host of ['127.0.0.1', 'localhost']) {
    for (const port of DISCOVERY_PORTS) {
      addTarget(host, port, port === 8920 ? 'https' : 'http');
    }
  }

  const customPrefix = normalizeSubnetPrefix(options.customSubnetPrefix);
  const subnets = customPrefix ? [customPrefix] : listSubnets().slice(0, 2);
  // 高频常见局域网后缀优先，紧随其后补扫 1..254（若指定自定义子网则全段扫描，在截止时间前停止）
  const priorityLastOctets = [1, 2, 10, 20, 50, 100, 110, 150, 200, 254];
  for (const prefix of subnets) {
    for (const oct of priorityLastOctets) {
      for (const port of DISCOVERY_PORTS) {
        addTarget(`${prefix}.${oct}`, port, port === 8920 ? 'https' : 'http');
      }
    }
    if (customPrefix) {
      for (let i = 1; i <= 254; i++) {
        if (priorityLastOctets.includes(i)) continue;
        for (const port of DISCOVERY_PORTS) {
          addTarget(`${prefix}.${i}`, port, port === 8920 ? 'https' : 'http');
        }
      }
    }
  }

  const probePromise = (async (): Promise<LanDiscoveredServer[]> => {
    const found: LanDiscoveredServer[] = [];
    let cursor = 0;
    const workerCount = Math.min(maxConcurrency, targets.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const remaining = deadline - Date.now();
        if (remaining <= 60) break;
        const item = targets[cursor++];
        if (!item) break;
        const perTimeout = Math.min(350, remaining);
        const hit = await probeUrl(item.url, item.port, perTimeout);
        if (hit) found.push(hit);
      }
    });
    await Promise.all(workers);
    return found;
  })();

  const [udpHits, probeHits] = await Promise.all([
    discoverViaUdp(udpWindowMs, createSocket),
    probePromise,
  ]);

  const byUrl = new Map<string, LanDiscoveredServer>();
  for (const item of [...udpHits, ...probeHits]) {
    const normKey = item.url.toLowerCase();
    if (!byUrl.has(normKey)) {
      byUrl.set(normKey, item);
    }
  }
  return [...byUrl.values()];
}
