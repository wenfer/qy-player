import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * 判断目标主机是否属于局域网 / 本机私有地址。
 * 用于决定是否跳过系统代理及是否允许自签名 TLS 证书。
 */
export function isPrivateHost(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean) return false;
  if (
    clean === 'localhost' ||
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean.endsWith('.local') ||
    clean.endsWith('.lan')
  ) {
    return true;
  }
  const ipVer = isIP(clean);
  if (ipVer === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (ipVer === 6) {
    if (clean === '::1' || /^fe[89ab][0-9a-f]:/i.test(clean) || /^f[cd][0-9a-f]{2}:/i.test(clean)) {
      return true;
    }
    const mapped = clean.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) return isPrivateHost(mapped[1]);
  }
  return false;
}

export interface HttpsAgentPair {
  lanAgent: https.Agent;
  strictAgent: https.Agent;
}

export function createHttpsAgentPair(
  opts: Omit<https.AgentOptions, 'rejectUnauthorized'> = {}
): HttpsAgentPair {
  return {
    lanAgent: new https.Agent({ ...opts, rejectUnauthorized: false }),
    strictAgent: new https.Agent({ ...opts, rejectUnauthorized: true }),
  };
}

/** 私有局域网允许自签证书，公网域名强制校验 TLS 证书。 */
export function pickHttpsAgent(urlOrHost: string, pair: HttpsAgentPair): https.Agent {
  let host = urlOrHost;
  try {
    if (urlOrHost.includes('://')) {
      host = new URL(urlOrHost).hostname;
    }
  } catch {
    return pair.strictAgent;
  }
  return isPrivateHost(host) ? pair.lanAgent : pair.strictAgent;
}

function getProxyEnvForProtocol(protocol: string, env: NodeJS.ProcessEnv): string {
  if (protocol === 'https:') {
    return (env.HTTPS_PROXY || env.https_proxy || '').trim();
  }
  if (protocol === 'http:') {
    return (env.HTTP_PROXY || env.http_proxy || '').trim();
  }
  return '';
}

function matchesNoProxy(hostname: string, env: NodeJS.ProcessEnv): boolean {
  const raw = (env.NO_PROXY || env.no_proxy || '').trim();
  if (!raw) return false;
  const host = stripIpv6Brackets(hostname.toLowerCase());
  for (const entry of raw.split(',')) {
    const token = entry.trim().toLowerCase().replace(/:\d+$/, '');
    if (!token) continue;
    if (token === '*') return true;
    const cleanToken = token.startsWith('.') ? token.slice(1) : token;
    if (!cleanToken) continue;
    if (host === cleanToken || host.endsWith(`.${cleanToken}`)) {
      return true;
    }
  }
  return false;
}

/**
 * 为 axios 决定 `proxy` 选项：
 * - 私网地址直连 (`false`)
 * - 命中 NO_PROXY 直连 (`false`)
 * - 环境变量是 axios 不支持的 socks*:// 等非 HTTP(S) 代理或无效代理时返回 `false`，
 *   避免 follow-redirects 抛出 AssertionError("protocol mismatch")
 * - 其余情况返回 `undefined` 以沿用系统 HTTP/HTTPS 代理或直连
 */
export function resolveAxiosProxy(
  targetUrl: string,
  env: NodeJS.ProcessEnv = process.env
): false | undefined {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return undefined;
  }
  if (isPrivateHost(parsed.hostname)) {
    return false;
  }
  const proxyRaw = getProxyEnvForProtocol(parsed.protocol, env);
  if (!proxyRaw) {
    return undefined;
  }
  if (matchesNoProxy(parsed.hostname, env)) {
    return false;
  }
  const schemeMatch = proxyRaw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (!schemeMatch) {
    return false;
  }
  const scheme = `${schemeMatch[1].toLowerCase()}:`;
  if (scheme === 'http:' || scheme === 'https:') {
    return undefined;
  }
  return false;
}

const PROXY_ENV_KEYS = [
  'http_proxy',
  'HTTP_PROXY',
  'https_proxy',
  'HTTPS_PROXY',
  'all_proxy',
  'ALL_PROXY',
] as const;

/**
 * 清理 mpv / ffmpeg 无法识别的 socks*:// 代理环境变量，避免公网 HTTPS 直链断流。
 * 保留合法的 http:// / https:// 代理与其他环境变量。
 */
export function sanitizeMpvProxyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const key of PROXY_ENV_KEYS) {
    const val = next[key];
    if (typeof val === 'string' && /^\s*socks[45a-z]*:\/\//i.test(val)) {
      delete next[key];
    }
  }
  return next;
}

const FORBIDDEN_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost']);

function stripIpv6Brackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function extractMappedIpv4(ipv6: string): string | null {
  const lower = ipv6.toLowerCase();
  const dotted = lower.match(/^(?:(?:0{1,4}:){5}|::)ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^(?:(?:0{1,4}:){5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

/** 校验 IPv4 / IPv6 是否属于回环、私有局域网、链路本地、CGNAT 或保留网段（防 SSRF）。 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = stripIpv6Brackets(ip.trim()).toLowerCase();
  const ver = isIP(normalized);
  if (ver === 4) {
    const parts = normalized.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    const mapped = extractMappedIpv4(normalized);
    if (mapped) return isPrivateOrReservedIp(mapped);
    if (normalized === '::1' || normalized === '::' || /^0{1,4}(?::0{1,4}){6}:0{0,3}[01]$/.test(normalized)) {
      return true;
    }
    if (/^fe[89ab][0-9a-f]:/i.test(normalized) || /^f[cd][0-9a-f]{2}:/i.test(normalized) || /^ff/i.test(normalized)) {
      return true;
    }
    return false;
  }
  return true;
}

/** 拦截所有非公网 HTTP(S) 目标，禁止在线音源或下载器探测内网设备与本地服务。 */
export async function resolveSafePublicTarget(
  rawUrl: string,
  resolveDns: (hostname: string) => Promise<Array<{ address: string }>> = (h) =>
    dnsLookup(h, { all: true })
): Promise<{ url: URL; pinnedAddress?: string; pinnedFamily?: 4 | 6 }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('在线音源请求地址无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅允许 http:// 或 https:// 公网请求');
  }
  const host = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (!host || FORBIDDEN_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('禁止访问本机或内网域名');
  }
  const ipVer = isIP(host);
  if (ipVer) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('禁止访问内网或回环 IP');
    }
    return { url: parsed, pinnedAddress: host, pinnedFamily: ipVer as 4 | 6 };
  }
  const resolved = await resolveDns(host);
  if (resolved.length === 0) {
    throw new Error('域名解析为空');
  }
  for (const item of resolved) {
    if (isPrivateOrReservedIp(item.address)) {
      throw new Error('禁止访问解析到内网 IP 的地址');
    }
  }
  const first = resolved[0].address;
  const firstVer = isIP(stripIpv6Brackets(first));
  return {
    url: parsed,
    pinnedAddress: stripIpv6Brackets(first),
    pinnedFamily: firstVer === 6 ? 6 : 4,
  };
}

export async function assertSafePublicHttpUrl(
  rawUrl: string,
  resolveDns: (hostname: string) => Promise<Array<{ address: string }>> = (h) =>
    dnsLookup(h, { all: true })
): Promise<URL> {
  const { url } = await resolveSafePublicTarget(rawUrl, resolveDns);
  return url;
}
