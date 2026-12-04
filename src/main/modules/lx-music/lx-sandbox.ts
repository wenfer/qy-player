import { Worker } from 'node:worker_threads';
import http from 'node:http';
import https from 'node:https';
import type {
  LXQuality,
  LXSourceMetadata,
  LXSourcePlatformInfo,
  OnlineMusicItem,
} from '../../../shared/types/lx-music';
import { resolveSafePublicTarget } from '../security/net-guard';

export interface LXMusicUrlResult {
  url: string;
  headers?: Record<string, string>;
}

export const LX_SANDBOX_INIT_TIMEOUT_MS = 8000;
export const LX_SANDBOX_REQUEST_TIMEOUT_MS = 15_000;
export const LX_SANDBOX_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  form?: Record<string, string>;
  data?: unknown;
  timeout?: number;
  binary?: boolean;
}

interface HttpResponsePayload {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body?: unknown;
  bodyBase64?: string;
}

function decodeBodyInput(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && '__qyBase64' in raw) {
    const b64 = (raw as { __qyBase64?: unknown }).__qyBase64;
    if (typeof b64 === 'string') {
      return Buffer.from(b64, 'base64');
    }
  }
  return raw;
}

async function safePublicHttpRequest(
  urlStr: string,
  options: HttpRequestOptions,
  redirectCount = 0
): Promise<HttpResponsePayload> {
  if (redirectCount > MAX_REDIRECTS) {
    throw new Error('Too many redirects');
  }

  const { url: parsedUrl, pinnedAddress, pinnedFamily } = await resolveSafePublicTarget(urlStr);
  const isHttps = parsedUrl.protocol === 'https:';
  const lib = isHttps ? https : http;
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36 lx-music-desktop/2.10.0',
    ...(options.headers || {}),
  };

  let postData: string | Buffer | undefined;
  const rawData = decodeBodyInput(options.body ?? options.form ?? options.data);
  if (rawData !== undefined && rawData !== null) {
    if (Buffer.isBuffer(rawData)) {
      postData = rawData;
    } else if (typeof rawData === 'object') {
      if (options.form) {
        postData = new URLSearchParams(rawData as Record<string, string>).toString();
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else {
        postData = JSON.stringify(rawData);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }
    } else {
      postData = String(rawData);
    }
  }

  const timeoutMs = Math.min(30_000, Math.max(1000, Number(options.timeout) || LX_SANDBOX_REQUEST_TIMEOUT_MS));

  return new Promise<HttpResponsePayload>((resolve, reject) => {
    const req = lib.request(
      parsedUrl,
      {
        method,
        headers,
        timeout: timeoutMs,
        ...(pinnedAddress
          ? {
              lookup: (_hostname, _opts, cb) => {
                cb(null, pinnedAddress, pinnedFamily ?? 4);
              },
            }
          : {}),
      },
      (res) => {
        if (
          res.statusCode &&
          [301, 302, 303, 307, 308].includes(res.statusCode) &&
          res.headers.location
        ) {
          res.resume();
          let nextUrl: string;
          try {
            nextUrl = new URL(res.headers.location, parsedUrl).toString();
          } catch {
            reject(new Error('Invalid redirect location'));
            return;
          }
          const nextParsed = new URL(nextUrl);
          const nextHeaders = { ...headers };
          if (nextParsed.origin !== parsedUrl.origin) {
            delete nextHeaders.authorization;
            delete nextHeaders.Authorization;
            delete nextHeaders.cookie;
            delete nextHeaders.Cookie;
          }
          safePublicHttpRequest(
            nextUrl,
            { ...options, headers: nextHeaders },
            redirectCount + 1
          ).then(resolve, reject);
          return;
        }

        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > LX_SANDBOX_MAX_RESPONSE_BYTES) {
            req.destroy(new Error('沙箱响应体积超过 2MB 上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          if (options.binary) {
            resolve({
              statusCode: res.statusCode || 200,
              headers: res.headers,
              bodyBase64: buffer.toString('base64'),
            });
            return;
          }
          const text = buffer.toString('utf8');
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({
            statusCode: res.statusCode || 200,
            headers: res.headers,
            body,
          });
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });

    if (postData !== undefined) {
      req.write(postData);
    }
    req.end();
  });
}

const LX_WORKER_SCRIPT = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
const crypto = require('node:crypto');

let rpcSeq = 0;
const pendingHttp = new Map();
const hostTimers = new Map();
let invokeHandler = null;

function utf8ToBase64(str) {
  return Buffer.from(String(str), 'utf8').toString('base64');
}

const sandbox = Object.create(null);
let context = null;

// 跨 VM 边界仅传递纯原始值（string/number/boolean），绝不暴露宿主对象、Promise、Buffer、Function
const bootBridge = {
  log: (level, line) => {
    parentPort.postMessage({ type: 'log', level: String(level), line: String(line) });
  },
  inited: (sourcesJson) => {
    parentPort.postMessage({ type: 'inited', sourcesJson: String(sourcesJson || '{}') });
  },
  httpRequest: (reqJson, onOkJson, onErrMsg) => {
    const id = ++rpcSeq;
    pendingHttp.set(id, {
      onOk: (resJson) => onOkJson(String(resJson)),
      onErr: (errMsg) => onErrMsg(String(errMsg)),
    });
    parentPort.postMessage({ type: 'rpc_http', id, reqJson: String(reqJson || '{}') });
  },
  setTimer: (timerId, delayMs, repeat, onFire) => {
    const numId = Number(timerId);
    const ms = Math.max(0, Math.min(60_000, Number(delayMs) || 0));
    if (repeat) {
      const handle = setInterval(() => onFire(numId), ms);
      hostTimers.set(numId, { kind: 'interval', handle });
    } else {
      const handle = setTimeout(() => {
        hostTimers.delete(numId);
        onFire(numId);
      }, ms);
      hostTimers.set(numId, { kind: 'timeout', handle });
    }
  },
  clearTimer: (timerId) => {
    const entry = hostTimers.get(Number(timerId));
    if (!entry) return;
    hostTimers.delete(Number(timerId));
    if (entry.kind === 'interval') clearInterval(entry.handle);
    else clearTimeout(entry.handle);
  },
  bufferFrom: (str, format) => {
    return Buffer.from(String(str ?? ''), String(format || 'utf8')).toString('base64');
  },
  bufToString: (b64, format) => {
    return Buffer.from(String(b64 ?? ''), 'base64').toString(String(format || 'utf8'));
  },
  md5: (str) => {
    return crypto.createHash('md5').update(String(str ?? '')).digest('hex');
  },
  randomBytes: (size) => {
    const n = Math.max(0, Math.min(4096, Math.floor(Number(size) || 0)));
    return crypto.randomBytes(n).toString('base64');
  },
  aesEncrypt: (bufB64, mode, keyB64, ivB64) => {
    const buf = Buffer.from(String(bufB64 || ''), 'base64');
    const key = Buffer.from(String(keyB64 || ''), 'base64');
    const iv = ivB64 ? Buffer.from(String(ivB64), 'base64') : Buffer.alloc(0);
    const cipher = crypto.createCipheriv(String(mode), key, iv);
    return Buffer.concat([cipher.update(buf), cipher.final()]).toString('base64');
  },
  rsaEncrypt: (bufB64, keyStr) => {
    const buf = Buffer.from(String(bufB64 || ''), 'base64');
    return crypto.publicEncrypt(String(keyStr || ''), buf).toString('base64');
  },
};

Object.defineProperty(sandbox, '__lxBoot', {
  value: bootBridge,
  configurable: true,
  enumerable: false,
  writable: false,
});

context = vm.createContext(sandbox, {
  name: 'lx-music-source',
  codeGeneration: { strings: false, wasm: false },
});

const metadataJson = JSON.stringify(workerData.metadata || {});
const rawScriptJson = JSON.stringify(String(workerData.code || ''));

const bootstrapCode = \`
  (function () {
    'use strict';
    const boot = globalThis.__lxBoot;
    delete globalThis.__lxBoot;

    const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const B64_LOOKUP = new Uint8Array(256);
    for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

    function base64ToUint8(b64) {
      const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
      const len = clean.length;
      if (len === 0) return new Uint8Array(0);
      let pad = 0;
      if (clean[len - 1] === '=') pad++;
      if (clean[len - 2] === '=') pad++;
      const outLen = Math.max(0, (len * 3) / 4 - pad);
      const out = new Uint8Array(outLen);
      let p = 0;
      for (let i = 0; i < len; i += 4) {
        const e1 = B64_LOOKUP[clean.charCodeAt(i)];
        const e2 = B64_LOOKUP[clean.charCodeAt(i + 1)];
        const e3 = B64_LOOKUP[clean.charCodeAt(i + 2)];
        const e4 = B64_LOOKUP[clean.charCodeAt(i + 3)];
        out[p++] = (e1 << 2) | (e2 >> 4);
        if (p < outLen) out[p++] = ((e2 & 15) << 4) | (e3 >> 2);
        if (p < outLen) out[p++] = ((e3 & 3) << 6) | (e4 & 63);
      }
      return out;
    }

    function uint8ToBase64(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let res = '';
      for (let i = 0; i < u8.length; i += 3) {
        const b1 = u8[i];
        const has2 = i + 1 < u8.length;
        const has3 = i + 2 < u8.length;
        const b2 = has2 ? u8[i + 1] : 0;
        const b3 = has3 ? u8[i + 2] : 0;
        res += B64_CHARS[b1 >> 2];
        res += B64_CHARS[((b1 & 3) << 4) | (b2 >> 4)];
        res += has2 ? B64_CHARS[((b2 & 15) << 2) | (b3 >> 6)] : '=';
        res += has3 ? B64_CHARS[b3 & 63] : '=';
      }
      return res;
    }

    function toB64Arg(input) {
      if (input === undefined || input === null) return '';
      if (input instanceof Uint8Array) return uint8ToBase64(input);
      if (typeof input === 'string') return boot.bufferFrom(input, 'utf8');
      return boot.bufferFrom(String(input), 'utf8');
    }

    function wrapBytes(u8) {
      Object.defineProperty(u8, 'toString', {
        value: function (enc) {
          return boot.bufToString(uint8ToBase64(u8), enc || 'utf8');
        },
        enumerable: false,
        configurable: true,
      });
      return u8;
    }

    const timerCallbacks = new Map();
    let timerSeq = 0;
    function fireVmTimer(id) {
      const entry = timerCallbacks.get(id);
      if (!entry) return;
      if (!entry.repeat) timerCallbacks.delete(id);
      try { entry.fn(); } catch (_) { /* ignore */ }
    }

    globalThis.setTimeout = function (fn, delay) {
      if (typeof fn !== 'function') return 0;
      const args = Array.prototype.slice.call(arguments, 2);
      const id = ++timerSeq;
      timerCallbacks.set(id, { repeat: false, fn: function () { fn.apply(null, args); } });
      boot.setTimer(id, Number(delay) || 0, false, fireVmTimer);
      return id;
    };
    globalThis.clearTimeout = function (id) {
      timerCallbacks.delete(id);
      boot.clearTimer(Number(id) || 0);
    };
    globalThis.setInterval = function (fn, delay) {
      if (typeof fn !== 'function') return 0;
      const args = Array.prototype.slice.call(arguments, 2);
      const id = ++timerSeq;
      timerCallbacks.set(id, { repeat: true, fn: function () { fn.apply(null, args); } });
      boot.setTimer(id, Number(delay) || 0, true, fireVmTimer);
      return id;
    };
    globalThis.clearInterval = function (id) {
      timerCallbacks.delete(id);
      boot.clearTimer(Number(id) || 0);
    };

    const fmtArgs = function (args) {
      const out = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (typeof a === 'object' && a !== null) {
          try { out.push(JSON.stringify(a)); } catch (_) { out.push(String(a)); }
        } else {
          out.push(String(a));
        }
      }
      return out.join(' ');
    };
    globalThis.console = Object.freeze({
      log: function () { boot.log('log', fmtArgs(arguments)); },
      error: function () { boot.log('error', fmtArgs(arguments)); },
      warn: function () { boot.log('warn', fmtArgs(arguments)); },
      info: function () { boot.log('info', fmtArgs(arguments)); },
      group: function () { boot.log('log', fmtArgs(arguments)); },
      groupEnd: function () {},
      time: function () {},
      timeEnd: function () {},
      table: function () {},
      trace: function () {},
    });

    const events = Object.create(null);
    const meta = \${metadataJson};
    const rawScript = \${rawScriptJson};

    function serializeBody(val) {
      if (val instanceof Uint8Array) return { __qyBase64: uint8ToBase64(val) };
      return val;
    }

    globalThis.lx = Object.freeze({
      EVENT_NAMES: Object.freeze({
        inited: 'inited',
        request: 'request',
        updateAlert: 'updateAlert',
      }),
      env: 'desktop',
      version: '2.10.0',
      currentScriptInfo: Object.freeze({
        name: meta.name || '',
        description: meta.description || '',
        version: meta.version || '1.0.0',
        author: meta.author || '',
        homepage: meta.homepage || '',
        rawScript: rawScript,
      }),
      on: function (event, handler) {
        if (typeof handler === 'function') {
          events[String(event)] = handler;
        }
      },
      send: function (event, data) {
        if (event === 'inited') {
          const sources = data && data.sources ? data.sources : {};
          boot.inited(JSON.stringify(sources));
        }
      },
      request: function (url, options, callback) {
        let opt = options;
        let cb = callback;
        if (typeof opt === 'function') {
          cb = opt;
          opt = {};
        }
        opt = opt && typeof opt === 'object' ? opt : {};
        const reqPayload = {
          url: String(url || ''),
          method: opt.method ? String(opt.method) : 'GET',
          headers: opt.headers && typeof opt.headers === 'object' ? opt.headers : undefined,
          body: serializeBody(opt.body),
          form: opt.form && typeof opt.form === 'object' ? opt.form : undefined,
          data: serializeBody(opt.data),
          timeout: typeof opt.timeout === 'number' ? opt.timeout : undefined,
          binary: Boolean(opt.binary),
        };
        boot.httpRequest(
          JSON.stringify(reqPayload),
          function (resJson) {
            if (typeof cb !== 'function') return;
            try {
              const parsed = JSON.parse(resJson);
              if (parsed && typeof parsed.bodyBase64 === 'string') {
                parsed.body = wrapBytes(base64ToUint8(parsed.bodyBase64));
                delete parsed.bodyBase64;
              }
              cb(null, parsed);
            } catch (e) {
              cb(e instanceof Error ? e : new Error(String(e)));
            }
          },
          function (errMsg) {
            if (typeof cb === 'function') cb(new Error(String(errMsg || 'Request failed')));
          }
        );
      },
      utils: Object.freeze({
        buffer: Object.freeze({
          from: function (str, format) {
            return wrapBytes(base64ToUint8(boot.bufferFrom(str, format || 'utf8')));
          },
          bufToString: function (buf, format) {
            if (buf instanceof Uint8Array) {
              return boot.bufToString(uint8ToBase64(buf), format || 'utf8');
            }
            return boot.bufToString(toB64Arg(buf), format || 'utf8');
          },
        }),
        crypto: Object.freeze({
          md5: function (str) { return boot.md5(str); },
          randomBytes: function (size) { return wrapBytes(base64ToUint8(boot.randomBytes(size))); },
          aesEncrypt: function (buffer, mode, key, iv) {
            const b64 = boot.aesEncrypt(toB64Arg(buffer), String(mode), toB64Arg(key), iv ? toB64Arg(iv) : '');
            return wrapBytes(base64ToUint8(b64));
          },
          rsaEncrypt: function (buffer, key) {
            const b64 = boot.rsaEncrypt(toB64Arg(buffer), String(key || ''));
            return wrapBytes(base64ToUint8(b64));
          },
        }),
      }),
    });

    globalThis.globalThis = globalThis;
    globalThis.window = globalThis;
    globalThis.global = globalThis;

    globalThis.__qyInvokeRequest = async function (payloadJson) {
      const handler = events['request'];
      if (typeof handler !== 'function') {
        throw new Error('音源脚本未注册 request 处理器');
      }
      const payload = JSON.parse(payloadJson);
      const res = await Promise.resolve(handler(payload));
      return JSON.stringify(res === undefined ? null : res);
    };
  })();
\`;

parentPort.on('message', async (msg) => {
  if (!msg) return;
  if (msg.type === 'rpc_http_res') {
    const entry = pendingHttp.get(msg.id);
    if (!entry) return;
    pendingHttp.delete(msg.id);
    if (msg.error) entry.onErr(String(msg.error));
    else entry.onOk(String(msg.resJson ?? '{}'));
    return;
  }
  if (msg.type === 'invoke_request') {
    try {
      const payloadLiteral = JSON.stringify(String(msg.payloadJson || '{}'));
      const resultJson = await vm.runInContext(
        'globalThis.__qyInvokeRequest(' + payloadLiteral + ')',
        context,
        { timeout: Number(workerData.requestTimeoutMs) || 15000 }
      );
      parentPort.postMessage({
        type: 'invoke_res',
        id: msg.id,
        ok: true,
        resultJson: String(resultJson ?? 'null'),
      });
    } catch (err) {
      parentPort.postMessage({
        type: 'invoke_res',
        id: msg.id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
});

try {
  vm.runInContext(bootstrapCode, context, { timeout: Number(workerData.initTimeoutMs) || 8000 });
  vm.runInContext(String(workerData.code || ''), context, {
    filename: 'lx-custom-source.js',
    timeout: Number(workerData.initTimeoutMs) || 8000,
  });
} catch (err) {
  parentPort.postMessage({
    type: 'init_error',
    error: err && err.message ? err.message : String(err),
  });
}
`;

export class LXSandbox {
  public sources: Record<string, LXSourcePlatformInfo> | null = null;
  public inited = false;
  public metadata: LXSourceMetadata = {
    name: '',
    description: '',
    version: '1.0.0',
    author: '',
    homepage: '',
  };

  private worker: Worker | null = null;
  private invokeSeq = 0;
  private pendingInvokes = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();

  static parseMetadata(code: string): LXSourceMetadata {
    const meta: LXSourceMetadata = {
      name: '',
      description: '',
      version: '1.0.0',
      author: '',
      homepage: '',
    };
    const commentMatch = code.match(/\/\*!*([\s\S]*?)\*\//);
    if (!commentMatch) return meta;
    const lines = commentMatch[1].split('\n');
    for (const line of lines) {
      const match = line.match(/@(\w+)\s+(.+)/);
      if (match) {
        const key = match[1] as keyof LXSourceMetadata;
        meta[key] = match[2].trim();
      }
    }
    return meta;
  }

  async run(code: string, timeoutMs = LX_SANDBOX_INIT_TIMEOUT_MS): Promise<Record<string, LXSourcePlatformInfo>> {
    this.destroy();
    this.metadata = LXSandbox.parseMetadata(code);

    return new Promise<Record<string, LXSourcePlatformInfo>>((resolve, reject) => {
      let settled = false;
      let worker: Worker;

      const failInit = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(initTimer);
        this.destroy();
        reject(err);
      };

      const initTimer = setTimeout(() => {
        if (!settled) {
          failInit(new Error('音源初始化超时'));
        }
      }, timeoutMs);

      try {
        worker = new Worker(LX_WORKER_SCRIPT, {
          eval: true,
          workerData: {
            code,
            metadata: this.metadata,
            initTimeoutMs: timeoutMs,
            requestTimeoutMs: LX_SANDBOX_REQUEST_TIMEOUT_MS,
          },
          resourceLimits: {
            maxOldGenerationSizeMb: 64,
            maxYoungGenerationSizeMb: 16,
          },
        });
        this.worker = worker;
      } catch (e) {
        clearTimeout(initTimer);
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }

      worker.on('message', (msg: Record<string, unknown>) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'log') {
          const lvl = msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : 'log';
          console[lvl]('[LX-Source]', String(msg.line ?? ''));
          return;
        }
        if (msg.type === 'inited') {
          if (settled) return;
          settled = true;
          clearTimeout(initTimer);
          try {
            this.sources = JSON.parse(String(msg.sourcesJson ?? '{}')) as Record<string, LXSourcePlatformInfo>;
          } catch {
            this.sources = {};
          }
          this.inited = true;
          resolve(this.sources);
          return;
        }
        if (msg.type === 'init_error') {
          failInit(new Error(String(msg.error || '音源初始化失败')));
          return;
        }
        if (msg.type === 'rpc_http' && typeof msg.id === 'number') {
          const reqId = msg.id;
          let parsedReq: { url?: string } & HttpRequestOptions = {};
          try {
            parsedReq = JSON.parse(String(msg.reqJson ?? '{}')) as { url?: string } & HttpRequestOptions;
          } catch {
            worker.postMessage({ type: 'rpc_http_res', id: reqId, error: 'Invalid HTTP request payload' });
            return;
          }
          const targetUrl = String(parsedReq.url ?? '');
          void safePublicHttpRequest(targetUrl, parsedReq)
            .then((resPayload) => {
              if (this.worker === worker) {
                worker.postMessage({
                  type: 'rpc_http_res',
                  id: reqId,
                  resJson: JSON.stringify(resPayload),
                });
              }
            })
            .catch((err) => {
              if (this.worker === worker) {
                worker.postMessage({
                  type: 'rpc_http_res',
                  id: reqId,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            });
          return;
        }
        if (msg.type === 'invoke_res' && typeof msg.id === 'number') {
          const pending = this.pendingInvokes.get(msg.id);
          if (!pending) return;
          this.pendingInvokes.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.ok) {
            try {
              pending.resolve(JSON.parse(String(msg.resultJson ?? 'null')));
            } catch {
              pending.reject(new Error('音源返回 JSON 解析失败'));
            }
          } else {
            pending.reject(new Error(String(msg.error || '音源执行失败')));
          }
        }
      });

      worker.on('error', (err) => {
        if (!settled) {
          failInit(err instanceof Error ? err : new Error(String(err)));
        } else {
          this.rejectAllPending(err instanceof Error ? err : new Error(String(err)));
          this.destroy();
        }
      });

      worker.on('exit', (exitCode) => {
        if (!settled) {
          failInit(new Error(`音源沙箱提前退出 (code ${exitCode})`));
        } else {
          this.rejectAllPending(new Error(`音源沙箱已退出 (code ${exitCode})`));
          this.worker = null;
          this.inited = false;
        }
      });
    });
  }

  async getMusicUrl(
    source: string,
    musicInfo: OnlineMusicItem | Record<string, unknown>,
    quality: LXQuality = '128k'
  ): Promise<LXMusicUrlResult> {
    if (!this.worker || !this.inited) {
      throw new Error('音源尚未初始化');
    }

    const payload = {
      action: 'musicUrl',
      source,
      info: {
        type: quality,
        musicInfo,
      },
    };

    const id = ++this.invokeSeq;
    const worker = this.worker;

    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingInvokes.delete(id);
        reject(new Error('音源解析超时'));
      }, LX_SANDBOX_REQUEST_TIMEOUT_MS);

      this.pendingInvokes.set(id, { resolve, reject, timer });
      worker.postMessage({
        type: 'invoke_request',
        id,
        payloadJson: JSON.stringify(payload),
      });
    });

    if (!result) {
      throw new Error('音源解析返回空结果');
    }

    if (typeof result === 'string') {
      return { url: result };
    }

    if (typeof result === 'object' && result !== null) {
      const resObj = result as { url?: string; headers?: Record<string, string> };
      if (!resObj.url) {
        throw new Error('音源返回对象中缺少 url 字段');
      }
      return {
        url: resObj.url,
        headers: resObj.headers,
      };
    }

    throw new Error('无法识别的音源返回格式');
  }

  private rejectAllPending(err: Error): void {
    for (const [id, pending] of this.pendingInvokes) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pendingInvokes.delete(id);
    }
  }

  destroy(): void {
    this.rejectAllPending(new Error('音源沙箱已销毁'));
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      void w.terminate();
    }
    this.sources = null;
    this.inited = false;
  }
}
