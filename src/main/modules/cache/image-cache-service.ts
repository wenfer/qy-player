/**
 * 在线媒体库静态图片（海报、背景、封面等）本地磁盘缓存服务。
 * 将远程 Emby / Jellyfin 图片缓存到 <userData>/image-cache 目录下，
 * 避免每次打开都重新拉取远程网络资源，并在离线、限流或网络断开时仍能正常显示。
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync, unlinkSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import axios from 'axios';

const imageHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 16,
  maxFreeSockets: 6,
  timeout: 15000,
});

const imageHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 16,
  maxFreeSockets: 6,
  timeout: 15000,
  rejectUnauthorized: false,
});

function isPrivateHost(host: string): boolean {
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.lan')
  ) {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

export function isValidImageBuffer(buf: Buffer, contentType?: string): boolean {
  if (!buf || buf.length < 12) return false;
  const ct = (contentType || '').split(';')[0].trim().toLowerCase();
  if (ct) {
    if (ct.includes('svg')) {
      return buf.toString('utf8', 0, Math.min(buf.length, 512)).toLowerCase().includes('<svg');
    }
    if (!ct.startsWith('image/') && ct !== 'application/octet-stream' && ct !== 'binary/octet-stream') {
      return false;
    }
  }

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true;
  // GIF
  const head6 = buf.toString('ascii', 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return true;
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true;
  // ICO
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return true;
  // AVIF / HEIC (ISO BMFF)
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true;

  return false;
}

function safeUnlinkSync(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // ignore cleanup failure
  }
}

export interface ImageCacheServiceOptions {
  cacheDir: string;
  timeoutMs?: number;
  maxConcurrency?: number;
  maxRetries?: number;
  resolveHeaders?: (key: string, remoteUrl: string) => Record<string, string>;
}

export class ImageCacheService {
  private readonly cacheDir: string;
  private readonly timeoutMs: number;
  private readonly maxConcurrency: number;
  private readonly maxRetries: number;
  private readonly resolveHeaders?: (key: string, remoteUrl: string) => Record<string, string>;
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private activeDownloads = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(options: ImageCacheServiceOptions) {
    this.cacheDir = options.cacheDir;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 6);
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.resolveHeaders = options.resolveHeaders;
    if (!existsSync(this.cacheDir)) {
      mkdirSync(this.cacheDir, { recursive: true });
    }
  }

  getCachePath(key: string): string {
    // 强制限制 key 为纯安全文件名，杜绝任何目录穿越
    const base = key.split(/[\/\\]/).pop() || 'image';
    const safeKey = base.replace(/\.\./g, '_').replace(/[^a-zA-Z0-9._-]/g, '_');
    return join(this.cacheDir, safeKey || 'image');
  }

  isValidCachedFile(filePath: string): boolean {
    try {
      const st = statSync(filePath);
      if (!st.isFile() || st.size < 12) {
        safeUnlinkSync(filePath);
        return false;
      }
      const fd = openSync(filePath, 'r');
      try {
        const head = Buffer.alloc(16);
        const n = readSync(fd, head, 0, 16, 0);
        if (n < 12 || !isValidImageBuffer(head.subarray(0, n))) {
          safeUnlinkSync(filePath);
          return false;
        }
        return true;
      } finally {
        closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  isCached(key: string): boolean {
    const p = this.getCachePath(key);
    return existsSync(p) && this.isValidCachedFile(p);
  }

  /**
   * 当精确 tag/尺寸未命中且远端请求失败时，回退查找本地同条目旧版本封面缓存（Stale-If-Error）。
   */
  findFallbackCachedFile(key: string): string | null {
    const match = key.match(/^(s\d+-.+-(?:Primary|Thumb|Backdrop|Logo|Banner|Art))-[^-]+-\d+\.[a-z0-9]+$/i);
    if (!match) return null;
    const prefix = `${match[1]}-`;
    let names: string[];
    try {
      names = readdirSync(this.cacheDir);
    } catch {
      return null;
    }
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    for (const name of names) {
      if (!name.startsWith(prefix) || name.endsWith('.tmp')) continue;
      const fullPath = join(this.cacheDir, name);
      try {
        const st = statSync(fullPath);
        if (st.isFile()) {
          candidates.push({ path: fullPath, mtimeMs: st.mtimeMs });
        }
      } catch {
        // ignore unreadable entries
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const cand of candidates) {
      if (this.isValidCachedFile(cand.path)) {
        return cand.path;
      }
    }
    return null;
  }

  /**
   * 确保图片已落盘。若已存在直接返回绝对路径；
   * 若不存在则从 remoteUrl 异步下载并保存，并发请求自动合并，失败时回退同条目旧缓存。
   */
  async ensureImage(key: string, remoteUrl: string): Promise<string | null> {
    const targetPath = this.getCachePath(key);
    if (existsSync(targetPath) && this.isValidCachedFile(targetPath)) {
      return targetPath;
    }
    if (!remoteUrl) {
      return this.findFallbackCachedFile(key);
    }

    // 同一个图片的下载请求合并
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = this.runWithLimit(async () => {
      if (existsSync(targetPath) && this.isValidCachedFile(targetPath)) {
        return targetPath;
      }
      const downloaded = await this.download(key, remoteUrl, targetPath);
      return downloaded ?? this.findFallbackCachedFile(key);
    }).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async runWithLimit<T>(task: () => Promise<T>): Promise<T> {
    if (this.activeDownloads >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }
    this.activeDownloads += 1;
    try {
      return await task();
    } finally {
      this.activeDownloads -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  private isRetryableError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as {
      code?: string;
      message?: string;
      response?: { status?: number };
    };
    const status = e.response?.status;
    if (status === 429 || status === 502 || status === 503 || status === 504) {
      return true;
    }
    if (e.response) return false;
    const msg = String(e.message ?? '');
    return (
      e.code === 'ECONNRESET' ||
      e.code === 'ETIMEDOUT' ||
      e.code === 'ECONNABORTED' ||
      e.code === 'EAI_AGAIN' ||
      e.code === 'EPIPE' ||
      msg.includes('socket disconnected') ||
      msg.includes('socket hang up') ||
      msg.includes('TLS')
    );
  }

  private async download(key: string, remoteUrl: string, targetPath: string): Promise<string | null> {
    let isPrivate = false;
    try {
      const parsed = new URL(remoteUrl);
      isPrivate = isPrivateHost(parsed.hostname);
    } catch {
      return null;
    }

    let extraHeaders: Record<string, string> = {};
    if (this.resolveHeaders) {
      try {
        extraHeaders = this.resolveHeaders(key, remoteUrl) || {};
      } catch {
        extraHeaders = {};
      }
    }

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let tmpPath: string | null = null;
      try {
        const response = await axios.get(remoteUrl, {
          responseType: 'arraybuffer',
          timeout: this.timeoutMs,
          httpAgent: imageHttpAgent,
          httpsAgent: imageHttpsAgent,
          proxy: isPrivate ? false : undefined,
          headers: {
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            'User-Agent': 'QYPlayer/26.48.01 (Desktop)',
            ...extraHeaders,
          },
        });
        if (response.status === 200 && response.data) {
          const buf = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
          const headers = response.headers as Record<string, string | undefined> | undefined;
          const contentType = headers?.['content-type'] ?? headers?.['Content-Type'];
          if (!isValidImageBuffer(buf, contentType)) {
            return null;
          }
          tmpPath = `${targetPath}.${randomUUID()}.tmp`;
          await writeFile(tmpPath, buf);
          await rename(tmpPath, targetPath);
          tmpPath = null;
          return targetPath;
        }
        return null;
      } catch (err) {
        if (tmpPath) {
          await unlink(tmpPath).catch(() => {});
        }
        if (attempt < this.maxRetries && this.isRetryableError(err)) {
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
          continue;
        }
        return null;
      }
    }
    return null;
  }
}
