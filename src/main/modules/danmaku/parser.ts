import axios from 'axios';
import type Database from 'better-sqlite3';
import { resolveAxiosProxy } from '../security/net-guard';
import { DEFAULT_DANMAKU_API_BASE } from '../../../shared/danmaku-prefs';

export type DanmakuMode = 'scroll' | 'top' | 'bottom';

export interface DanmakuComment {
  id: string;
  time: number;
  text: string;
  mode: DanmakuMode;
  color: string;
}

export interface DanmakuMatchParams {
  title?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  path?: string;
}

const XML_ENTITY_MAP: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
  '&#39;': "'",
};

function decodeXmlEntities(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos|#39);/g, (m) => XML_ENTITY_MAP[m] ?? m);
}

function colorNumberToHex(colorNum: number): string {
  if (!Number.isFinite(colorNum) || colorNum < 0) return '#FFFFFF';
  return `#${Math.floor(colorNum & 0xffffff)
    .toString(16)
    .padStart(6, '0')
    .toUpperCase()}`;
}

function mapDanmakuMode(modeNum: number): DanmakuMode {
  if (modeNum === 4) return 'bottom';
  if (modeNum === 5) return 'top';
  return 'scroll';
}

export function parseDanmakuXml(xml: string): DanmakuComment[] {
  if (!xml || typeof xml !== 'string') return [];
  const result: DanmakuComment[] = [];
  const regex = /<d\s+[^>]*p="([^"]+)"[^>]*>([^<]*)<\/d>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(xml)) !== null) {
    const pStr = match[1];
    const text = decodeXmlEntities(match[2] ?? '').trim();
    if (!text) continue;

    const parts = pStr.split(',');
    const time = Number.parseFloat(parts[0] ?? '0') || 0;
    const modeNum = Number.parseInt(parts[1] ?? '1', 10) || 1;
    const colorNum = Number.parseInt(parts[3] ?? '16777215', 10);

    result.push({
      id: `xml_${idx++}_${Math.round(time * 100)}`,
      time: Math.max(0, time),
      text,
      mode: mapDanmakuMode(modeNum),
      color: colorNumberToHex(colorNum),
    });
  }
  return result.sort((a, b) => a.time - b.time);
}

export function parseDandanplayComments(comments: unknown[]): DanmakuComment[] {
  if (!Array.isArray(comments) || comments.length === 0) return [];
  const result: DanmakuComment[] = [];

  for (let idx = 0; idx < comments.length; idx++) {
    const raw = comments[idx] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') continue;

    if (typeof raw.p === 'string') {
      const text = String(raw.m ?? raw.text ?? raw.content ?? '').trim();
      if (!text) continue;
      const parts = raw.p.split(',');
      const time = Number.parseFloat(parts[0] ?? '0') || 0;
      const modeNum = Number.parseInt(parts[1] ?? '1', 10) || 1;
      const colorNum = Number.parseInt(parts[2] ?? '16777215', 10);
      result.push({
        id: raw.cid !== undefined ? String(raw.cid) : `ddp_${idx}_${Math.round(time * 100)}`,
        time: Math.max(0, time),
        text,
        mode: mapDanmakuMode(modeNum),
        color: colorNumberToHex(colorNum),
      });
    } else {
      const text = String(raw.text ?? raw.content ?? raw.m ?? '').trim();
      if (!text) continue;
      const time = typeof raw.time === 'number' ? raw.time : Number.parseFloat(String(raw.time ?? '0')) || 0;
      const mode: DanmakuMode = raw.mode === 'top' || raw.mode === 'bottom' ? raw.mode : 'scroll';
      result.push({
        id: raw.id !== undefined ? String(raw.id) : `json_${idx}_${Math.round(time * 100)}`,
        time: Math.max(0, time),
        text,
        mode,
        color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color.toUpperCase() : '#FFFFFF',
      });
    }
  }
  return result.sort((a, b) => a.time - b.time);
}

export function parseDanmakuJson(jsonString: string): DanmakuComment[] {
  if (!jsonString || typeof jsonString !== 'string') return [];
  try {
    const data = JSON.parse(jsonString) as Record<string, unknown> | unknown[];
    const list = Array.isArray(data) ? data : (data.comments ?? data.danmakus ?? []);
    return parseDandanplayComments(Array.isArray(list) ? list : []);
  } catch {
    return [];
  }
}

export function parseDanmakuFileContent(raw: string): DanmakuComment[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('<')) return parseDanmakuXml(trimmed);
  return parseDanmakuJson(trimmed);
}

