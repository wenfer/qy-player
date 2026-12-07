import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import type { Database } from 'better-sqlite3';
import type { LXSourceManager } from './lx-source-manager';
import { resolveSafePublicTarget } from '../security/net-guard';
import type { DownloadTask, LXQuality, OnlineMusicItem } from '../../../shared/types/lx-music';

export interface MusicDownloaderDeps {
  db: Database;
  sourceManager: LXSourceManager;
  onProgress?: (task: DownloadTask) => void;
}

const MAX_CONCURRENT = 2;
const MAX_REDIRECTS = 5;
const MAX_PERSISTED_HISTORY = 50;
const MAX_MUSIC_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const CONFIG_DOWNLOAD_DIR_KEY = 'lx_music.downloadDir';
const CONFIG_DOWNLOAD_HISTORY_KEY = 'lx_music.downloadHistory';

function writeSynchsafe(buf: Buffer, offset: number, value: number): void {
  buf[offset + 3] = value & 0x7f;
  buf[offset + 2] = (value >> 7) & 0x7f;
  buf[offset + 1] = (value >> 14) & 0x7f;
  buf[offset] = (value >> 21) & 0x7f;
}

/** 构造标准 ID3v2.4 标签块（UTF-8 编码 `0x03`，帧长与总长均使用 synchsafe 整数）。 */
export function buildId3v24Header(title: string, artist: string, album: string): Buffer {
  const frames: Buffer[] = [];

  const addFrame = (frameId: string, text: string) => {
    if (!text) return;
    const textBuf = Buffer.from(text, 'utf8');
    // ID3v2.4 中 encoding byte 0x03 = UTF-8
    const payload = Buffer.concat([Buffer.from([0x03]), textBuf]);
    const header = Buffer.alloc(10);
    header.write(frameId, 0, 4, 'ascii');
    writeSynchsafe(header, 4, payload.length);
    header.writeUInt16BE(0, 8);
    frames.push(Buffer.concat([header, payload]));
  };

  addFrame('TIT2', title);
  addFrame('TPE1', artist);
  addFrame('TALB', album);

  const totalFramesLen = frames.reduce((acc, f) => acc + f.length, 0);
  const tagHeader = Buffer.alloc(10);
  tagHeader.write('ID3', 0, 3, 'ascii');
  tagHeader[3] = 0x04; // ID3v2.4
  tagHeader[4] = 0x00;
  tagHeader[5] = 0x00;
  writeSynchsafe(tagHeader, 6, totalFramesLen);

  return Buffer.concat([tagHeader, ...frames]);
}

function sanitizeFileName(name: string): string {
  // 去掉控制字符、非法路径字符及首尾点，规避 Windows 保留设备名并限制长度
  let cleaned = name
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  if (cleaned.length > 80) {
    cleaned = cleaned.slice(0, 80).trim();
  }
  return cleaned || 'untitled';
}

