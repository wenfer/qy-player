import { Worker } from 'node:worker_threads';
import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const SANDBOX_TIMEOUT_MS = 5000;
export const SANDBOX_MAX_RESPONSE_BYTES = 1024 * 1024;

export interface CustomMusicSourceScript {
  id: string;
  name: string;
  enabled: boolean;
  code: string;
  updatedAt: number;
}

export interface CustomSourceTrackResult {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  url?: string;
}

export interface SandboxRunDeps {
  httpFetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  timeoutMs?: number;
}

const FORBIDDEN_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost']);

/** 校验 IPv4 / IPv6 是否属于回环、私有局域网、链路本地或保留网段（防 SSRF）。 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, '').toLowerCase();
  const ver = isIP(normalized);
  if (ver === 4) {
    const parts = normalized.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

/** 拦截所有非公网 HTTP(S) 目标，禁止自定义音源脚本探测内网设备或本地服务。 */
export async function assertSafePublicHttpUrl(
  rawUrl: string,
  resolveDns: (hostname: string) => Promise<Array<{ address: string }>> = (h) =>
    dnsLookup(h, { all: true })
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('自定义音源请求地址无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('沙箱仅允许 http:// 或 https:// 公网请求');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || FORBIDDEN_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('沙箱禁止访问本机或内网域名');
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('沙箱禁止访问内网或回环 IP');
    }
    return parsed;
  }
  const resolved = await resolveDns(host);
  if (resolved.length === 0) {
    throw new Error('域名解析为空');
  }
  for (const item of resolved) {
    if (isPrivateOrReservedIp(item.address)) {
      throw new Error('沙箱禁止访问解析到内网 IP 的地址');
    }
  }
  return parsed;
}

async function safePublicFetchJson(urlStr: string, timeoutMs: number): Promise<unknown> {
  const safeUrl = await assertSafePublicHttpUrl(urlStr);
  return new Promise((resolve, reject) => {
    const transport = safeUrl.protocol === 'https:' ? https : http;
    const req = transport.get(
      safeUrl,
      { headers: { Accept: 'application/json', 'User-Agent': 'QY-Player-Source-Sandbox/1.0' }, timeout: timeoutMs },
      (res) => {
        if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400) {
          res.resume();
          reject(new Error('沙箱禁止自动 HTTP 重定向'));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > SANDBOX_MAX_RESPONSE_BYTES) {
            req.destroy(new Error('沙箱响应体积超过 1MB 上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            reject(new Error(`HTTP ${res.statusCode ?? 0}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error('上游返回非 JSON 数据'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('沙箱网络请求超时')));
    req.on('error', reject);
  });
}

const WORKER_SCRIPT = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

let rpcSeq = 0;
const pendingRpc = new Map();

parentPort.on('message', (msg) => {
  if (msg && msg.type === 'rpc_res') {
    const handler = pendingRpc.get(msg.id);
    if (!handler) return;
    pendingRpc.delete(msg.id);
    if (msg.error) handler.reject(new Error(msg.error));
    else handler.resolve(msg.data);
  }
});

function fetchJsonBridge(url) {
  return new Promise((resolve, reject) => {
    const id = ++rpcSeq;
    pendingRpc.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'rpc_fetch', id, url: String(url || '') });
  });
}

(async () => {
  try {
    const logs = [];
    const safeConsole = Object.freeze({
      log: (...args) => { if (logs.length < 20) logs.push(args.map(String).join(' ')); },
      warn: (...args) => { if (logs.length < 20) logs.push(args.map(String).join(' ')); },
      error: (...args) => { if (logs.length < 20) logs.push(args.map(String).join(' ')); },
    });
    const mod = { exports: {} };
    const sandbox = {
      module: mod,
      exports: mod.exports,
      console: safeConsole,
      URL,
      URLSearchParams,
      JSON,
      Math,
      Date,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      Error,
      Promise,
      qySource: Object.freeze({ fetchJson: fetchJsonBridge }),
    };
    const context = vm.createContext(sandbox, {
      name: 'qy-custom-music-source',
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(workerData.code, context, { timeout: workerData.timeoutMs });
    const exported = sandbox.module.exports && typeof sandbox.module.exports === 'object'
      ? sandbox.module.exports
      : sandbox.exports;
    const fn = exported && typeof exported[workerData.action] === 'function'
      ? exported[workerData.action]
      : null;
    if (!fn) {
      throw new Error('脚本未导出方法: ' + workerData.action);
    }
    const result = await fn(...(workerData.args || []));
    parentPort.postMessage({ type: 'done', ok: true, result, logs });
  } catch (err) {
    parentPort.postMessage({
      type: 'done',
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
})();
`;

/**
 * 在独立 worker_threads + 受限 vm.createContext 沙箱中执行自定义音乐音源脚本：
 * - 禁用 fs/process/child_process/eval；
 * - 所有 HTTP 请求经父线程公网 IP 校验；
 * - 严格 5s 超时通过 worker.terminate() 强杀。
 */
export async function executeCustomSourceAction<T = unknown>(
  code: string,
  action: 'search' | 'resolveUrl',
  args: unknown[],
  deps?: SandboxRunDeps
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  const timeoutMs = deps?.timeoutMs ?? SANDBOX_TIMEOUT_MS;
  const httpFetch = deps?.httpFetchJson ?? safePublicFetchJson;

  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker;

    const finish = (outcome: { ok: true; result: T } | { ok: false; error: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker?.terminate();
      resolve(outcome);
    };

    try {
      worker = new Worker(WORKER_SCRIPT, {
        eval: true,
        workerData: { code, action, args, timeoutMs },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      });
    } catch (e) {
      settled = true;
      resolve({ ok: false, error: e instanceof Error ? e.message : '启动沙箱 Worker 失败' });
      return;
    }

    const timer = setTimeout(() => {
      finish({ ok: false, error: `沙箱执行超时（超过 ${timeoutMs}ms 已强杀）` });
    }, timeoutMs);

    worker.on('message', (msg: { type?: string; id?: number; url?: string; ok?: boolean; result?: T; error?: string }) => {
      if (msg?.type === 'rpc_fetch' && typeof msg.id === 'number') {
        void Promise.resolve()
          .then(() => httpFetch(String(msg.url ?? ''), Math.min(timeoutMs, 4000)))
          .then((data) => {
            if (!settled) worker.postMessage({ type: 'rpc_res', id: msg.id, data });
          })
          .catch((err) => {
            if (!settled) {
              worker.postMessage({
                type: 'rpc_res',
                id: msg.id,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          });
        return;
      }
      if (msg?.type === 'done') {
        if (msg.ok) {
          finish({ ok: true, result: msg.result as T });
        } else {
          finish({ ok: false, error: msg.error || '脚本执行失败' });
        }
      }
    });

    worker.on('error', (err) => {
      finish({ ok: false, error: err instanceof Error ? err.message : '沙箱运行异常' });
    });

    worker.on('exit', (exitCode) => {
      if (!settled) {
        finish({ ok: false, error: `沙箱提前退出 (code ${exitCode})` });
      }
    });
  });
}
