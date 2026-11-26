import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type Database from 'better-sqlite3';
import type { SecretStore } from '../security/secret-store';

export const SUBSONIC_API_VERSION = '1.16.1';
export const SUBSONIC_CLIENT_NAME = 'qyplayer';
export const SUBSONIC_SECRET_NAMESPACE = 'subsonic';

export interface SubsonicServerRecord {
  id: number;
  name: string;
  baseUrl: string;
  username: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SubsonicSongDto {
  id: string;
  title: string;
  album?: string;
  albumId?: string;
  artist?: string;
  artistId?: string;
  duration?: number;
  coverArt?: string;
  track?: number;
  discNumber?: number;
  year?: number;
  suffix?: string;
  bitRate?: number;
}

export interface SubsonicAlbumDto {
  id: string;
  name: string;
  artist?: string;
  artistId?: string;
  coverArt?: string;
  songCount?: number;
  duration?: number;
  year?: number;
}

export interface SubsonicArtistDto {
  id: string;
  name: string;
  albumCount?: number;
  coverArt?: string;
}

export interface SubsonicPlaylistDto {
  id: string;
  name: string;
  songCount?: number;
  duration?: number;
  coverArt?: string;
}

export interface SubsonicStructuredLyricLine {
  start?: number;
  value?: string;
}

export interface SubsonicStructuredLyrics {
  synced?: boolean;
  line?: SubsonicStructuredLyricLine[];
}

export interface SubsonicClientDeps {
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  generateSalt?: () => string;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** 计算 Subsonic v1.16.1 签名：t = md5(password + salt)。 */
export function buildSubsonicAuthParams(
  username: string,
  password: string,
  salt?: string
): { u: string; t: string; s: string; v: string; c: string; f: string } {
  const s = salt ?? randomBytes(6).toString('hex');
  const t = createHash('md5').update(`${password}${s}`, 'utf8').digest('hex');
  return {
    u: username,
    t,
    s,
    v: SUBSONIC_API_VERSION,
    c: SUBSONIC_CLIENT_NAME,
    f: 'json',
  };
}

/** 将 OpenSubsonic 结构化歌词或 Subsonic 纯文本歌词统一归一为 LRC 格式。 */
export function normalizeSubsonicLyricsToLrc(input: {
  structured?: SubsonicStructuredLyrics[];
  plain?: string | null;
}): string | null {
  const firstSynced = input.structured?.find((item) => item.synced && Array.isArray(item.line) && item.line.length > 0);
  if (firstSynced?.line) {
    const lines: string[] = [];
    for (const item of firstSynced.line) {
      const text = (item.value ?? '').trim();
      const ms = typeof item.start === 'number' && Number.isFinite(item.start) ? Math.max(0, item.start) : 0;
      const totalSec = ms / 1000;
      const mm = Math.floor(totalSec / 60);
      const ss = (totalSec % 60).toFixed(2).padStart(5, '0');
      lines.push(`[${String(mm).padStart(2, '0')}:${ss}]${text}`);
    }
    return lines.length > 0 ? lines.join('\n') : null;
  }

  const firstUnsynced = input.structured?.find((item) => Array.isArray(item.line) && item.line.length > 0);
  if (firstUnsynced?.line) {
    const text = firstUnsynced.line.map((l) => l.value ?? '').join('\n').trim();
    if (text) return text;
  }

  const plain = typeof input.plain === 'string' ? input.plain.trim() : '';
  return plain || null;
}

async function defaultFetchJson(urlStr: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.get(
      parsed,
      {
        headers: { Accept: 'application/json' },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            reject(new Error(`HTTP ${res.statusCode ?? 0}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error('Subsonic 返回内容不是合法 JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Subsonic 请求超时')));
    req.on('error', reject);
  });
}

export class SubsonicClient {
  private readonly baseUrl: string;
  private readonly username: string;
  private readonly password: string;
  private readonly fetchJson: (url: string, timeoutMs: number) => Promise<unknown>;
  private readonly generateSalt?: () => string;

  constructor(
    config: { baseUrl: string; username: string; password: string },
    deps?: SubsonicClientDeps
  ) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.username = config.username.trim();
    this.password = config.password;
    this.fetchJson = deps?.fetchJson ?? defaultFetchJson;
    this.generateSalt = deps?.generateSalt;
  }

  buildEndpoint(view: string, extra?: Record<string, string | number | undefined>): string {
    const auth = buildSubsonicAuthParams(this.username, this.password, this.generateSalt?.());
    const params = new URLSearchParams(auth);
    if (extra) {
      for (const [key, val] of Object.entries(extra)) {
        if (val !== undefined && val !== '') {
          params.set(key, String(val));
        }
      }
    }
    return `${this.baseUrl}/rest/${view}.view?${params.toString()}`;
  }

  private async request<T>(
    view: string,
    extra?: Record<string, string | number | undefined>,
    timeoutMs = 15000
  ): Promise<T> {
    const url = this.buildEndpoint(view, extra);
    const data = (await this.fetchJson(url, timeoutMs)) as {
      'subsonic-response'?: {
        status?: 'ok' | 'failed';
        error?: { code?: number; message?: string };
      } & T;
    };
    const inner = data?.['subsonic-response'];
    if (!inner) {
      throw new Error('无效的 Subsonic 响应格式');
    }
    if (inner.status !== 'ok') {
      throw new Error(inner.error?.message || 'Subsonic 服务返回错误');
    }
    return inner;
  }

  /** 注意：此 URL 含签名凭据，严禁直接发往渲染层，须由主进程代理或 StreamRouteCache 包装。 */
  getStreamUrl(songId: string): string {
    return this.buildEndpoint('stream', { id: songId });
  }

  /** 注意：此 URL 含签名凭据，需经 qy-stream:// 代理给渲染层加载封面。 */
  getCoverArtUrl(coverArtId?: string, size = 400): string | undefined {
    if (!coverArtId) return undefined;
    return this.buildEndpoint('getCoverArt', { id: coverArtId, size });
  }

  async ping(): Promise<boolean> {
    await this.request<Record<string, unknown>>('ping', undefined, 8000);
    return true;
  }

  async getAlbums(
    type: 'newest' | 'alphabeticalByName' | 'frequent' | 'recent' = 'newest',
    size = 80
  ): Promise<SubsonicAlbumDto[]> {
    const res = await this.request<{ albumList2?: { album?: SubsonicAlbumDto[] } }>('getAlbumList2', {
      type,
      size,
    });
    return res.albumList2?.album ?? [];
  }

  async getAlbumSongs(albumId: string): Promise<SubsonicSongDto[]> {
    const res = await this.request<{ album?: { song?: SubsonicSongDto[] } }>('getAlbum', { id: albumId });
    return res.album?.song ?? [];
  }

  async getArtists(): Promise<SubsonicArtistDto[]> {
    const res = await this.request<{ artists?: { index?: Array<{ artist?: SubsonicArtistDto[] }> } }>('getArtists');
    const out: SubsonicArtistDto[] = [];
    for (const idx of res.artists?.index ?? []) {
      for (const artist of idx.artist ?? []) {
        out.push(artist);
      }
    }
    return out;
  }

  async getArtistSongs(artistId: string): Promise<SubsonicSongDto[]> {
    const res = await this.request<{ artist?: { album?: SubsonicAlbumDto[] } }>('getArtist', { id: artistId });
    const albums = res.artist?.album ?? [];
    const results = await Promise.allSettled(albums.slice(0, 15).map((a) => this.getAlbumSongs(a.id)));
    const songs: SubsonicSongDto[] = [];
    for (const item of results) {
      if (item.status === 'fulfilled') songs.push(...item.value);
    }
    return songs;
  }

  async getPlaylists(): Promise<SubsonicPlaylistDto[]> {
    const res = await this.request<{ playlists?: { playlist?: SubsonicPlaylistDto[] } }>('getPlaylists');
    return res.playlists?.playlist ?? [];
  }

  async getPlaylistSongs(playlistId: string): Promise<SubsonicSongDto[]> {
    const res = await this.request<{ playlist?: { entry?: SubsonicSongDto[] } }>('getPlaylist', { id: playlistId });
    return res.playlist?.entry ?? [];
  }

  async search(query: string): Promise<{
    songs: SubsonicSongDto[];
    albums: SubsonicAlbumDto[];
    artists: SubsonicArtistDto[];
  }> {
    const trimmed = query.trim();
    if (!trimmed) {
      const songsRes = await this.request<{ randomSongs?: { song?: SubsonicSongDto[] } }>('getRandomSongs', {
        size: 80,
      });
      return { songs: songsRes.randomSongs?.song ?? [], albums: [], artists: [] };
    }
    const res = await this.request<{
      searchResult3?: {
        song?: SubsonicSongDto[];
        album?: SubsonicAlbumDto[];
        artist?: SubsonicArtistDto[];
      };
    }>('search3', {
      query: trimmed,
      songCount: 80,
      albumCount: 30,
      artistCount: 20,
    });
    return {
      songs: res.searchResult3?.song ?? [],
      albums: res.searchResult3?.album ?? [],
      artists: res.searchResult3?.artist ?? [],
    };
  }

  async getLyrics(opts: { songId?: string; artist?: string; title?: string }): Promise<string | null> {
    if (opts.songId) {
      try {
        const res = await this.request<{ lyricsList?: { structuredLyrics?: SubsonicStructuredLyrics[] } }>(
          'getLyricsBySongId',
          { id: opts.songId },
          8000
        );
        const normalized = normalizeSubsonicLyricsToLrc({ structured: res.lyricsList?.structuredLyrics });
        if (normalized) return normalized;
      } catch {
        // Older Subsonic servers don't implement OpenSubsonic getLyricsBySongId
      }
    }
    if (opts.title) {
      try {
        const res = await this.request<{ lyrics?: { value?: string } }>(
          'getLyrics',
          { artist: opts.artist, title: opts.title },
          8000
        );
        return normalizeSubsonicLyricsToLrc({ plain: res.lyrics?.value });
      } catch {
        return null;
      }
    }
    return null;
  }

  async scrobble(songId: string, submission = false): Promise<void> {
    await this.request(
      'scrobble',
      { id: songId, submission: submission ? 'true' : 'false', time: Date.now() },
      6000
    );
  }
}

function rowToRecord(row: {
  id: number;
  name: string;
  base_url: string;
  username: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}): SubsonicServerRecord {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    username: row.username,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createSubsonicStore(db: Database.Database, secrets: SecretStore) {
  return {
    list(): SubsonicServerRecord[] {
      const rows = db
        .prepare('SELECT id, name, base_url, username, enabled, created_at, updated_at FROM subsonic_servers ORDER BY id ASC')
        .all() as Array<{
        id: number;
        name: string;
        base_url: string;
        username: string;
        enabled: number;
        created_at: number;
        updated_at: number;
      }>;
      return rows.map(rowToRecord);
    },

    get(id: number): SubsonicServerRecord | null {
      const row = db
        .prepare('SELECT id, name, base_url, username, enabled, created_at, updated_at FROM subsonic_servers WHERE id = ?')
        .get(id) as
        | {
            id: number;
            name: string;
            base_url: string;
            username: string;
            enabled: number;
            created_at: number;
            updated_at: number;
          }
        | undefined;
      return row ? rowToRecord(row) : null;
    },

    getPassword(id: number): string | null {
      return secrets.getSecret(SUBSONIC_SECRET_NAMESPACE, String(id));
    },

    save(input: {
      id?: number;
      name: string;
      baseUrl: string;
      username: string;
      password?: string;
      enabled?: boolean;
    }): SubsonicServerRecord {
      const name = input.name.trim();
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const username = input.username.trim();
      if (!name || !baseUrl || !username) {
        throw new Error('服务器名称、地址与用户名均不能为空');
      }
      if (!/^https?:\/\//i.test(baseUrl)) {
        throw new Error('服务器地址必须以 http:// 或 https:// 开头');
      }

      const enabled = input.enabled === false ? 0 : 1;
      let targetId: number;
      if (input.id && Number.isInteger(input.id) && input.id > 0) {
        db.prepare(
          'UPDATE subsonic_servers SET name = ?, base_url = ?, username = ?, enabled = ?, updated_at = unixepoch() WHERE id = ?'
        ).run(name, baseUrl, username, enabled, input.id);
        targetId = input.id;
      } else {
        const res = db
          .prepare('INSERT INTO subsonic_servers (name, base_url, username, enabled) VALUES (?, ?, ?, ?)')
          .run(name, baseUrl, username, enabled);
        targetId = Number(res.lastInsertRowid);
      }

      if (typeof input.password === 'string' && input.password.length > 0) {
        secrets.setSecret(SUBSONIC_SECRET_NAMESPACE, String(targetId), input.password);
      }

      const saved = this.get(targetId);
      if (!saved) throw new Error('保存 Subsonic 服务器失败');
      return saved;
    },

    remove(id: number): void {
      db.prepare('DELETE FROM subsonic_servers WHERE id = ?').run(id);
      secrets.deleteSecret(SUBSONIC_SECRET_NAMESPACE, String(id));
    },

    createClient(id: number, deps?: SubsonicClientDeps): SubsonicClient {
      const server = this.get(id);
      if (!server) throw new Error('Subsonic 服务器不存在');
      if (!server.enabled) throw new Error('Subsonic 服务器已禁用');
      const password = this.getPassword(id);
      if (password === null) throw new Error('Subsonic 密码凭据缺失，请重新编辑并保存凭据');
      return new SubsonicClient({ baseUrl: server.baseUrl, username: server.username, password }, deps);
    },
  };
}
