import { extname, posix } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import type Database from 'better-sqlite3';
import { OpenListClient, type OpenListFileItem } from './openlist-client';
import {
  extractPan115Cid,
  PAN115_SECRET_NAMESPACE,
  Pan115Client,
  parsePan115ItemId,
} from './pan115-client';
import type { SecretStore } from '../security/secret-store';
import { loadWebDavSecret, WebDavSourceAdapter } from '../library-sources/webdav-source';
import { parseWebDavBaseUrl, relativePathToRequestPath } from '../library-sources/url-guard';
import { parseNfo } from '../metadata/nfo-parser';
import { isSupportedSubtitleExt } from '../../../shared/subtitle-extensions';
import type { UnifiedCard } from '../catalog/unified-query';

export const OPENLIST_SECRET_NAMESPACE = 'openlist';

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.m2ts', '.ts', '.flv', '.webm', '.m4v', '.iso']);
const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.ape', '.wv', '.alac']);

export type RemoteMountKind = 'openlist' | '115';

export interface RemoteMountRecord {
  id: number;
  kind: RemoteMountKind;
  name: string;
  baseUrl: string;
  rootPath: string;
  username?: string;
  purpose: 'video' | 'music';
  enabled: boolean;
  hasSecret: boolean;
}

export interface OpenListSecret {
  username?: string;
  password?: string;
  token?: string;
}

export type RemoteEntryKind = 'dir' | 'video' | 'audio' | 'subtitle' | 'nfo' | 'other';

export interface RemoteTreeEntry {
  name: string;
  path: string;
  isDir: boolean;
  kind: RemoteEntryKind;
  size: number;
  modified?: string;
  thumb?: string;
  rawUrl?: string;
}

export function classifyRemoteEntryKind(name: string, isDir: boolean): RemoteEntryKind {
  if (isDir) return 'dir';
  const ext = extname(name).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (isSupportedSubtitleExt(ext)) return 'subtitle';
  if (ext === '.nfo') return 'nfo';
  return 'other';
}

export function stripFileStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
}

/**
 * 探测同目录下的同名外挂字幕（含语言后缀如 `Movie.zh.srt`）与 `.nfo` 文件。
 */
export function probeSiblingSidecars(
  entries: ReadonlyArray<RemoteTreeEntry>,
  videoName: string
): { subtitles: RemoteTreeEntry[]; nfo?: RemoteTreeEntry } {
  const stem = stripFileStem(videoName);
  const videoCount = entries.filter((e) => e.kind === 'video').length;
  const subtitles: RemoteTreeEntry[] = [];
  let nfo: RemoteTreeEntry | undefined;

  for (const entry of entries) {
    if (entry.kind === 'subtitle') {
      const subStem = stripFileStem(entry.name);
      if (subStem === stem || subStem.startsWith(`${stem}.`) || videoCount === 1) {
        subtitles.push(entry);
      }
    } else if (entry.kind === 'nfo') {
      const nfoStem = stripFileStem(entry.name);
      if (nfoStem === stem || entry.name.toLowerCase() === 'movie.nfo' || entry.name.toLowerCase() === 'tvshow.nfo') {
        nfo = entry;
      }
    }
  }
  return { subtitles, nfo };
}

