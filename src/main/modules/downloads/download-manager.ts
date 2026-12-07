import {
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { extname, join, resolve } from 'node:path';
import type Database from 'better-sqlite3';
import type { MediaRef } from '../../../shared/types/catalog';
import { createHttpsAgentPair, pickHttpsAgent } from '../security/net-guard';

const downloadHttpsAgents = createHttpsAgentPair({ keepAlive: true, maxSockets: 8 });
const DOWNLOAD_SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'x-emby-token',
  'x-emby-authorization',
  'x-mediabrowser-token',
]);

function stripDownloadSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!DOWNLOAD_SENSITIVE_HEADERS.has(k.toLowerCase())) {
      out[k] = v;
    }
  }
  return out;
}

export const MAX_CONCURRENT_DOWNLOADS = 2;

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface OfflineDownloadRecord {
  id: number;
  provider: string;
  ownerId: number;
  itemId: string;
  seriesId?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  mediaSourceId?: string;
  title: string;
  filePath: string;
  totalBytes: number;
  downloadedBytes: number;
  status: DownloadStatus;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueDownloadInput {
  ref: MediaRef;
  title: string;
  seriesId?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  mediaSourceId?: string;
  fileExt?: string;
}

export interface DownloadStreamResponse {
  statusCode: number;
  contentLength: number;
  acceptsRanges: boolean;
  stream: NodeJS.ReadableStream;
  abort: () => void;
}

export interface DownloadManagerDeps {
  getDownloadDir: () => string;
  getQuotaBytes?: () => number;
  resolveTarget: (input: {
    ref: MediaRef;
    mediaSourceId?: string;
  }) => Promise<{ url: string; headers?: Record<string, string>; title?: string }>;
  openStream?: (args: {
    url: string;
    headers?: Record<string, string>;
    rangeStart: number;
    signal: AbortSignal;
  }) => Promise<DownloadStreamResponse>;
  onProgress?: (record: OfflineDownloadRecord) => void;
}

interface RawDownloadRow {
  id: number;
  provider: string;
  owner_id: number;
  item_id: string;
  series_id: string | null;
  series_name: string | null;
  season_number: number | null;
  episode_number: number | null;
  media_source_id?: string | null;
  title: string;
  file_path: string;
  total_bytes: number;
  downloaded_bytes: number;
  status: DownloadStatus;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

function rowToRecord(row: RawDownloadRow): OfflineDownloadRecord {
  return {
    id: row.id,
    provider: row.provider,
    ownerId: row.owner_id,
    itemId: row.item_id,
    ...(row.series_id ? { seriesId: row.series_id } : {}),
    ...(row.series_name ? { seriesName: row.series_name } : {}),
    ...(row.season_number !== null ? { seasonNumber: row.season_number } : {}),
    ...(row.episode_number !== null ? { episodeNumber: row.episode_number } : {}),
    ...(row.media_source_id ? { mediaSourceId: row.media_source_id } : {}),
    title: row.title,
    filePath: row.file_path,
    totalBytes: row.total_bytes,
    downloadedBytes: row.downloaded_bytes,
    status: row.status,
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function refOwnerKey(ref: MediaRef): { provider: string; ownerId: number; itemId: string } {
  const ownerId = 'serverId' in ref ? ref.serverId : ref.sourceId;
  return { provider: ref.provider, ownerId, itemId: ref.itemId };
}

export function sanitizeDownloadFileName(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'media').slice(0, 140);
}

/** 离线优先解析：命中已完成且本地文件存在的缓存时直接返回真实磁盘路径。 */
export function getCompletedOfflineFile(db: Database.Database, ref: MediaRef): OfflineDownloadRecord | null {
  const { provider, ownerId, itemId } = refOwnerKey(ref);
  const row = db
    .prepare(
      `SELECT * FROM offline_downloads WHERE provider = ? AND owner_id = ? AND item_id = ? AND status = 'completed'`
    )
    .get(provider, ownerId, itemId) as RawDownloadRow | undefined;
  if (!row || !existsSync(row.file_path)) return null;
  return rowToRecord(row);
}

async function defaultOpenStream(args: {
  url: string;
  headers?: Record<string, string>;
  rangeStart: number;
  signal: AbortSignal;
}): Promise<DownloadStreamResponse> {
  const fetchHop = (
    urlStr: string,
    baseHeaders: Record<string, string>,
    redirectsLeft: number
  ): Promise<DownloadStreamResponse> =>
    new Promise((resolvePromise, reject) => {
      if (args.signal.aborted) {
        reject(new Error('ABORTED'));
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(urlStr);
      } catch {
        reject(new Error('下载地址无效'));
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reject(new Error('仅支持 http/https 下载协议'));
        return;
      }
      const isHttps = parsed.protocol === 'https:';
      const reqHeaders: Record<string, string> = { ...baseHeaders };
      if (args.rangeStart > 0) {
        reqHeaders.Range = `bytes=${args.rangeStart}-`;
      }
      const req = (isHttps ? httpsRequest : http.request)(
        parsed,
        {
          method: 'GET',
          headers: reqHeaders,
          timeout: 20000,
          ...(isHttps ? { agent: pickHttpsAgent(parsed.toString(), downloadHttpsAgents) } : {}),
        },
        (res: IncomingMessage) => {
          const code = res.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
            res.resume();
            let nextParsed: URL;
            try {
              nextParsed = new URL(res.headers.location, parsed);
            } catch {
              reject(new Error('下载重定向地址无效'));
              return;
            }
            if (nextParsed.protocol !== 'http:' && nextParsed.protocol !== 'https:') {
              reject(new Error('下载重定向协议不受支持'));
              return;
            }
            const nextHeaders =
              nextParsed.origin !== parsed.origin
                ? stripDownloadSensitiveHeaders(baseHeaders)
                : { ...baseHeaders };
            void fetchHop(nextParsed.toString(), nextHeaders, redirectsLeft - 1).then(resolvePromise, reject);
            return;
          }
          if (code < 200 || code >= 300) {
            res.resume();
            reject(new Error(`下载请求失败 (HTTP ${code})`));
            return;
          }
          const rawLen = Number(res.headers['content-length'] ?? 0);
          const acceptsRanges =
            code === 206 || String(res.headers['accept-ranges'] ?? '').toLowerCase() === 'bytes';
          let totalBytes = Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 0;
          if (code === 206 && res.headers['content-range']) {
            const m = /\/(\d+)$/.exec(res.headers['content-range']);
            if (m) totalBytes = Number(m[1]);
          } else if (code === 206 && totalBytes > 0) {
            totalBytes += args.rangeStart;
          }
          resolvePromise({
            statusCode: code,
            contentLength: totalBytes,
            acceptsRanges,
            stream: res,
            abort: () => req.destroy(),
          });
        }
      );

      const onAbort = (): void => {
        req.destroy(new Error('ABORTED'));
      };
      args.signal.addEventListener('abort', onAbort, { once: true });
      req.on('close', () => {
        args.signal.removeEventListener('abort', onAbort);
      });
      req.on('timeout', () => req.destroy(new Error('下载请求超时')));
      req.on('error', reject);
      req.end();
    });

  return fetchHop(args.url, { ...(args.headers ?? {}) }, 5);
}

/**
 * 离线下载队列管理器（QYP4-023）：
 * - .part 临时文件 + HTTP Range 断点续传，落盘完成才原子 rename；
 * - 并发上限 ≤ 2；
 * - 支持单片、整季批量入队、磁盘配额校验与暂停/恢复/删除清理。
 */
export class OfflineDownloadManager {
  private readonly db: Database.Database;
  private readonly deps: DownloadManagerDeps;
  private readonly activeControllers = new Map<number, AbortController>();
  private readonly inflightIds = new Set<number>();
  private scheduling = false;

  constructor(db: Database.Database, deps: DownloadManagerDeps) {
    this.db = db;
    this.deps = deps;
  }

  /** 应用冷启动时将遗留的 downloading 任务恢复为 paused，校准已落盘 .part 字节数。 */
  reconcileInterrupted(): void {
    const stale = this.db
      .prepare(`SELECT * FROM offline_downloads WHERE status = 'downloading'`)
      .all() as RawDownloadRow[];
    for (const row of stale) {
      const partPath = `${row.file_path}.part`;
      const size = existsSync(partPath) ? statSync(partPath).size : 0;
      this.db
        .prepare(
          `UPDATE offline_downloads SET status = 'paused', downloaded_bytes = ?, updated_at = unixepoch() WHERE id = ?`
        )
        .run(size, row.id);
    }
  }

  list(): OfflineDownloadRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM offline_downloads ORDER BY created_at DESC, id DESC`)
      .all() as RawDownloadRow[];
    return rows.map(rowToRecord);
  }

  get(id: number): OfflineDownloadRecord | null {
    const row = this.db.prepare(`SELECT * FROM offline_downloads WHERE id = ?`).get(id) as
      | RawDownloadRow
      | undefined;
    return row ? rowToRecord(row) : null;
  }

  getStats(): { downloadDir: string; usedBytes: number; quotaBytes: number } {
    const rows = this.db
      .prepare(`SELECT status, file_path, downloaded_bytes, total_bytes FROM offline_downloads`)
      .all() as Array<{ status: DownloadStatus; file_path: string; downloaded_bytes: number; total_bytes: number }>;
    let usedBytes = 0;
    for (const r of rows) {
      if (r.status === 'completed' && existsSync(r.file_path)) {
        usedBytes += statSync(r.file_path).size;
      } else if (existsSync(`${r.file_path}.part`)) {
        usedBytes += statSync(`${r.file_path}.part`).size;
      } else {
        usedBytes += r.downloaded_bytes;
      }
    }
    return {
      downloadDir: this.deps.getDownloadDir(),
      usedBytes,
      quotaBytes: this.deps.getQuotaBytes?.() ?? 0,
    };
  }

  enqueue(items: EnqueueDownloadInput[]): { enqueued: OfflineDownloadRecord[]; skipped: number } {
    const stats = this.getStats();
    if (stats.quotaBytes > 0 && stats.usedBytes >= stats.quotaBytes) {
      throw new Error('离线缓存磁盘配额已满，请清理旧缓存或调整配额上限');
    }
    const baseDir = resolve(this.deps.getDownloadDir());
    mkdirSync(baseDir, { recursive: true });

    const enqueued: OfflineDownloadRecord[] = [];
    let skipped = 0;

    for (const item of items) {
      const { provider, ownerId, itemId } = refOwnerKey(item.ref);
      const existing = this.db
        .prepare(`SELECT * FROM offline_downloads WHERE provider = ? AND owner_id = ? AND item_id = ?`)
        .get(provider, ownerId, itemId) as RawDownloadRow | undefined;

      if (existing && (existing.status === 'completed' || existing.status === 'downloading' || existing.status === 'queued')) {
        if (existing.status === 'completed' && !existsSync(existing.file_path)) {
          // 缓存文件已被外部删除：允许重新入队
        } else {
          skipped += 1;
          continue;
        }
      }

      const safeTitle = sanitizeDownloadFileName(item.title);
      const epTag =
        item.seasonNumber !== undefined && item.episodeNumber !== undefined
          ? `S${String(item.seasonNumber).padStart(2, '0')}E${String(item.episodeNumber).padStart(2, '0')}_`
          : '';
      const rawExt = item.fileExt || extname(itemId) || '.mp4';
      const ext = /^\.[a-zA-Z0-9]{1,8}$/.test(rawExt) ? rawExt : '.mp4';
      const targetName = `${provider}_${ownerId}_${sanitizeDownloadFileName(`${epTag}${safeTitle}`)}_${sanitizeDownloadFileName(itemId).slice(-12)}${ext}`;
      const filePath = join(baseDir, targetName);

      if (existing) {
        this.db
          .prepare(
            `UPDATE offline_downloads
                SET title = ?, file_path = ?, media_source_id = ?, status = 'queued', error_message = NULL, updated_at = unixepoch()
              WHERE id = ?`
          )
          .run(item.title, filePath, item.mediaSourceId ?? null, existing.id);
        const updated = this.get(existing.id);
        if (updated) enqueued.push(updated);
      } else {
        const res = this.db
          .prepare(
            `INSERT INTO offline_downloads
              (provider, owner_id, item_id, series_id, series_name, season_number, episode_number, media_source_id, title, file_path, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')`
          )
          .run(
            provider,
            ownerId,
            itemId,
            item.seriesId ?? null,
            item.seriesName ?? null,
            item.seasonNumber ?? null,
            item.episodeNumber ?? null,
            item.mediaSourceId ?? null,
            item.title,
            filePath
          );
        const inserted = this.get(Number(res.lastInsertRowid));
        if (inserted) enqueued.push(inserted);
      }
    }

    this.schedule();
    return { enqueued, skipped };
  }

  pause(id: number): OfflineDownloadRecord | null {
    const controller = this.activeControllers.get(id);
    if (controller) {
      controller.abort();
      this.activeControllers.delete(id);
    }
    this.db
      .prepare(`UPDATE offline_downloads SET status = 'paused', updated_at = unixepoch() WHERE id = ? AND status IN ('queued', 'downloading')`)
      .run(id);
    const rec = this.get(id);
    if (rec) this.deps.onProgress?.(rec);
    return rec;
  }

  resume(id: number): OfflineDownloadRecord | null {
    const existing = this.get(id);
    if (!existing || existing.status === 'completed') return existing;
    this.db
      .prepare(`UPDATE offline_downloads SET status = 'queued', error_message = NULL, updated_at = unixepoch() WHERE id = ?`)
      .run(id);
    const rec = this.get(id);
    if (rec) this.deps.onProgress?.(rec);
    this.schedule();
    return rec;
  }

  remove(id: number): boolean {
    const controller = this.activeControllers.get(id);
    if (controller) {
      controller.abort();
      this.activeControllers.delete(id);
    }
    const rec = this.get(id);
    if (!rec) return false;
    this.db.prepare(`DELETE FROM offline_downloads WHERE id = ?`).run(id);
    rmSync(`${rec.filePath}.part`, { force: true });
    rmSync(rec.filePath, { force: true });
    return true;
  }

  schedule(): void {
    if (this.scheduling) return;
    this.scheduling = true;
    try {
      while (this.inflightIds.size < MAX_CONCURRENT_DOWNLOADS) {
        const nextRow = this.db
          .prepare(`SELECT * FROM offline_downloads WHERE status = 'queued' ORDER BY created_at ASC, id ASC LIMIT 1`)
          .get() as RawDownloadRow | undefined;
        if (!nextRow) break;
        if (this.inflightIds.has(nextRow.id)) break;
        this.inflightIds.add(nextRow.id);
        this.db
          .prepare(`UPDATE offline_downloads SET status = 'downloading', error_message = NULL, updated_at = unixepoch() WHERE id = ?`)
          .run(nextRow.id);
        const started = this.get(nextRow.id);
        if (started) this.deps.onProgress?.(started);
        void this.runDownload(nextRow.id);
      }
    } finally {
      this.scheduling = false;
    }
  }

  private async runDownload(id: number): Promise<void> {
    const row = this.get(id);
    if (!row || row.status !== 'downloading') return;

    const controller = new AbortController();
    this.activeControllers.set(id, controller);

    const ref = this.buildRef(row);
    const partPath = `${row.filePath}.part`;
    mkdirSync(resolve(row.filePath, '..'), { recursive: true });
    const existingBytes = existsSync(partPath) ? statSync(partPath).size : 0;

    try {
      const target = await this.deps.resolveTarget({
        ref,
        ...(row.mediaSourceId ? { mediaSourceId: row.mediaSourceId } : {}),
      });
      if (controller.signal.aborted) return;

      const openStream = this.deps.openStream ?? defaultOpenStream;
      const response = await openStream({
        url: target.url,
        headers: target.headers,
        rangeStart: existingBytes,
        signal: controller.signal,
      });

      const isAppend = existingBytes > 0 && response.statusCode === 206;
      let downloaded = isAppend ? existingBytes : 0;
      const totalBytes = response.contentLength || row.totalBytes || 0;

      this.db
        .prepare(
          `UPDATE offline_downloads SET total_bytes = ?, downloaded_bytes = ?, updated_at = unixepoch() WHERE id = ?`
        )
        .run(totalBytes, downloaded, id);

      const quotaBytes = this.deps.getQuotaBytes?.() ?? 0;
      if (quotaBytes > 0 && totalBytes > 0) {
        const stats = this.getStats();
        const projected = stats.usedBytes - existingBytes + totalBytes;
        if (projected > quotaBytes) {
          response.abort();
          throw new Error('预计文件体积超出离线配额上限');
        }
      }

      const writeStream = createWriteStream(partPath, { flags: isAppend ? 'a' : 'w' });
      let lastEmit = 0;

      await new Promise<void>((resolveWrite, rejectWrite) => {
        const onAbort = (): void => {
          response.abort();
          writeStream.end(() => rejectWrite(new Error('ABORTED')));
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });

        response.stream.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          if (!writeStream.write(chunk)) {
            response.stream.pause?.();
            writeStream.once('drain', () => response.stream.resume?.());
          }
          const now = Date.now();
          if (now - lastEmit >= 400) {
            lastEmit = now;
            this.db
              .prepare(`UPDATE offline_downloads SET downloaded_bytes = ?, updated_at = unixepoch() WHERE id = ?`)
              .run(downloaded, id);
            const updated = this.get(id);
            if (updated) this.deps.onProgress?.(updated);
          }
        });

        response.stream.on('end', () => {
          controller.signal.removeEventListener('abort', onAbort);
          writeStream.end(() => resolveWrite());
        });

        response.stream.on('error', (err: Error) => {
          controller.signal.removeEventListener('abort', onAbort);
          writeStream.end(() => rejectWrite(err));
        });

        writeStream.on('error', (err: Error) => {
          controller.signal.removeEventListener('abort', onAbort);
          response.abort();
          rejectWrite(err);
        });
      });

      const currentAfter = this.get(id);
      if (!currentAfter || currentAfter.status !== 'downloading') return;

      renameSync(partPath, row.filePath);
      const finalBytes = existsSync(row.filePath) ? statSync(row.filePath).size : downloaded;
      this.inflightIds.delete(id);
      this.activeControllers.delete(id);
      this.db
        .prepare(
          `UPDATE offline_downloads
              SET status = 'completed', total_bytes = ?, downloaded_bytes = ?, error_message = NULL, updated_at = unixepoch()
            WHERE id = ?`
        )
        .run(Math.max(totalBytes, finalBytes), finalBytes, id);
      const completed = this.get(id);
      if (completed) this.deps.onProgress?.(completed);
    } catch (err) {
      this.inflightIds.delete(id);
      this.activeControllers.delete(id);
      const latest = this.get(id);
      if (!latest || latest.status === 'paused' || latest.status === 'canceled') return;
      if (controller.signal.aborted || (err instanceof Error && err.message === 'ABORTED')) {
        const partBytes = existsSync(partPath) ? statSync(partPath).size : latest.downloadedBytes;
        this.db
          .prepare(`UPDATE offline_downloads SET status = 'paused', downloaded_bytes = ?, updated_at = unixepoch() WHERE id = ?`)
          .run(partBytes, id);
        const paused = this.get(id);
        if (paused) this.deps.onProgress?.(paused);
        return;
      }
      const message = err instanceof Error ? err.message : '离线下载失败';
      const partBytes = existsSync(partPath) ? statSync(partPath).size : latest.downloadedBytes;
      this.db
        .prepare(
          `UPDATE offline_downloads SET status = 'failed', downloaded_bytes = ?, error_message = ?, updated_at = unixepoch() WHERE id = ?`
        )
        .run(partBytes, message, id);
      const failed = this.get(id);
      if (failed) this.deps.onProgress?.(failed);
    } finally {
      this.inflightIds.delete(id);
      this.activeControllers.delete(id);
      this.schedule();
    }
  }

  /** 应用退出前中止所有正在传输的连接，并把进行中的任务标记为暂停。 */
  pauseAllActive(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
    try {
      this.db
        .prepare(
          `UPDATE offline_downloads SET status = 'paused', updated_at = unixepoch() WHERE status = 'downloading'`
        )
        .run();
    } catch {
      // ignore if db already closing
    }
  }

  private buildRef(row: OfflineDownloadRecord): MediaRef {
    if (row.provider === 'jellyfin' || row.provider === 'emby' || row.provider === 'subsonic') {
      return { provider: row.provider, serverId: row.ownerId, itemId: row.itemId };
    }
    return {
      provider: row.provider as 'catalog' | 'music' | 'openlist' | 'webdav-tree' | '115',
      sourceId: row.ownerId,
      itemId: row.itemId,
    };
  }
}