export function buildDanmakuMatchFileName(params: DanmakuMatchParams): string {
  const { title, seriesName, seasonNumber, episodeNumber, path } = params;
  if (seriesName && episodeNumber !== undefined) {
    const s = String(seasonNumber ?? 1).padStart(2, '0');
    const e = String(episodeNumber).padStart(2, '0');
    return `${seriesName.trim()} S${s}E${e}`;
  }
  if (path) {
    const base = path.split(/[\\/]/).pop()?.trim();
    if (base) return base;
  }
  return (title || seriesName || '').trim();
}

const DANMAKU_CACHE_PLUGIN = 'danmaku';
const DANMAKU_TTL_SEC = 7 * 24 * 3600;

export function readCachedDanmaku(db: Database.Database, cacheKey: string): DanmakuComment[] | null {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = db
    .prepare(
      `SELECT value, expiry FROM plugin_cache WHERE plugin = ? AND key = ?`
    )
    .get(DANMAKU_CACHE_PLUGIN, cacheKey) as { value: string | null; expiry: number | null } | undefined;
  if (!row || !row.value || (row.expiry !== null && row.expiry < nowSec)) {
    return null;
  }
  try {
    const parsed = JSON.parse(row.value) as DanmakuComment[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCachedDanmaku(db: Database.Database, cacheKey: string, comments: DanmakuComment[]): void {
  const expiry = Math.floor(Date.now() / 1000) + DANMAKU_TTL_SEC;
  db.prepare(
    `INSERT INTO plugin_cache (plugin, key, value, expiry, updated_at)
     VALUES (?, ?, ?, ?, unixepoch())
     ON CONFLICT(plugin, key) DO UPDATE SET
       value = excluded.value,
       expiry = excluded.expiry,
       updated_at = unixepoch()`
  ).run(DANMAKU_CACHE_PLUGIN, cacheKey, JSON.stringify(comments), expiry);
}

export async function fetchOnlineDanmaku(
  params: DanmakuMatchParams,
  options?: { baseUrl?: string; timeoutMs?: number; db?: Database.Database; cacheKey?: string }
): Promise<DanmakuComment[]> {
  if (options?.db && options.cacheKey) {
    const cached = readCachedDanmaku(options.db, options.cacheKey);
    if (cached) return cached;
  }
  const fileName = buildDanmakuMatchFileName(params);
  if (!fileName) return [];

  const rawBaseUrl = (options?.baseUrl || DEFAULT_DANMAKU_API_BASE).replace(/\/+$/, '');
  let baseUrl: string;
  try {
    const parsed = new URL(rawBaseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
    baseUrl = parsed.toString().replace(/\/+$/, '');
  } catch {
    return [];
  }
  const timeout = options?.timeoutMs ?? 15000;
  let episodeId: string | number | undefined;

  try {
    const matchUrl = `${baseUrl}/api/v2/match`;
    const matchRes = await axios.post<{
      isMatched?: boolean;
      matches?: Array<{ episodeId?: string | number }>;
    }>(matchUrl, { fileName }, { timeout, proxy: resolveAxiosProxy(matchUrl) });
    if (matchRes.data?.isMatched && matchRes.data.matches?.length) {
      episodeId = matchRes.data.matches[0]?.episodeId;
    }
  } catch {
    // fallback to episode search
  }

  if (episodeId === undefined) {
    const keyword = (params.seriesName || params.title || '').trim();
    if (keyword) {
      try {
        const searchUrl = `${baseUrl}/api/v2/search/episodes`;
        const searchRes = await axios.get<{
          animes?: Array<{ episodes?: Array<{ episodeId?: string | number }> }>;
        }>(searchUrl, {
          params: {
            anime: keyword,
            ...(params.episodeNumber !== undefined ? { episode: params.episodeNumber } : {}),
          },
          timeout,
          proxy: resolveAxiosProxy(searchUrl),
        });
        const eps = searchRes.data?.animes?.[0]?.episodes;
        if (eps && eps.length > 0) {
          const idx =
            params.episodeNumber !== undefined ? Math.max(0, params.episodeNumber - 1) : 0;
          episodeId = eps[idx]?.episodeId ?? eps[0]?.episodeId;
        }
      } catch {
        // silent fallback
      }
    }
  }

  if (episodeId === undefined || episodeId === null) return [];

  try {
    const commentUrl = `${baseUrl}/api/v2/comment/${encodeURIComponent(String(episodeId))}`;
    const commentRes = await axios.get<{ comments?: unknown[] }>(
      commentUrl,
      { params: { format: 'json' }, timeout, proxy: resolveAxiosProxy(commentUrl) }
    );
    const parsed = parseDandanplayComments(commentRes.data?.comments ?? []);
    if (options?.db && options.cacheKey && parsed.length > 0) {
      writeCachedDanmaku(options.db, options.cacheKey, parsed);
    }
    return parsed;
  } catch {
    return [];
  }
}