export function createRemoteMountStore(db: Database.Database, secretStore: SecretStore) {
  const toRecord = (row: {
    id: number;
    kind: RemoteMountKind;
    name: string;
    base_url: string;
    root_path: string;
    username: string | null;
    purpose: 'video' | 'music';
    enabled: number;
  }): RemoteMountRecord => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    baseUrl: row.base_url,
    rootPath: row.root_path || '/',
    ...(row.username ? { username: row.username } : {}),
    purpose: row.purpose,
    enabled: row.enabled === 1,
    hasSecret: Boolean(
      secretStore.getSecret(row.kind === '115' ? PAN115_SECRET_NAMESPACE : row.kind, String(row.id))
    ),
  });

  return {
    list(kind?: RemoteMountKind): RemoteMountRecord[] {
      const sql = kind
        ? `SELECT * FROM remote_mounts WHERE kind = ? ORDER BY created_at DESC`
        : `SELECT * FROM remote_mounts ORDER BY created_at DESC`;
      const rows = (kind ? db.prepare(sql).all(kind) : db.prepare(sql).all()) as Array<{
        id: number;
        kind: RemoteMountKind;
        name: string;
        base_url: string;
        root_path: string;
        username: string | null;
        purpose: 'video' | 'music';
        enabled: number;
      }>;
      return rows.map(toRecord);
    },

    get(id: number): RemoteMountRecord | undefined {
      const row = db.prepare(`SELECT * FROM remote_mounts WHERE id = ?`).get(id) as
        | {
            id: number;
            kind: RemoteMountKind;
            name: string;
            base_url: string;
            root_path: string;
            username: string | null;
            purpose: 'video' | 'music';
            enabled: number;
          }
        | undefined;
      return row ? toRecord(row) : undefined;
    },

    saveOpenList(input: {
      id?: number;
      name: string;
      baseUrl: string;
      rootPath?: string;
      username?: string;
      password?: string;
      token?: string;
      purpose?: 'video' | 'music';
    }): RemoteMountRecord {
      const cleanUrl = input.baseUrl.trim().replace(/\/+$/, '');
      const cleanRoot = (input.rootPath || '/').trim() || '/';
      const purpose = input.purpose === 'music' ? 'music' : 'video';
      let id = input.id;
      if (id && id > 0) {
        db.prepare(
          `UPDATE remote_mounts
              SET name = ?, base_url = ?, root_path = ?, username = ?, purpose = ?, updated_at = unixepoch()
            WHERE id = ? AND kind = 'openlist'`
        ).run(input.name.trim(), cleanUrl, cleanRoot, input.username?.trim() || null, purpose, id);
      } else {
        const res = db
          .prepare(
            `INSERT INTO remote_mounts (kind, name, base_url, root_path, username, purpose, enabled)
             VALUES ('openlist', ?, ?, ?, ?, ?, 1)`
          )
          .run(input.name.trim(), cleanUrl, cleanRoot, input.username?.trim() || null, purpose);
        id = Number(res.lastInsertRowid);
      }
      if (input.password || input.token || input.username) {
        const prev = loadOpenListSecret(secretStore, id);
        const merged: OpenListSecret = {
          ...(prev ?? {}),
          ...(input.username ? { username: input.username.trim() } : {}),
          ...(input.password ? { password: input.password } : {}),
          ...(input.token ? { token: input.token.trim() } : {}),
        };
        secretStore.setSecret(OPENLIST_SECRET_NAMESPACE, String(id), JSON.stringify(merged));
      }
      return this.get(id)!;
    },

    setEnabled(id: number, enabled: boolean): boolean {
      const info = db
        .prepare(`UPDATE remote_mounts SET enabled = ?, updated_at = unixepoch() WHERE id = ?`)
        .run(enabled ? 1 : 0, id);
      return info.changes > 0;
    },

    remove(id: number): boolean {
      const rec = this.get(id);
      const info = db.prepare(`DELETE FROM remote_mounts WHERE id = ?`).run(id);
      if (rec) {
        secretStore.deleteSecret(rec.kind === '115' ? PAN115_SECRET_NAMESPACE : rec.kind, String(id));
      }
      return info.changes > 0;
    },

    savePan115(input: {
      id?: number;
      name: string;
      cookies?: string;
      userName?: string;
      purpose?: 'video' | 'music';
    }): RemoteMountRecord {
      const purpose = input.purpose === 'music' ? 'music' : 'video';
      let id = input.id;
      if (id && id > 0) {
        db.prepare(
          `UPDATE remote_mounts
              SET name = ?, username = COALESCE(?, username), purpose = ?, updated_at = unixepoch()
            WHERE id = ? AND kind = '115'`
        ).run(input.name.trim(), input.userName?.trim() || null, purpose, id);
      } else {
        const res = db
          .prepare(
            `INSERT INTO remote_mounts (kind, name, base_url, root_path, username, purpose, enabled)
             VALUES ('115', ?, 'https://webapi.115.com', '/', ?, ?, 1)`
          )
          .run(input.name.trim(), input.userName?.trim() || null, purpose);
        id = Number(res.lastInsertRowid);
      }
      if (typeof input.cookies === 'string' && input.cookies.trim()) {
        const prev = loadPan115Secret(secretStore, id);
        secretStore.setSecret(
          PAN115_SECRET_NAMESPACE,
          String(id),
          JSON.stringify({
            ...(prev ?? {}),
            cookies: input.cookies.trim(),
            ...(input.userName?.trim() ? { userName: input.userName.trim() } : {}),
          })
        );
      }
      return this.get(id)!;
    },
  };
}

