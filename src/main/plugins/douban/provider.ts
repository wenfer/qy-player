import https from 'node:https';
import type Database from 'better-sqlite3';
import type { Storage } from '../../modules/storage/db';
import { decodeConfigValue, encodeConfigValue } from '../../modules/storage/config-value';
import {
  DOUBAN_CACHE_TTL_SEC,
  DOUBAN_MIN_INTERVAL_MS,
  DOUBAN_PLUGIN_ID,
  validateDoubanDetailLd,
  validateDoubanSuggestPayload,
  type DoubanDetailData,
} from './types';

export const DOUBAN_ENABLED_CONFIG_KEY = 'plugins.douban.enabled';
export const DOUBAN_TRIPPED_CONFIG_KEY = 'plugins.douban.trippedReason';

export interface DoubanHttpDeps {
  httpGetText?: (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<{
    status: number;
    text: string;
  }>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
}

export interface DoubanStatus {
  enabled: boolean;
  experimental: true;
  trippedReason: string | null;
  cacheEntries: number;
}

export type DoubanLookupResult =
  | { ok: true; data: DoubanDetailData | null; fromCache: boolean }
  | { ok: false; code: 'DISABLED' | 'UPSTREAM_CHANGED' | 'RATE_LIMITED' | 'NETWORK_ERROR'; message: string };

const DOUBAN_MAX_RESPONSE_BYTES = 1024 * 1024;

async function defaultHttpGetText(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  redirectCount = 0
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      urlStr,
      { headers, timeout: timeoutMs },
      (res) => {
        if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400) {
          const loc = res.headers.location ?? '';
          res.resume();
          if (redirectCount >= 3) {
            reject(new Error('豆瓣公开页重定向次数过多'));
            return;
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(loc, urlStr);
            if (nextUrl.hostname.toLowerCase() !== 'movie.douban.com') {
              reject(new Error('豆瓣公开页禁止跳转到外部域名'));
              return;
            }
          } catch {
            reject(new Error('豆瓣公开页重定向无效'));
            return;
          }
          resolve(defaultHttpGetText(nextUrl.toString(), headers, timeoutMs, redirectCount + 1));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > DOUBAN_MAX_RESPONSE_BYTES) {
            req.destroy(new Error('豆瓣响应体积超过 1MB 上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('豆瓣公开页请求超时')));
    req.on('error', reject);
  });
}

/**
 * 豆瓣实验性评分/短评读取器（严格遵循 ADR-0006）：
 * - 默认关闭（需在设置中显式启用实验性插件）；
 * - 公开只读（不携带 Cookie，不绕过任何风控）；
 * - 串行队列间隔 ≥3000ms；
 * - 命中 plugin_cache 30 天强缓存时零网络请求；
 * - 契约校验失败触发 UPSTREAM_CHANGED 自动熔断并停发请求。
 */
export class DoubanExperimentalProvider {
  private readonly db: Database.Database;
  private readonly storage: Storage;
  private readonly httpGetText: NonNullable<DoubanHttpDeps['httpGetText']>;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minIntervalMs: number;
  private lastRequestAt = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(db: Database.Database, storage: Storage, deps?: DoubanHttpDeps) {
    this.db = db;
    this.storage = storage;
    this.httpGetText = deps?.httpGetText ?? defaultHttpGetText;
    this.now = deps?.now ?? (() => Date.now());
    this.sleep = deps?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.minIntervalMs = Math.max(DOUBAN_MIN_INTERVAL_MS, deps?.minIntervalMs ?? DOUBAN_MIN_INTERVAL_MS);
  }

  isEnabled(): boolean {
    return decodeConfigValue(this.storage.getConfig(DOUBAN_ENABLED_CONFIG_KEY)) === true;
  }

  setEnabled(enabled: boolean): DoubanStatus {
    this.storage.setConfig(DOUBAN_ENABLED_CONFIG_KEY, encodeConfigValue(Boolean(enabled)));
    return this.getStatus();
  }

  getTrippedReason(): string | null {
    const val = decodeConfigValue(this.storage.getConfig(DOUBAN_TRIPPED_CONFIG_KEY));
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  }

  resetBreaker(): DoubanStatus {
    this.storage.setConfig(DOUBAN_TRIPPED_CONFIG_KEY, encodeConfigValue(''));
    return this.getStatus();
  }

  clearCache(): DoubanStatus {
    this.db.prepare(`DELETE FROM plugin_cache WHERE plugin = ?`).run(DOUBAN_PLUGIN_ID);
    return this.getStatus();
  }

  getStatus(): DoubanStatus {
    const row = this.db
      .prepare(`SELECT COUNT(*) as cnt FROM plugin_cache WHERE plugin = ?`)
      .get(DOUBAN_PLUGIN_ID) as { cnt: number };
    return {
      enabled: this.isEnabled(),
      experimental: true,
      trippedReason: this.getTrippedReason(),
      cacheEntries: row?.cnt ?? 0,
    };
  }

  private readCache(key: string): DoubanDetailData | null {
    const nowSec = Math.floor(this.now() / 1000);
    const row = this.db
      .prepare(`SELECT value, expiry FROM plugin_cache WHERE plugin = ? AND key = ?`)
      .get(DOUBAN_PLUGIN_ID, key) as { value: string; expiry: number } | undefined;
    if (!row || row.expiry <= nowSec) return null;
    try {
      return JSON.parse(row.value) as DoubanDetailData;
    } catch {
      return null;
    }
  }

  private writeCache(key: string, data: DoubanDetailData): void {
    const expiry = Math.floor(this.now() / 1000) + DOUBAN_CACHE_TTL_SEC;
    this.db
      .prepare(
        `INSERT INTO plugin_cache (plugin, key, value, expiry, updated_at)
         VALUES (?, ?, ?, ?, unixepoch())
         ON CONFLICT(plugin, key) DO UPDATE SET
           value = excluded.value,
           expiry = excluded.expiry,
           updated_at = unixepoch()`
      )
      .run(DOUBAN_PLUGIN_ID, key, JSON.stringify(data), expiry);
  }

  private serializedGet(url: string): Promise<{ status: number; text: string }> {
    const task = async (): Promise<{ status: number; text: string }> => {
      const gap = this.now() - this.lastRequestAt;
      if (this.lastRequestAt > 0 && gap < this.minIntervalMs) {
        await this.sleep(this.minIntervalMs - gap);
      }
      this.lastRequestAt = this.now();
      return this.httpGetText(
        url,
        {
          'User-Agent': 'QY-Player/1.5 (Public Metadata Reader)',
          Accept: 'application/json, text/html',
        },
        8000
      );
    };
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private tripCircuitBreaker(reason: string): void {
    this.storage.setConfig(DOUBAN_TRIPPED_CONFIG_KEY, encodeConfigValue(reason));
  }

  async lookupByTitle(input: { title: string; year?: number }): Promise<DoubanLookupResult> {
    if (!this.isEnabled()) {
      return { ok: false, code: 'DISABLED', message: '豆瓣实验插件当前为默认关闭状态' };
    }
    const tripped = this.getTrippedReason();
    if (tripped) {
      return { ok: false, code: 'UPSTREAM_CHANGED', message: `豆瓣插件已熔断：${tripped}` };
    }
    const cleanTitle = input.title.trim();
    if (!cleanTitle) {
      return { ok: true, data: null, fromCache: true };
    }
    const cacheKey = `title:${cleanTitle.toLowerCase()}:${input.year ?? ''}`;
    const cached = this.readCache(cacheKey);
    if (cached) {
      return { ok: true, data: cached, fromCache: true };
    }

    try {
      const suggestUrl = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(cleanTitle)}`;
      const suggestRes = await this.serializedGet(suggestUrl);
      if (suggestRes.status === 403 || suggestRes.status === 429) {
        return { ok: false, code: 'RATE_LIMITED', message: `豆瓣限流 (HTTP ${suggestRes.status})，稍后再试` };
      }
      if (suggestRes.status < 200 || suggestRes.status >= 300) {
        return { ok: false, code: 'NETWORK_ERROR', message: `豆瓣搜索返回 HTTP ${suggestRes.status}` };
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(suggestRes.text);
      } catch {
        const reason = '豆瓣搜索返回已非 JSON 格式';
        this.tripCircuitBreaker(reason);
        return { ok: false, code: 'UPSTREAM_CHANGED', message: reason };
      }

      const validatedSuggest = validateDoubanSuggestPayload(rawJson);
      if (!validatedSuggest.ok) {
        this.tripCircuitBreaker(validatedSuggest.reason);
        return { ok: false, code: 'UPSTREAM_CHANGED', message: validatedSuggest.reason };
      }

      const candidates = validatedSuggest.data;
      if (candidates.length === 0) {
        return { ok: true, data: null, fromCache: false };
      }
      const best =
        (input.year ? candidates.find((c) => c.year === String(input.year)) : undefined) ?? candidates[0];
      if (!/^\d+$/.test(best.id)) {
        const reason = `豆瓣条目 ID 格式异常: ${best.id}`;
        this.tripCircuitBreaker(reason);
        return { ok: false, code: 'UPSTREAM_CHANGED', message: reason };
      }

      const detailRes = await this.serializedGet(`https://movie.douban.com/subject/${best.id}/`);
      if (detailRes.status === 403 || detailRes.status === 429) {
        return { ok: false, code: 'RATE_LIMITED', message: `豆瓣详情页限流 (HTTP ${detailRes.status})` };
      }
      if (detailRes.status < 200 || detailRes.status >= 300) {
        return { ok: false, code: 'NETWORK_ERROR', message: `豆瓣详情返回 HTTP ${detailRes.status}` };
      }

      const validatedDetail = validateDoubanDetailLd(best.id, detailRes.text);
      if (!validatedDetail.ok) {
        this.tripCircuitBreaker(validatedDetail.reason);
        return { ok: false, code: 'UPSTREAM_CHANGED', message: validatedDetail.reason };
      }

      this.writeCache(cacheKey, validatedDetail.data);
      return { ok: true, data: validatedDetail.data, fromCache: false };
    } catch (e) {
      return { ok: false, code: 'NETWORK_ERROR', message: e instanceof Error ? e.message : '请求豆瓣公开页失败' };
    }
  }
}