function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export class MusicDownloader {
  private db: Database;
  private sourceManager: LXSourceManager;
  private tasks = new Map<string, DownloadTask>();
  private activeStreams = new Map<string, http.ClientRequest>();
  private cancelledIds = new Set<string>();
  private pendingQueue: string[] = [];
  private runningCount = 0;
  private onProgressCallback?: (task: DownloadTask) => void;

  constructor(deps: MusicDownloaderDeps) {
    this.db = deps.db;
    this.sourceManager = deps.sourceManager;
    this.onProgressCallback = deps.onProgress;
    this.loadHistory();
  }

  public setProgressCallback(cb: (task: DownloadTask) => void): void {
    this.onProgressCallback = cb;
  }

  private upsertConfig(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, unixepoch())
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`
      )
      .run(key, value);
  }

  private loadHistory(): void {
    try {
      const row = this.db
        .prepare('SELECT value FROM app_config WHERE key = ?')
        .get(CONFIG_DOWNLOAD_HISTORY_KEY) as { value: string } | undefined;
      if (!row?.value) return;
      const parsed = JSON.parse(row.value) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const task = item as DownloadTask;
        if (!task.id || !task.track) continue;
        // 重启时把历史记录中未完结的状态收敛为 failed/cancelled，避免假卡在 downloading
        if (task.status === 'pending' || task.status === 'downloading') {
          task.status = 'failed';
          task.speed = '0 KB/s';
          task.error = task.error || '应用退出导致下载中断';
        }
        this.tasks.set(task.id, task);
      }
    } catch {
      // 损坏的历史记录忽略
    }
  }

  private persistHistory(): void {
    try {
      const finished = Array.from(this.tasks.values())
        .filter((t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled')
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_PERSISTED_HISTORY);
      this.upsertConfig(CONFIG_DOWNLOAD_HISTORY_KEY, JSON.stringify(finished));
    } catch {
      // ignore persistence failures
    }
  }

  public getDownloadDir(): string {
    const row = this.db
      .prepare('SELECT value FROM app_config WHERE key = ?')
      .get(CONFIG_DOWNLOAD_DIR_KEY) as { value: string } | undefined;
    if (row?.value && fs.existsSync(row.value)) {
      return row.value;
    }
    const defaultDir = path.join(app.getPath('music'), 'QY-Downloads');
    if (!fs.existsSync(defaultDir)) {
      try {
        fs.mkdirSync(defaultDir, { recursive: true });
      } catch (_) { /* ignore */ }
    }
    return defaultDir;
  }

  public setDownloadDir(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    this.upsertConfig(CONFIG_DOWNLOAD_DIR_KEY, dirPath);
  }

  public getTasks(): DownloadTask[] {
    return Array.from(this.tasks.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  public cancelTask(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;
    if (task.status !== 'pending' && task.status !== 'downloading') {
      return false;
    }

    this.cancelledIds.add(taskId);
    this.pendingQueue = this.pendingQueue.filter((id) => id !== taskId);
    task.status = 'cancelled';
    task.speed = '0 KB/s';

    const req = this.activeStreams.get(taskId);
    if (req) {
      this.activeStreams.delete(taskId);
      req.destroy(new Error('CANCELLED'));
    }

    this.notify(task);
    this.persistHistory();
    this.drainQueue();
    return true;
  }

  public removeTask(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) return false;
    if (task.status === 'pending' || task.status === 'downloading') {
      this.cancelTask(taskId);
    }
    this.tasks.delete(taskId);
    this.cancelledIds.delete(taskId);
    this.persistHistory();
    return true;
  }

  public clearFinishedTasks(): number {
    let removed = 0;
    for (const [id, task] of this.tasks) {
      if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
        this.tasks.delete(id);
        this.cancelledIds.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      this.persistHistory();
    }
    return removed;
  }

  public cancelAll(): void {
    for (const [id, task] of this.tasks) {
      if (task.status === 'pending' || task.status === 'downloading') {
        this.cancelTask(id);
      }
    }
  }

  private notify(task: DownloadTask): void {
    if (this.onProgressCallback) {
      this.onProgressCallback({ ...task });
    }
  }

  public async startDownload(track: OnlineMusicItem, quality: LXQuality = '320k'): Promise<DownloadTask> {
    const taskId = randomUUID();
    const task: DownloadTask = {
      id: taskId,
      track,
      quality,
      status: 'pending',
      progress: 0,
      speed: '0 KB/s',
      downloadedBytes: 0,
      totalBytes: 0,
      createdAt: Date.now(),
    };
    this.tasks.set(taskId, task);
    this.pendingQueue.push(taskId);
    this.notify(task);
    this.drainQueue();
    return task;
  }

  private drainQueue(): void {
    while (this.runningCount < MAX_CONCURRENT && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift();
      if (!nextId) break;
      const task = this.tasks.get(nextId);
      if (!task || this.cancelledIds.has(nextId) || task.status !== 'pending') continue;

      this.runningCount++;
      this.executeDownload(task)
        .catch((err) => {
          if (this.cancelledIds.has(task.id) || task.status === 'cancelled') {
            task.status = 'cancelled';
            task.speed = '0 KB/s';
            this.notify(task);
            return;
          }
          task.status = 'failed';
          task.error = err instanceof Error ? err.message : String(err);
          task.speed = '0 KB/s';
          this.notify(task);
        })
        .finally(() => {
          this.runningCount = Math.max(0, this.runningCount - 1);
          this.persistHistory();
          this.drainQueue();
        });
    }
  }

  private isCancelled(task: DownloadTask): boolean {
    return this.cancelledIds.has(task.id) || task.status === 'cancelled';
  }

  private async executeDownload(task: DownloadTask): Promise<void> {
    if (this.isCancelled(task)) return;

    const { track, quality } = task;
    const resolved = await this.sourceManager.getMusicUrl(
      track.source,
      {
        id: track.id,
        songmid: track.songmid,
        hash: track.hash,
        name: track.name,
        singer: track.singer,
        album: track.album,
      },
      quality
    );

    if (this.isCancelled(task)) return;

    const downloadDir = path.resolve(this.getDownloadDir());
    const isFlac = quality === 'flac' || quality === 'flac24bit' || resolved.url.includes('.flac');
    const ext = isFlac ? '.flac' : '.mp3';

    const safeSinger = sanitizeFileName(track.singer || '未知歌手');
    const safeTitle = sanitizeFileName(track.name || '未知歌曲');
    const fileName = `${safeSinger} - ${safeTitle}${ext}`;
    const targetFilePath = path.resolve(downloadDir, fileName);
    const tempFilePath = path.resolve(downloadDir, `${fileName}.${task.id.slice(0, 8)}.downloading`);
    const dirPrefix = downloadDir.endsWith(path.sep) ? downloadDir : `${downloadDir}${path.sep}`;
    if (!targetFilePath.startsWith(dirPrefix) || !tempFilePath.startsWith(dirPrefix)) {
      throw new Error('下载目标路径越界');
    }

    task.status = 'downloading';
    this.notify(task);

    const doRequest = async (streamUrl: string, headers: Record<string, string>, redirectCount = 0): Promise<void> => {
      if (this.isCancelled(task)) return;
      if (redirectCount > MAX_REDIRECTS) {
        throw new Error('下载链接跳转次数过多');
      }

      const { url: parsed, pinnedAddress, pinnedFamily } = await resolveSafePublicTarget(streamUrl);
      if (this.isCancelled(task)) return;

      await new Promise<void>((resolve, reject) => {
        const lib = parsed.protocol === 'https:' ? https : http;
        const req = lib.get(
          parsed,
          {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36',
              Referer: parsed.origin,
              ...headers,
            },
            timeout: 30000,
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
                nextUrl = new URL(res.headers.location, parsed).toString();
              } catch {
                reject(new Error('下载跳转地址无效'));
                return;
              }
              const nextHeaders = { ...headers };
              if (new URL(nextUrl).origin !== parsed.origin) {
                delete nextHeaders.authorization;
                delete nextHeaders.Authorization;
                delete nextHeaders.cookie;
                delete nextHeaders.Cookie;
              }
              doRequest(nextUrl, nextHeaders, redirectCount + 1).then(resolve, reject);
              return;
            }

            if (res.statusCode && res.statusCode >= 400) {
              res.resume();
              reject(new Error(`下载响应 HTTP ${res.statusCode}`));
              return;
            }

            const totalBytes = Number(res.headers['content-length'] || 0);
            if (totalBytes > MAX_MUSIC_DOWNLOAD_BYTES) {
              res.resume();
              reject(new Error('下载文件超出 500MB 上限'));
              return;
            }
            task.totalBytes = totalBytes;

            const fileStream = fs.createWriteStream(tempFilePath);
            let downloaded = 0;
            let lastSampleTime = Date.now();
            let lastSampleBytes = 0;
            let headerChecked = isFlac;
            const headChunks: Buffer[] = [];
            let headLen = 0;
            let failedOrCancelled = false;

            const cleanupTemp = () => {
              try {
                if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
              } catch (_) { /* ignore */ }
            };

            const writeToFile = (buf: Buffer) => {
              if (!fileStream.write(buf)) {
                res.pause();
                fileStream.once('drain', () => {
                  if (!failedOrCancelled) res.resume();
                });
              }
            };

            const flushHeadBuffer = (hasMoreData: boolean) => {
              if (headerChecked) return;
              const combined = Buffer.concat(headChunks);
              if (combined.length < 3 && hasMoreData) return;
              headerChecked = true;
              const hasExistingId3 =
                combined.length >= 3 &&
                combined[0] === 0x49 &&
                combined[1] === 0x44 &&
                combined[2] === 0x33; // 'ID3'
              if (!hasExistingId3) {
                const id3Tag = buildId3v24Header(track.name, track.singer, track.album);
                writeToFile(id3Tag);
              }
              if (combined.length > 0) {
                writeToFile(combined);
              }
              headChunks.length = 0;
            };

            res.on('data', (chunk: Buffer) => {
              if (this.isCancelled(task)) {
                failedOrCancelled = true;
                req.destroy(new Error('CANCELLED'));
                return;
              }
              downloaded += chunk.length;
              if (downloaded > MAX_MUSIC_DOWNLOAD_BYTES) {
                failedOrCancelled = true;
                this.activeStreams.delete(task.id);
                fileStream.destroy();
                cleanupTemp();
                req.destroy(new Error('下载文件超出 500MB 上限'));
                reject(new Error('下载文件超出 500MB 上限'));
                return;
              }
              task.downloadedBytes = downloaded;
              if (totalBytes > 0) {
                task.progress = Math.min(100, Math.round((downloaded / totalBytes) * 100));
              }

              if (!headerChecked) {
                headChunks.push(chunk);
                headLen += chunk.length;
                if (headLen >= 3) {
                  flushHeadBuffer(true);
                }
              } else {
                writeToFile(chunk);
              }

              const now = Date.now();
              if (now - lastSampleTime >= 800) {
                const bytesInInterval = downloaded - lastSampleBytes;
                const timeInSeconds = (now - lastSampleTime) / 1000;
                task.speed = formatSpeed(bytesInInterval / timeInSeconds);
                lastSampleTime = now;
                lastSampleBytes = downloaded;
                this.notify(task);
              }
            });

            res.on('end', () => {
              if (!headerChecked) {
                flushHeadBuffer(false);
              }
              fileStream.end();
            });

            res.on('error', (err) => {
              failedOrCancelled = true;
              this.activeStreams.delete(task.id);
              fileStream.destroy();
              cleanupTemp();
              reject(err);
            });

            fileStream.on('finish', () => {
              this.activeStreams.delete(task.id);
              if (this.isCancelled(task)) {
                cleanupTemp();
                resolve();
                return;
              }
              fileStream.close(() => {
                try {
                  if (fs.existsSync(targetFilePath)) {
                    fs.unlinkSync(targetFilePath);
                  }
                  fs.renameSync(tempFilePath, targetFilePath);
                  task.status = 'completed';
                  task.progress = 100;
                  task.speed = '0 KB/s';
                  task.filePath = targetFilePath;
                  task.completedAt = Date.now();
                  this.notify(task);
                  resolve();
                } catch (renameErr) {
                  cleanupTemp();
                  reject(renameErr);
                }
              });
            });

            fileStream.on('error', (err) => {
              failedOrCancelled = true;
              this.activeStreams.delete(task.id);
              cleanupTemp();
              reject(err);
            });
          }
        );

        this.activeStreams.set(task.id, req);

        req.on('error', (err) => {
          this.activeStreams.delete(task.id);
          try {
            if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
          } catch (_) { /* ignore */ }
          reject(err);
        });

        req.on('timeout', () => {
          req.destroy(new Error('下载连接超时'));
        });
      });
    };

    await doRequest(resolved.url, resolved.headers || {});
  }
}
