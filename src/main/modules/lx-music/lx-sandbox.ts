import { Worker } from 'node:worker_threads';
import http from 'node:http';
import https from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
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
  formData?: Record<string, unknown>;
  data?: unknown;
  timeout?: number;
  binary?: boolean;
}

interface HttpResponsePayload {
  statusCode: number;
  statusMessage?: string;
  headers: http.IncomingHttpHeaders;
  raw?: string;
  body?: unknown;
  bodyBase64?: string;
}

export function formatInterval(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * 补全主流洛雪 `.js` 音源脚本依赖的 `musicInfo` 字段（如 `songmid` / `strMediaMid` / `albumName` / `interval` / `meta`）。
 */
export function normalizeLxMusicInfo(
  source: string,
  musicInfo: OnlineMusicItem | Record<string, unknown>
): Record<string, unknown> {
  const raw = musicInfo as Record<string, unknown>;
  const songId = String(raw.songmid || raw.id || raw.hash || '');
  const albumName = String(raw.albumName || raw.album || '');
  const duration = Number(raw.duration) || 0;
  const interval = String(raw.interval || formatInterval(duration));
  const pic = raw.pic;

  return {
    ...raw,
    id: String(raw.id || songId),
    songmid: songId,
    strMediaMid: String(raw.strMediaMid || songId),
    ...(raw.hash || source === 'kg' ? { hash: String(raw.hash || songId) } : {}),
    ...(raw.copyrightId || source === 'mg'
      ? { copyrightId: String(raw.copyrightId || songId) }
      : {}),
    name: String(raw.name || raw.title || ''),
    singer: String(raw.singer || raw.artist || ''),
    album: albumName,
    albumName,
    interval,
    duration,
    source: String(raw.source || source),
    meta:
      raw.meta && typeof raw.meta === 'object'
        ? raw.meta
        : {
            songId,
            albumName,
            ...(pic ? { picUrl: pic } : {}),
          },
  };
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
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36 lx-music-desktop/2.0.0',
    ...(options.headers || {}),
  };
  if (!headers['Accept-Encoding'] && !headers['accept-encoding']) {
    headers['Accept-Encoding'] = 'gzip, deflate, br';
  }

  let postData: string | Buffer | undefined;
  const rawData = decodeBodyInput(options.body ?? options.form ?? options.formData ?? options.data);
  if (rawData !== undefined && rawData !== null) {
    if (Buffer.isBuffer(rawData)) {
      postData = rawData;
    } else if (typeof rawData === 'object') {
      if (options.form || options.formData) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(rawData as Record<string, unknown>)) {
          if (v !== undefined && v !== null) params.append(k, String(v));
        }
        postData = params.toString();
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
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > LX_SANDBOX_MAX_RESPONSE_BYTES) {
            req.destroy(new Error('沙箱响应体积超过 2MB 上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          let buffer: Buffer = Buffer.concat(chunks);
          const encHeader = String(res.headers['content-encoding'] || '').trim().toLowerCase();
          if (buffer.length > 0 && encHeader && encHeader !== 'identity') {
            try {
              if (encHeader.includes('gzip')) {
                buffer = gunzipSync(buffer, { maxOutputLength: LX_SANDBOX_MAX_RESPONSE_BYTES });
              } else if (encHeader.includes('deflate')) {
                buffer = inflateSync(buffer, { maxOutputLength: LX_SANDBOX_MAX_RESPONSE_BYTES });
              } else if (encHeader.includes('br')) {
                buffer = brotliDecompressSync(buffer, { maxOutputLength: LX_SANDBOX_MAX_RESPONSE_BYTES });
              }
            } catch {
              // 解压失败或超出体积上限时保持原始缓冲，交由脚本层自行处理
            }
          }
          if (options.binary) {
            resolve({
              statusCode: res.statusCode || 200,
              statusMessage: res.statusMessage || '',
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
            statusMessage: res.statusMessage || '',
            headers: res.headers,
            raw: text,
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
const zlib = require('node:zlib');

let rpcSeq = 0;
const pendingHttp = new Map();
const hostTimers = new Map();
let invokeHandler = null;

function utf8ToBase64(str) {
  return Buffer.from(String(str), 'utf8').toString('base64');
}

const sandbox = Object.create(null);
let context = null;

// 跨 VM 边界仅传递纯原始值（string/number/boolean），绝不暴露宿主对象、Promise、Buffer、Function、Error
function wrapBridgeCall(fn) {
  return (...args) => {
    try {
      return JSON.stringify({ ok: true, v: fn(...args) });
    } catch (err) {
      return JSON.stringify({
        ok: false,
        e: err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err),
      });
    }
  };
}

const bootBridge = {
  log: (level, line) => {
    try {
      parentPort.postMessage({ type: 'log', level: String(level), line: String(line) });
    } catch {
      // ignore non-stringifiable args
    }
  },
  inited: (sourcesJson) => {
    try {
      parentPort.postMessage({ type: 'inited', sourcesJson: String(sourcesJson || '{}') });
    } catch {
      // ignore
    }
  },
  httpRequest: (reqJson, onOkJson, onErrMsg) => {
    try {
      const id = ++rpcSeq;
      pendingHttp.set(id, {
        onOk: (resJson) => onOkJson(String(resJson)),
        onErr: (errMsg) => onErrMsg(String(errMsg)),
      });
      parentPort.postMessage({ type: 'rpc_http', id, reqJson: String(reqJson || '{}') });
    } catch {
      // ignore
    }
  },
  setTimer: (timerId, delayMs, repeat, onFire) => {
    try {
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
    } catch {
      // ignore invalid timer args
    }
  },
  clearTimer: (timerId) => {
    try {
      const entry = hostTimers.get(Number(timerId));
      if (!entry) return;
      hostTimers.delete(Number(timerId));
      if (entry.kind === 'interval') clearInterval(entry.handle);
      else clearTimeout(entry.handle);
    } catch {
      // ignore
    }
  },
  bufferFrom: wrapBridgeCall((str, format) => {
    const enc = String(format || 'utf8');
    return Buffer.from(String(str ?? ''), enc).toString('base64');
  }),
  bufToString: wrapBridgeCall((b64, format) => {
    return Buffer.from(String(b64 ?? ''), 'base64').toString(String(format || 'utf8'));
  }),
  zlibInflate: wrapBridgeCall((b64) => {
    const buf = Buffer.from(String(b64 || ''), 'base64');
    return zlib.inflateSync(buf, { maxOutputLength: ${LX_SANDBOX_MAX_RESPONSE_BYTES} }).toString('base64');
  }),
  zlibDeflate: wrapBridgeCall((b64) => {
    const buf = Buffer.from(String(b64 || ''), 'base64');
    return zlib.deflateSync(buf, { maxOutputLength: ${LX_SANDBOX_MAX_RESPONSE_BYTES} }).toString('base64');
  }),
  md5: wrapBridgeCall((str) => {
    return crypto.createHash('md5').update(String(str ?? '')).digest('hex');
  }),
  randomBytes: wrapBridgeCall((size) => {
    const n = Math.max(0, Math.min(4096, Math.floor(Number(size) || 0)));
    return crypto.randomBytes(n).toString('base64');
  }),
  aesEncrypt: wrapBridgeCall((bufB64, mode, keyB64, ivB64) => {
    const buf = Buffer.from(String(bufB64 || ''), 'base64');
    const key = Buffer.from(String(keyB64 || ''), 'base64');
    let algo = String(mode || '').trim().toLowerCase();
    const bits = key.length * 8;
    if (algo === 'cbc' || algo === 'aes-cbc') algo = 'aes-' + bits + '-cbc';
    else if (algo === 'ecb' || algo === 'aes-ecb') algo = 'aes-' + bits + '-ecb';
    const iv = algo.endsWith('-ecb')
      ? Buffer.alloc(0)
      : (ivB64 ? Buffer.from(String(ivB64), 'base64') : Buffer.alloc(0));
    const cipher = crypto.createCipheriv(algo, key, iv);
    return Buffer.concat([cipher.update(buf), cipher.final()]).toString('base64');
  }),
  rsaEncrypt: wrapBridgeCall((bufB64, keyStr) => {
    const buf = Buffer.from(String(bufB64 || ''), 'base64');
    const key = String(keyStr || '');
    try {
      return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, buf).toString('base64');
    } catch (_e) {
      return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, buf).toString('base64');
    }
  }),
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

    function unwrapBoot(raw) {
      const r = JSON.parse(raw);
      if (!r.ok) throw new Error(r.e || 'Bridge error');
      return r.v;
    }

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
      if (typeof input === 'string') return unwrapBoot(boot.bufferFrom(input, 'utf8'));
      return unwrapBoot(boot.bufferFrom(String(input), 'utf8'));
    }

    function wrapBytes(u8) {
      Object.defineProperty(u8, 'toString', {
        value: function (enc) {
          return unwrapBoot(boot.bufToString(uint8ToBase64(u8), enc || 'utf8'));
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

    globalThis.atob = function (b64) {
      return unwrapBoot(boot.bufToString(String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, ''), 'latin1'));
    };
    globalThis.btoa = function (str) {
      return unwrapBoot(boot.bufferFrom(String(str ?? ''), 'latin1'));
    };
    globalThis.TextEncoder = function TextEncoder() {
      this.encoding = 'utf-8';
    };
    globalThis.TextEncoder.prototype.encode = function (str) {
      return base64ToUint8(unwrapBoot(boot.bufferFrom(String(str ?? ''), 'utf8')));
    };
    globalThis.TextDecoder = function TextDecoder(label) {
      this.encoding = String(label || 'utf-8').toLowerCase();
    };
    globalThis.TextDecoder.prototype.decode = function (input) {
      if (!input) return '';
      const u8 = input instanceof Uint8Array
        ? input
        : (ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input));
      return unwrapBoot(boot.bufToString(uint8ToBase64(u8), this.encoding));
    };
    globalThis.URLSearchParams = function URLSearchParams(init) {
      this._entries = [];
      if (typeof init === 'string') {
        const clean = init.startsWith('?') ? init.slice(1) : init;
        if (clean) {
          const pairs = clean.split('&');
          for (let i = 0; i < pairs.length; i++) {
            const p = pairs[i];
            if (!p) continue;
            const eq = p.indexOf('=');
            const k = decodeURIComponent((eq >= 0 ? p.slice(0, eq) : p).split('+').join(' '));
            const v = eq >= 0 ? decodeURIComponent(p.slice(eq + 1).split('+').join(' ')) : '';
            this._entries.push([k, v]);
          }
        }
      } else if (Array.isArray(init)) {
        for (let i = 0; i < init.length; i++) {
          const item = init[i];
          if (item && item.length >= 2) this._entries.push([String(item[0]), String(item[1])]);
        }
      } else if (init && typeof init === 'object') {
        const keys = Object.keys(init);
        for (let i = 0; i < keys.length; i++) {
          this._entries.push([keys[i], String(init[keys[i]])]);
        }
      }
    };
    globalThis.URLSearchParams.prototype.append = function (k, v) { this._entries.push([String(k), String(v)]); };
    globalThis.URLSearchParams.prototype.set = function (k, v) {
      const ks = String(k);
      let replaced = false;
      const next = [];
      for (let i = 0; i < this._entries.length; i++) {
        if (this._entries[i][0] === ks) {
          if (!replaced) { next.push([ks, String(v)]); replaced = true; }
        } else next.push(this._entries[i]);
      }
      if (!replaced) next.push([ks, String(v)]);
      this._entries = next;
    };
    globalThis.URLSearchParams.prototype.get = function (k) {
      const ks = String(k);
      for (let i = 0; i < this._entries.length; i++) if (this._entries[i][0] === ks) return this._entries[i][1];
      return null;
    };
    globalThis.URLSearchParams.prototype.getAll = function (k) {
      const ks = String(k);
      const out = [];
      for (let i = 0; i < this._entries.length; i++) if (this._entries[i][0] === ks) out.push(this._entries[i][1]);
      return out;
    };
    globalThis.URLSearchParams.prototype.has = function (k) { return this.get(k) !== null; };
    globalThis.URLSearchParams.prototype.delete = function (k) {
      const ks = String(k);
      this._entries = this._entries.filter(function (e) { return e[0] !== ks; });
    };
    globalThis.URLSearchParams.prototype.entries = function () { return this._entries[Symbol.iterator](); };
    globalThis.URLSearchParams.prototype.keys = function () {
      return this._entries.map(function (e) { return e[0]; })[Symbol.iterator]();
    };
    globalThis.URLSearchParams.prototype.values = function () {
      return this._entries.map(function (e) { return e[1]; })[Symbol.iterator]();
    };
    globalThis.URLSearchParams.prototype[Symbol.iterator] = globalThis.URLSearchParams.prototype.entries;
    globalThis.URLSearchParams.prototype.toString = function () {
      function enc(v) {
        return encodeURIComponent(v).split('%20').join('+');
      }
      return this._entries.map(function (e) {
        return enc(e[0]) + '=' + enc(e[1]);
      }).join('&');
    };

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
      version: '2.0.0',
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
        return Promise.resolve();
      },
      request: function (url, options, callback) {
        let opt = options;
        let cb = callback;
        if (typeof opt === 'function') {
          cb = opt;
          opt = {};
        }
        opt = opt && typeof opt === 'object' ? opt : {};
        let canceled = false;
        const reqPayload = {
          url: String(url || ''),
          method: opt.method ? String(opt.method) : 'GET',
          headers: opt.headers && typeof opt.headers === 'object' ? opt.headers : undefined,
          body: serializeBody(opt.body),
          form: opt.form && typeof opt.form === 'object' ? opt.form : undefined,
          formData: opt.formData && typeof opt.formData === 'object' ? opt.formData : undefined,
          data: serializeBody(opt.data),
          timeout: typeof opt.timeout === 'number' ? opt.timeout : undefined,
          binary: Boolean(opt.binary),
        };
        boot.httpRequest(
          JSON.stringify(reqPayload),
          function (resJson) {
            if (canceled || typeof cb !== 'function') return;
            try {
              const parsed = JSON.parse(resJson);
              if (parsed && typeof parsed.bodyBase64 === 'string') {
                parsed.body = wrapBytes(base64ToUint8(parsed.bodyBase64));
                delete parsed.bodyBase64;
              } else if (parsed && typeof parsed.raw !== 'string' && parsed.body !== undefined) {
                parsed.raw = typeof parsed.body === 'string' ? parsed.body : JSON.stringify(parsed.body);
              }
              cb(null, parsed, parsed ? parsed.body : undefined);
            } catch (e) {
              cb(e instanceof Error ? e : new Error(String(e)), null, null);
            }
          },
          function (errMsg) {
            if (canceled || typeof cb !== 'function') return;
            cb(new Error(String(errMsg || 'Request failed')), null, null);
          }
        );
        return function cancel() {
          canceled = true;
        };
      },
      utils: Object.freeze({
        buffer: Object.freeze({
          from: function (input, format) {
            if (input instanceof Uint8Array) return wrapBytes(new Uint8Array(input));
            if (Array.isArray(input)) return wrapBytes(Uint8Array.from(input));
            return wrapBytes(base64ToUint8(unwrapBoot(boot.bufferFrom(input, format || 'utf8'))));
          },
          bufToString: function (buf, format) {
            if (buf instanceof Uint8Array) {
              return unwrapBoot(boot.bufToString(uint8ToBase64(buf), format || 'utf8'));
            }
            return unwrapBoot(boot.bufToString(toB64Arg(buf), format || 'utf8'));
          },
        }),
        zlib: Object.freeze({
          inflate: function (buf) {
            return Promise.resolve().then(function () {
              return wrapBytes(base64ToUint8(unwrapBoot(boot.zlibInflate(toB64Arg(buf)))));
            });
          },
          deflate: function (buf) {
            return Promise.resolve().then(function () {
              return wrapBytes(base64ToUint8(unwrapBoot(boot.zlibDeflate(toB64Arg(buf)))));
            });
          },
        }),
        crypto: Object.freeze({
          md5: function (str) { return unwrapBoot(boot.md5(str)); },
          randomBytes: function (size) { return wrapBytes(base64ToUint8(unwrapBoot(boot.randomBytes(size)))); },
          aesEncrypt: function (buffer, mode, key, iv) {
            const b64 = unwrapBoot(boot.aesEncrypt(toB64Arg(buffer), String(mode), toB64Arg(key), iv ? toB64Arg(iv) : ''));
            return wrapBytes(base64ToUint8(b64));
          },
          rsaEncrypt: function (buffer, key) {
            const b64 = unwrapBoot(boot.rsaEncrypt(toB64Arg(buffer), String(key || '')));
            return wrapBytes(base64ToUint8(b64));
          },
        }),
      }),
    });

    globalThis.globalThis = globalThis;
    globalThis.window = globalThis;
    globalThis.global = globalThis;

    Object.defineProperty(globalThis, '__qyInvokeRequest', {
      value: async function (payloadJson) {
        const handler = events['request'];
        if (typeof handler !== 'function') {
          throw new Error('音源脚本未注册 request 处理器');
        }
        const payload = JSON.parse(payloadJson);
        try {
          const res = await Promise.resolve(handler(payload));
          return JSON.stringify(res === undefined ? null : res);
        } catch (err) {
          const msg = err && typeof err === 'object' && 'message' in err && String(err.message).trim()
            ? String(err.message)
            : (typeof err === 'string' && err.trim() ? err : JSON.stringify(err) || '音源脚本执行异常');
          throw new Error(msg === 'Error' ? '音源解析请求失败' : msg);
        }
      },
      writable: false,
      configurable: false,
      enumerable: false,
    });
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
        musicInfo: normalizeLxMusicInfo(source, musicInfo),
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
      if (!/^https?:\/\//i.test(result)) {
        throw new Error('音源返回了无效的播放链接');
      }
      return { url: result };
    }

    if (typeof result === 'object' && result !== null) {
      const resObj = result as { url?: string; data?: string; headers?: Record<string, string> };
      const finalUrl = resObj.url || (typeof resObj.data === 'string' ? resObj.data : '');
      if (!finalUrl || !/^https?:\/\//i.test(finalUrl)) {
        throw new Error('音源返回对象中缺少有效的 url 字段');
      }
      return {
        url: finalUrl,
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
