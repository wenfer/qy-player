/**
 * qy-stream 代理协议（QYP3-037）。
 *
 * 服务器（Jellyfin/Emby）与 WebDAV 的音频直链需要认证，而渲染层的 `<audio>`
 * 既无法注入请求头，跨源媒体经 `createMediaElementSource` 还会因非 CORS-clean
 * 输出静音——所以音频必须经主进程代理，才能在内置引擎（Web Audio）里拿到真
 * 频谱/真波形/均衡器。
 *
 * 形态：渲染层只拿到 `qy-stream://audio/<opaqueId>`，目标 URL 与认证头存在
 * `StreamRouteCache` 里，永不跨 IPC。一个 `<audio>` 播放一首歌会发多次 Range
 * 请求（起播 + 每次 seek），所以路由是**可重复读取**的。
 *
 * 为什么不用 axios / Electron net：它们会透明解压并改写 `Content-Length`，
 * 而字节代理必须逐字节一致 —— 这里用裸 `node:http(s)`，并向上游声明
 * `Accept-Encoding: identity`、向下游不透传 `content-encoding`。
 *
 * 与 `qy-file://` 的关系：`qy-file` 用 `registerFileProtocol` 注册（只接受文件
 * 路径），且其 `audio/` 分支的安全语义是「只服务 local 包含校验内的文件」——
 * 服务器/WebDAV 永不在那里解析。新 scheme 保持这条边界清晰。
 */

import { protocol } from 'electron';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { StreamRouteCache } from '../security/stream-route-cache';
import { createHttpsAgentPair, pickHttpsAgent, resolveSafePublicTarget } from '../security/net-guard';

const streamHttpAgent = new HttpAgent({ keepAlive: true, maxSockets: 8 });
const streamHttpsAgents = createHttpsAgentPair({ keepAlive: true, maxSockets: 8 });
const UPSTREAM_HEADER_TIMEOUT_MS = 20_000;

const CROSS_ORIGIN_SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'x-emby-token',
  'x-emby-authorization',
  'x-mediabrowser-token',
]);

function stripCrossOriginHeaders(headers: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!CROSS_ORIGIN_SENSITIVE_HEADERS.has(k.toLowerCase())) {
      next[k] = v;
    }
  }
  return next;
}

export const STREAM_SCHEME = 'qy-stream';
const HOST_SEGMENT = 'audio';
const ASSET_HOST_SEGMENT = 'asset';

/** 渲染层可见的播放 URL；id 由主进程 randomUUID 生成，不可猜测。 */
export function buildStreamUrl(routeId: string): string {
  return `${STREAM_SCHEME}://${HOST_SEGMENT}/${routeId}`;
}

/** 渲染层可见的静态资源代理 URL（封面 / Trickplay 雪碧图），走独立路由池避免挤掉音频流。 */
export function buildAssetStreamUrl(routeId: string): string {
  return `${STREAM_SCHEME}://${ASSET_HOST_SEGMENT}/${routeId}`;
}

/**
 * 手工切片而非 `new URL()`：standard scheme 会把第二段当 host，路径段的
 * 编码处理在 Electron 各版本间有差异（沿用 qy-file 的做法最稳）。
 */
export function parseStreamRoute(rawUrl: string): { kind: 'audio' | 'asset'; id: string } | null {
  if (typeof rawUrl !== 'string') return null;
  for (const kind of [HOST_SEGMENT, ASSET_HOST_SEGMENT] as const) {
    const prefix = `${STREAM_SCHEME}://${kind}/`;
    if (rawUrl.startsWith(prefix)) {
      const id = rawUrl.slice(prefix.length);
      if (!id || id.includes('/') || id.includes('?') || id.includes('#')) return null;
      return { kind, id };
    }
  }
  return null;
}

export function parseStreamUrl(rawUrl: string): string | null {
  const parsed = parseStreamRoute(rawUrl);
  return parsed?.kind === 'audio' ? parsed.id : null;
}

/** 下游透传的上游响应头白名单（Range/缓存相关，其余一律丢弃）。 */
const RESPONSE_HEADER_WHITELIST = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'cache-control',
  'last-modified',
  'etag',
];

