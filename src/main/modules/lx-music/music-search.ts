import http from 'node:http';
import https from 'node:https';
import type { OnlineMusicItem, LXMusicSourceType } from '../../../shared/types/lx-music';

const MAX_SEARCH_REDIRECTS = 5;
const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024;

function formatInterval(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function httpGetJson<T>(
  urlStr: string,
  headers: Record<string, string> = {},
  redirectCount = 0
): Promise<T> {
  if (redirectCount > MAX_SEARCH_REDIRECTS) {
    return Promise.reject(new Error('请求跳转次数过多'));
  }
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      parsed,
      {
        headers: Object.assign(
          {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36',
          },
          headers
        ),
        timeout: 10000,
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
            reject(new Error('重定向地址无效'));
            return;
          }
          httpGetJson<T>(nextUrl, headers, redirectCount + 1).then(resolve, reject);
          return;
        }
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`请求失败，状态码: ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (c: Buffer) => {
          bytes += c.length;
          if (bytes > MAX_SEARCH_RESPONSE_BYTES) {
            req.destroy(new Error('搜索响应体积超过 2MB 上限'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const data = Buffer.concat(chunks).toString('utf8');
          try {
            resolve(JSON.parse(data) as T);
          } catch {
            reject(new Error(`JSON 解析失败: ${data.slice(0, 100)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
  });
}

export async function searchNetEase(keyword: string, limit = 20, page = 1): Promise<OnlineMusicItem[]> {
  const offset = (page - 1) * limit;
  const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(keyword)}&type=1&offset=${offset}&total=true&limit=${limit}`;
  const data = await httpGetJson<{
    result?: {
      songs?: Array<{
        id: number;
        name: string;
        artists?: Array<{ name: string; id: number }>;
        album?: { name: string; picUrl?: string };
        duration?: number;
      }>;
    };
  }>(url, {
    Referer: 'https://music.163.com/',
  });

  const songs = data.result?.songs || [];
  return songs.map((s) => {
    const duration = Math.round((s.duration || 0) / 1000);
    const albumName = s.album?.name || '未知专辑';
    return {
      id: String(s.id),
      songmid: String(s.id),
      source: 'wy' as const,
      name: s.name || '未知歌曲',
      singer: (s.artists || []).map((a) => a.name).filter(Boolean).join(' / ') || '未知歌手',
      album: albumName,
      albumName,
      interval: formatInterval(duration),
      duration,
      pic: s.album?.picUrl,
    };
  });
}

export async function searchTencent(keyword: string, limit = 20, page = 1): Promise<OnlineMusicItem[]> {
  const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=${page}&n=${limit}&w=${encodeURIComponent(keyword)}&format=json`;
  const data = await httpGetJson<{
    data?: {
      song?: {
        list?: Array<{
          songid: number;
          songmid: string;
          songname: string;
          singer?: Array<{ name: string }>;
          albumname?: string;
          albummid?: string;
          interval?: number;
        }>;
      };
    };
  }>(url, {
    Referer: 'https://y.qq.com/',
  });

  const list = data.data?.song?.list || [];
  return list.map((s) => {
    const songmid = s.songmid || String(s.songid);
    const duration = s.interval || 0;
    const albumName = s.albumname || '未知专辑';
    return {
      id: songmid,
      songmid,
      strMediaMid: songmid,
      source: 'tx' as const,
      name: s.songname || '未知歌曲',
      singer: (s.singer || []).map((a) => a.name).filter(Boolean).join(' / ') || '未知歌手',
      album: albumName,
      albumName,
      interval: formatInterval(duration),
      duration,
      pic: s.albummid
        ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.albummid}.jpg`
        : undefined,
    };
  });
}

export async function searchKuWo(keyword: string, limit = 20, page = 1): Promise<OnlineMusicItem[]> {
  const url = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(keyword)}&pn=${page - 1}&rn=${limit}&vipver=1&ft=music&encoding=utf8&rformat=json&mobi=1`;
  const data = await httpGetJson<{
    abslist?: Array<{
      MUSICRID?: string;
      SONGNAME?: string;
      ARTIST?: string;
      ALBUM?: string;
      DURATION?: string | number;
      web_albumpic_short?: string;
    }>;
  }>(url);

  const list = data.abslist || [];
  return list.map((s) => {
    const rid = (s.MUSICRID || '').replace(/^MUSIC_/, '');
    const duration = s.DURATION ? Number(s.DURATION) : 0;
    const albumName = s.ALBUM || '未知专辑';
    return {
      id: rid,
      songmid: rid,
      source: 'kw' as const,
      name: s.SONGNAME || '未知歌曲',
      singer: s.ARTIST || '未知歌手',
      album: albumName,
      albumName,
      interval: formatInterval(duration),
      duration,
      pic: s.web_albumpic_short
        ? `https://img4.kuwo.cn/star/albumcover/${s.web_albumpic_short}`
        : undefined,
    };
  });
}

export async function searchOnlineMusic(
  keyword: string,
  platform: LXMusicSourceType | 'all' = 'all',
  limit = 20,
  page = 1
): Promise<OnlineMusicItem[]> {
  if (!keyword.trim()) return [];

  if (platform === 'wy') {
    return await searchNetEase(keyword, limit, page);
  }
  if (platform === 'tx') {
    return await searchTencent(keyword, limit, page);
  }
  if (platform === 'kw') {
    return await searchKuWo(keyword, limit, page);
  }
  if (platform !== 'all') {
    return [];
  }

  // 聚合搜索：并发向三方发请求，组合结果
  const subLimit = Math.max(5, Math.floor(limit / 3));
  const results = await Promise.allSettled([
    searchNetEase(keyword, subLimit, page),
    searchTencent(keyword, subLimit, page),
    searchKuWo(keyword, subLimit, page),
  ]);

  const merged: OnlineMusicItem[] = [];
  const maxItems = Math.max(
    ...results.map((r) => (r.status === 'fulfilled' ? r.value.length : 0))
  );

  for (let i = 0; i < maxItems; i++) {
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value[i]) {
        merged.push(r.value[i]);
      }
    }
  }

  return merged.slice(0, limit);
}
