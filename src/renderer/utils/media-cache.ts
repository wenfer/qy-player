/**
 * 媒体库静态数据缓存与 SWR (Stale-While-Revalidate) 辅助工具。
 * 将首页继续观看、最近添加、媒体库卡片以及浏览页首屏条目持久化到本地存储。
 * 进入页面时先瞬间呈现已缓存内容（0ms 秒开），后台异步静默校验更新；
 * 在网络抖动、超时或离线状态下保留已有展示，防止白屏与长时间等待。
 */
import type { MediaItem } from '../components/HorizontalRow';

export interface CachedLibraryRow {
  viewId: string;
  rawViewId: string;
  serverId: number;
  title: string;
  collectionType: string;
  viewImageUrl?: string;
  viewThumbUrl?: string;
  items: MediaItem[];
}

export interface HomeCachePayload {
  continueWatching?: MediaItem[];
  recentAdditions?: MediaItem[];
  libraryRows?: CachedLibraryRow[];
  timestamp: number;
}

const HOME_CACHE_KEY = 'qy_cache_home_v1';
const LIB_CACHE_PREFIX = 'qy_cache_lib_v1_';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_LIB_CACHE_ENTRIES = 10;

interface LibraryCacheEnvelope {
  items: MediaItem[];
  timestamp: number;
}

function isStorageAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function isExpired(timestamp: unknown): boolean {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return false;
  return Date.now() - timestamp > CACHE_TTL_MS;
}

function collectLibCacheEntries(): Array<{ key: string; timestamp: number }> {
  const entries: Array<{ key: string; timestamp: number }> = [];
  const storage = window.localStorage;
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(LIB_CACHE_PREFIX)) continue;
    let timestamp = 0;
    try {
      const parsed = JSON.parse(storage.getItem(key) || 'null') as { timestamp?: unknown } | null;
      if (parsed && typeof parsed === 'object' && typeof parsed.timestamp === 'number') {
        timestamp = parsed.timestamp;
      }
    } catch {
      timestamp = 0;
    }
    entries.push({ key, timestamp });
  }
  return entries.sort((a, b) => a.timestamp - b.timestamp);
}

function evictOldestLibCaches(keepCount: number): void {
  const entries = collectLibCacheEntries();
  const excess = entries.length - keepCount;
  if (excess <= 0) return;
  for (let i = 0; i < excess; i += 1) {
    window.localStorage.removeItem(entries[i].key);
  }
}

/** 读取首页本地缓存数据 */
export function getCachedHomeData(): HomeCachePayload | null {
  if (!isStorageAvailable()) return null;
  try {
    const raw = window.localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeCachePayload;
    if (typeof parsed !== 'object' || parsed === null) return null;
    if (isExpired(parsed.timestamp)) {
      window.localStorage.removeItem(HOME_CACHE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 保存或增量更新首页本地缓存数据 */
export function setCachedHomeData(patch: Partial<Omit<HomeCachePayload, 'timestamp'>>): void {
  if (!isStorageAvailable()) return;
  try {
    const prev = getCachedHomeData() || { timestamp: 0 };
    const next: HomeCachePayload = {
      continueWatching: patch.continueWatching ?? prev.continueWatching,
      recentAdditions: patch.recentAdditions ?? prev.recentAdditions,
      libraryRows: patch.libraryRows ?? prev.libraryRows,
      timestamp: Date.now(),
    };
    const payload = JSON.stringify(next);
    try {
      window.localStorage.setItem(HOME_CACHE_KEY, payload);
    } catch {
      // 空间不足时清理旧的媒体库缓存后重试一次
      evictOldestLibCaches(0);
      window.localStorage.setItem(HOME_CACHE_KEY, payload);
    }
  } catch {
    // localStorage 满了或被禁用时静默忽略
  }
}

/** 读取特定媒体库首屏条目缓存 */
export function getCachedLibraryItems(serverId: number, viewId: string): MediaItem[] | null {
  if (!isStorageAvailable()) return null;
  const key = `${LIB_CACHE_PREFIX}${serverId}_${encodeURIComponent(viewId)}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const env = parsed as Partial<LibraryCacheEnvelope>;
      if (isExpired(env.timestamp)) {
        window.localStorage.removeItem(key);
        return null;
      }
      return Array.isArray(env.items) ? env.items : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** 保存特定媒体库首屏条目缓存（截取前 100 条，最多保留 10 个库并按 LRU 淘汰） */
export function setCachedLibraryItems(serverId: number, viewId: string, items: MediaItem[]): void {
  if (!isStorageAvailable()) return;
  const key = `${LIB_CACHE_PREFIX}${serverId}_${encodeURIComponent(viewId)}`;
  try {
    const slice = items.slice(0, 100);
    const payload = JSON.stringify({ items: slice, timestamp: Date.now() } satisfies LibraryCacheEnvelope);
    // 先腾出容量再写入，确保最终不超过 MAX_LIB_CACHE_ENTRIES
    const existing = collectLibCacheEntries().filter((e) => e.key !== key);
    const excess = existing.length + 1 - MAX_LIB_CACHE_ENTRIES;
    for (let i = 0; i < excess; i += 1) {
      window.localStorage.removeItem(existing[i].key);
    }
    try {
      window.localStorage.setItem(key, payload);
    } catch {
      evictOldestLibCaches(1);
      window.localStorage.setItem(key, payload);
    }
  } catch {
    // 忽略写入异常
  }
}