/** HTTP 头名大小写不敏感（Electron 通常已小写，但不做假设）。 */
function headerOf(headers: Record<string, string>, name: string): string | undefined {
  if (headers[name] !== undefined) return headers[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

function pickResponseHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const name of RESPONSE_HEADER_WHITELIST) {
    const value = headers[name];
    // content-encoding / transfer-encoding / connection / set-cookie 有意不转发：
    // 前者会与未解压的字节数矛盾，后者属于上游会话管理。
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export type StreamProtocolCallback = (
  response: ProtocolResponseLike | NodeJS.ReadableStream
) => void;
type ProtocolResponseLike = {
  error?: number;
  statusCode?: number;
  headers?: Record<string, string | string[]>;
  data?: NodeJS.ReadableStream;
};

export interface StreamProtocolRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}

export type StreamProtocolHandler = (
  request: StreamProtocolRequest,
  callback: StreamProtocolCallback
) => void;

export interface StreamProtocolDeps {
  routes: StreamRouteCache;
  assetRoutes?: StreamRouteCache;
}

/**
 * 协议处理器（独立可测）：解析路由 → 裸 http(s) 转发 → 原样回传状态码与
 * Range 相关头。任何失败都返回 error 而不是「200 + 错误正文」——后者会被
 * Chromium 当成损坏媒体。
 */
const MAX_STREAM_REDIRECTS = 5;

export function createStreamProtocolHandler(deps: StreamProtocolDeps): StreamProtocolHandler {
  return (request, callback) => {
    const parsed = parseStreamRoute(request.url);
    const cache = parsed?.kind === 'asset' ? (deps.assetRoutes ?? deps.routes) : deps.routes;
    const route = parsed ? cache.get(parsed.id) : undefined;
    if (!route) {
      // 不区分「不存在」与「已过期」：不给探测者任何信息
      callback({ error: -6 }); // net::ERR_FILE_NOT_FOUND
      return;
    }

    let initialTarget: URL;
    try {
      initialTarget = new URL(route.url);
    } catch {
      callback({ error: -2 }); // net::ERR_FAILED
      return;
    }
    if (initialTarget.protocol !== 'http:' && initialTarget.protocol !== 'https:') {
      callback({ error: -2 });
      return;
    }

    const baseHeaders: Record<string, string> = {
      ...route.headers,
      // 字节代理必须拿未压缩正文，否则 Content-Length 与实体不再一致
      'accept-encoding': 'identity',
    };
    if (!headerOf(baseHeaders, 'user-agent')) {
      baseHeaders['user-agent'] =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    }
    const range = headerOf(request.headers ?? {}, 'range');
    if (range) baseHeaders.range = range;
    const accept = headerOf(request.headers ?? {}, 'accept');
    if (accept) baseHeaders.accept = accept;
    const ifRange = headerOf(request.headers ?? {}, 'if-range');
    if (ifRange) baseHeaders['if-range'] = ifRange;

    let responded = false;

    const sendUpstream = (target: URL, headers: Record<string, string>, redirectCount: number): void => {
      void (async () => {
        let pinnedLookup:
          | ((
              hostname: string,
              opts: unknown,
              cb: (err: Error | null, address: unknown, family?: number) => void
            ) => void)
          | undefined;
        if (route.publicOnly) {
          try {
            const safe = await resolveSafePublicTarget(target.toString());
            const cleanHost = target.hostname.replace(/^\[|\]$/g, '');
            if (safe.pinnedAddress && !isIP(cleanHost)) {
              const addr = safe.pinnedAddress;
              const fam = safe.pinnedFamily ?? 4;
              pinnedLookup = (_h, opts, cb) => {
                const wantAll = Boolean(opts && typeof opts === 'object' && (opts as { all?: boolean }).all);
                if (wantAll) {
                  cb(null, [{ address: addr, family: fam }]);
                } else {
                  cb(null, addr, fam);
                }
              };
            }
          } catch {
            if (!responded) {
              responded = true;
              callback({ error: -2 });
            }
            return;
          }
        }

        const isHttps = target.protocol === 'https:';
        const send = isHttps ? httpsRequest : httpRequest;
        const upstream = send(target, {
          method: request.method === 'HEAD' ? 'HEAD' : 'GET',
          headers,
          agent: isHttps ? pickHttpsAgent(target.toString(), streamHttpsAgents) : streamHttpAgent,
          ...(pinnedLookup ? { lookup: pinnedLookup as never } : {}),
        });

        const headerTimer = setTimeout(() => {
          upstream.destroy(new Error('stream upstream response header timeout'));
        }, UPSTREAM_HEADER_TIMEOUT_MS);
        headerTimer.unref?.();

        upstream.on('response', (res: IncomingMessage) => {
          clearTimeout(headerTimer);
          const status = res.statusCode ?? 200;
          const location = res.headers.location;
          if ([301, 302, 303, 307, 308].includes(status) && location && redirectCount < MAX_STREAM_REDIRECTS) {
            res.resume();
            let nextTarget: URL;
            try {
              nextTarget = new URL(location, target);
            } catch {
              if (!responded) {
                responded = true;
                callback({ error: -2 });
              }
              return;
            }
            if (nextTarget.protocol !== 'http:' && nextTarget.protocol !== 'https:') {
              if (!responded) {
                responded = true;
                callback({ error: -2 });
              }
              return;
            }
            const nextHeaders =
              nextTarget.origin !== target.origin ? stripCrossOriginHeaders(headers) : { ...headers };
            sendUpstream(nextTarget, nextHeaders, redirectCount + 1);
            return;
          }

          if (responded) {
            res.resume();
            return;
          }
          responded = true;
          // 已交出响应流：此后上游的错误不能再 callback（Electron 只接受一次）
          res.on('error', () => {
            // 流中断由 Electron 侧感知；这里仅避免未捕获的 error 事件
          });
          callback({
            statusCode: status,
            headers: pickResponseHeaders(res.headers),
            data: res,
          });
          // 客户端中止（换曲/seek/关窗）→ 关闭上游 socket，避免连接与带宽泄漏
          res.on('close', () => {
            if (!res.readableEnded) upstream.destroy();
          });
        });

        upstream.on('error', () => {
          clearTimeout(headerTimer);
          if (responded) return;
          responded = true;
          callback({ error: -2 });
        });

        upstream.end();
      })();
    };

    sendUpstream(initialTarget, baseHeaders, 0);
  };
}

/** app.whenReady() 内调用（scheme 须先经 registerSchemesAsPrivileged 声明）。 */
export function registerStreamProtocol(deps: StreamProtocolDeps): void {
  protocol.registerStreamProtocol(
    STREAM_SCHEME,
    createStreamProtocolHandler(deps) as Parameters<typeof protocol.registerStreamProtocol>[1]
  );
}