export interface Pan115Secret {
  cookies?: string;
  userName?: string;
}

export function loadPan115Secret(secretStore: SecretStore, mountId: number): Pan115Secret | null {
  const raw = secretStore.getSecret(PAN115_SECRET_NAMESPACE, String(mountId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Pan115Secret;
  } catch {
    return null;
  }
}

export async function listPan115Tree(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  dirPath = '/',
  page = 1,
  clientOverride?: Pan115Client
): Promise<{ path: string; entries: RemoteTreeEntry[]; total: number }> {
  const secret = loadPan115Secret(secretStore, mount.id);
  const client = clientOverride ?? new Pan115Client(secret?.cookies ?? '');
  const cid = extractPan115Cid(dirPath);
  const limit = 100;
  const offset = Math.max(0, (page - 1) * limit);
  const files = await client.getFiles(cid, offset, limit);
  const entries = client.toTreeEntries(files, dirPath === '/' ? '' : dirPath);
  return { path: dirPath || '/', entries, total: entries.length };
}

export async function searchPan115Tree(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  keyword: string,
  dirPath = '/',
  clientOverride?: Pan115Client
): Promise<RemoteTreeEntry[]> {
  const secret = loadPan115Secret(secretStore, mount.id);
  const client = clientOverride ?? new Pan115Client(secret?.cookies ?? '');
  const cid = extractPan115Cid(dirPath);
  const files = await client.searchFiles(keyword, cid);
  return client.toTreeEntries(files, '');
}

export async function resolvePan115PlaybackInfo(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  itemId: string,
  clientOverride?: Pan115Client
): Promise<{
  url: string;
  headerLines: string[];
  title: string;
  sidecarSubtitles: string[];
}> {
  const secret = loadPan115Secret(secretStore, mount.id);
  const client = clientOverride ?? new Pan115Client(secret?.cookies ?? '');
  const { pickcode, parentCid, displayName } = parsePan115ItemId(itemId);
  const { downloadUrl, headerLines } = await client.getFileDownloadUrl(pickcode);
  let title = displayName.replace(/\.[^/.]+$/, '').replace(/[._]/g, ' ').trim() || displayName;
  const sidecarSubtitles: string[] = [];

  if (parentCid) {
    try {
      const siblings = await client.getFiles(parentCid, 0, 100);
      const { subtitles, nfo } = probeSiblingSidecars(client.toTreeEntries(siblings, ''), displayName);
      for (const sub of subtitles.slice(0, 4)) {
        const subMeta = parsePan115ItemId(sub.path);
        if (!subMeta.pickcode) continue;
        const subUrl = await client.getFileDownloadUrl(subMeta.pickcode);
        if (subUrl.downloadUrl) sidecarSubtitles.push(subUrl.downloadUrl);
      }
      if (nfo) {
        const nfoMeta = parsePan115ItemId(nfo.path);
        if (nfoMeta.pickcode) {
          const nfoRes = await client.getFileDownloadUrl(nfoMeta.pickcode);
          if (nfoRes.downloadUrl) {
            const hdrs: Record<string, string> = {};
            for (const line of nfoRes.headerLines) {
              const sep = line.indexOf(':');
              if (sep > 0) hdrs[line.slice(0, sep).trim()] = line.slice(sep + 1).trim();
            }
            const xml = await fetchSmallText(nfoRes.downloadUrl, hdrs);
            if (xml) {
              const parsed = parseNfo(Buffer.from(xml, 'utf8'));
              if (parsed.title) title = parsed.title;
            }
          }
        }
      }
    } catch {
      // 字幕与 NFO 探测失败不阻断 115 视频直链播放
    }
  }

  return {
    url: downloadUrl,
    headerLines,
    title,
    sidecarSubtitles,
  };
}

export function loadOpenListSecret(secretStore: SecretStore, mountId: number): OpenListSecret | null {
  const raw = secretStore.getSecret(OPENLIST_SECRET_NAMESPACE, String(mountId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OpenListSecret;
  } catch {
    return null;
  }
}

export async function createAuthedOpenListClient(
  mount: RemoteMountRecord,
  secretStore: SecretStore
): Promise<OpenListClient> {
  const secret = loadOpenListSecret(secretStore, mount.id);
  const client = new OpenListClient({
    url: mount.baseUrl,
    token: secret?.token,
    username: secret?.username ?? mount.username,
    password: secret?.password,
  });
  if (!client.getToken() && secret?.username && secret?.password) {
    const newToken = await client.login();
    secretStore.setSecret(
      OPENLIST_SECRET_NAMESPACE,
      String(mount.id),
      JSON.stringify({ ...secret, token: newToken })
    );
  }
  return client;
}

function toTreeEntry(item: OpenListFileItem): RemoteTreeEntry {
  return {
    name: item.name,
    path: item.path,
    isDir: item.isDir,
    kind: classifyRemoteEntryKind(item.name, item.isDir),
    size: item.size,
    modified: item.modified,
    ...(item.thumb ? { thumb: item.thumb } : {}),
    ...(item.rawUrl ? { rawUrl: item.rawUrl } : {}),
  };
}

export async function listOpenListTree(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  dirPath?: string,
  page = 1
): Promise<{ path: string; entries: RemoteTreeEntry[]; total: number }> {
  const targetPath = dirPath && dirPath.trim() ? dirPath : mount.rootPath || '/';
  const client = await createAuthedOpenListClient(mount, secretStore);
  const { items, total } = await client.listFiles(targetPath, page, 200);
  const token = client.getToken();
  if (token) {
    const prev = loadOpenListSecret(secretStore, mount.id);
    if (prev && prev.token !== token) {
      secretStore.setSecret(OPENLIST_SECRET_NAMESPACE, String(mount.id), JSON.stringify({ ...prev, token }));
    }
  }
  const entries = items
    .map(toTreeEntry)
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  return { path: targetPath, entries, total };
}

export async function resolveOpenListPlaybackInfo(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  filePath: string
): Promise<{
  url: string;
  title: string;
  year?: number;
  sidecarSubtitles: string[];
}> {
  const client = await createAuthedOpenListClient(mount, secretStore);
  const url = await client.getStreamUrl(filePath);
  const parentDir = posix.dirname(filePath) || '/';
  const fileName = posix.basename(filePath);
  let title = fileName.replace(/\.[^/.]+$/, '').replace(/[._]/g, ' ').trim() || fileName;
  let year: number | undefined;
  const sidecarSubtitles: string[] = [];

  try {
    const { items } = await client.listFiles(parentDir, 1, 200);
    const { subtitles, nfo } = probeSiblingSidecars(items.map(toTreeEntry), fileName);
    for (const sub of subtitles.slice(0, 6)) {
      const subUrl = sub.rawUrl || (await client.getStreamUrl(sub.path));
      if (subUrl) sidecarSubtitles.push(subUrl);
    }
    if (nfo) {
      const xml = await client.fetchText(nfo.rawUrl || nfo.path);
      const parsed = parseNfo(Buffer.from(xml, 'utf8'));
      if (parsed.title) title = parsed.title;
      if (parsed.year) year = parsed.year;
    }
  } catch {
    // 字幕与 NFO 探测失败静默兜底，绝不阻塞播放
  }
  return { url, title, year, sidecarSubtitles };
}

export async function listWebDavTree(
  source: { id: number; root: string },
  secretStore: SecretStore,
  relativePath = ''
): Promise<{ path: string; entries: RemoteTreeEntry[]; total: number }> {
  const cleanRel = relativePath.replace(/^\/+|\/+$/g, '');
  const secret = loadWebDavSecret(secretStore, source.id);
  const adapter = WebDavSourceAdapter.fromSource(source.id, source.root, secret);
  const ctrl = new AbortController();
  const entries: RemoteTreeEntry[] = [];
  for await (const item of adapter.list(cleanRel, ctrl.signal)) {
    const name = item.relativePath.split('/').pop() || item.relativePath;
    entries.push({
      name,
      path: item.relativePath,
      isDir: item.isDirectory,
      kind: classifyRemoteEntryKind(name, item.isDirectory),
      size: item.size ?? 0,
      ...(item.mtime ? { modified: new Date(item.mtime).toISOString() } : {}),
    });
  }
  entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  return { path: cleanRel || '/', entries, total: entries.length };
}

export async function searchOpenListMounts(
  mounts: ReadonlyArray<RemoteMountRecord>,
  secretStore: SecretStore,
  query: string
): Promise<UnifiedCard[]> {
  const videoMounts = mounts.filter((m) => m.kind === 'openlist' && m.enabled && m.purpose === 'video');
  if (videoMounts.length === 0) return [];
  const results = await Promise.allSettled(
    videoMounts.map(async (mount) => {
      const client = await createAuthedOpenListClient(mount, secretStore);
      const hits = await client.search(query, mount.rootPath || '/');
      return hits
        .filter((h) => !h.isDir && classifyRemoteEntryKind(h.name, false) === 'video')
        .slice(0, 30)
        .map((h): UnifiedCard => ({
          ref: { provider: 'openlist', sourceId: mount.id, itemId: h.path },
          title: h.name.replace(/\.[^/.]+$/, ''),
          kind: 'video',
          ...(h.thumb ? { poster: { url: h.thumb } } : {}),
        }));
    })
  );
  const cards: UnifiedCard[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') cards.push(...r.value);
  }
  return cards;
}

function fetchSmallText(urlStr: string, headers: Record<string, string>, maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.get(parsed, { headers, timeout: 5000 }, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (c: Buffer) => {
        total += c.length;
        if (total > maxBytes) {
          req.destroy();
          resolve(Buffer.concat(chunks).toString('utf8'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

export async function searchOpenListTree(
  mount: RemoteMountRecord,
  secretStore: SecretStore,
  keyword: string,
  dirPath = '/'
): Promise<RemoteTreeEntry[]> {
  const client = await createAuthedOpenListClient(mount, secretStore);
  const hits = await client.search(keyword, dirPath || '/');
  return hits.map(toTreeEntry);
}

export async function resolveWebDavTreeSidecars(
  source: { id: number; root: string },
  secretStore: SecretStore,
  relPath: string
): Promise<{ sidecarSubtitles: string[]; title?: string; year?: number }> {
  const cleanRel = relPath.replace(/^\/+/, '');
  const dir = posix.dirname(cleanRel);
  const parentDir = dir === '.' ? '' : dir;
  const fileName = posix.basename(cleanRel);
  const sidecarSubtitles: string[] = [];
  let title: string | undefined;
  let year: number | undefined;
  try {
    const tree = await listWebDavTree(source, secretStore, parentDir);
    const { subtitles, nfo } = probeSiblingSidecars(tree.entries, fileName);
    const base = parseWebDavBaseUrl(source.root);
    const origin = new URL(base.url).origin;
    for (const sub of subtitles.slice(0, 6)) {
      const subRel = sub.path.replace(/^\/+/, '');
      const reqPath = relativePathToRequestPath(subRel, base);
      sidecarSubtitles.push(`${origin}${reqPath}`);
    }
    if (nfo) {
      const secret = loadWebDavSecret(secretStore, source.id);
      const nfoRel = nfo.path.replace(/^\/+/, '');
      const nfoUrl = `${origin}${relativePathToRequestPath(nfoRel, base)}`;
      const hdrs: Record<string, string> = {};
      if (secret) {
        const token = Buffer.from(`${secret.username}:${secret.password}`).toString('base64');
        hdrs.Authorization = `Basic ${token}`;
      }
      const xml = await fetchSmallText(nfoUrl, hdrs);
      if (xml) {
        const parsed = parseNfo(Buffer.from(xml, 'utf8'));
        if (parsed.title) title = parsed.title;
        if (parsed.year) year = parsed.year;
      }
    }
  } catch {
    // WebDAV 侧车探测失败静默兜底
  }
  return { sidecarSubtitles, title, year };
}
