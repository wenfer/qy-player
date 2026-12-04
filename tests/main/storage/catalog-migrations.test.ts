import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// db.ts imports { app } from 'electron'; stub it so integration tests run in
// plain Node. The mock is hoisted and must not close over outer variables.
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-migration-test', name),
  },
}));

import { openDatabaseAtPath, runMigrations, createStorage } from '../../../src/main/modules/storage/db';
import { createCatalogRepository } from '../../../src/main/modules/catalog/repository';

const CATALOG_TABLES = [
  'library_sources',
  'catalog_items',
  'catalog_files',
  'catalog_streams',
  'catalog_external_ids',
  'catalog_user_state',
  'catalog_subtitles',
  'catalog_metadata_sources',
  'catalog_metadata_overrides',
  'scan_runs',
  'plugin_configs',
  'plugin_cache',
] as const;

const LEGACY_TABLES = ['local_media', 'playback_progress', 'watch_history', 'servers', 'app_config'] as const;

const tmpRoots: string[] = [];
function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qy-migration-'));
  tmpRoots.push(dir);
  return join(dir, 'test.db');
}
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

describe('music tables (migration 007)', () => {
  it('creates music/playlist tables with business-key uniqueness', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const names = tableNames(db);
    expect(names).toEqual(expect.arrayContaining(['music_tracks', 'music_cue_entries', 'playlists', 'playlist_items']));
    db.prepare(
      "INSERT INTO library_sources (kind, name, root) VALUES ('local', '音乐库', '/music')"
    ).run();
    const srcId = db.prepare("SELECT id FROM library_sources WHERE name = '音乐库'").get() as { id: number };
    // 业务键：owner_key UNIQUE（repository 计算单一来源）
    db.prepare(
      "INSERT INTO music_tracks (source_id, source_key, path, title, fingerprint, owner_key) VALUES (?, 'a.mp3', '/music/a.mp3', '曲一', 'f1', 'local:1:a.mp3')"
    ).run(srcId.id);
    expect(() =>
      db
        .prepare(
          "INSERT INTO music_tracks (source_id, source_key, path, title, fingerprint, owner_key) VALUES (?, 'a.mp3', '/music/a.mp3', '重复', 'f2', 'local:1:a.mp3')"
        )
        .run(srcId.id)
    ).toThrow();
    // 服务器音频业务键独立于本地键
    db.prepare(
      "INSERT INTO music_tracks (item_id, server_type, server_id, title, fingerprint, owner_key) VALUES ('i1', 'jellyfin', 7, '流媒体曲', 'f3', 'srv:jellyfin:7:i1')"
    ).run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO music_tracks (item_id, server_type, server_id, title, fingerprint, owner_key) VALUES ('i1', 'jellyfin', 7, '重复', 'f4', 'srv:jellyfin:7:i1')"
        )
        .run()
    ).toThrow();
  });

  it('album aggregation and track listing (QYP3-008)', () => {
    const db2 = openDatabaseAtPath(makeDbPath());
    const storage2 = createStorage(db2);
    const repo2 = createCatalogRepository(db2);
    const srcId2 = repo2.createSource({ kind: 'local', name: '音乐库', root: '/music' });
    // 三条音轨两张专辑 + 一条有封面
    repo2.upsertMusicTrack({ sourceId: srcId2, sourceKey: 'a.mp3', path: 'a.mp3', title: '以父之名', artist: '周杰伦', album: '叶惠美', albumartist: '周杰伦', trackNo: 1, duration: 423, hasCover: true, codec: 'mp3', fingerprint: 'f1' });
    repo2.upsertMusicTrack({ sourceId: srcId2, sourceKey: 'b.mp3', path: 'b.mp3', title: '晴天', artist: '周杰伦', album: '叶惠美', albumartist: '周杰伦', trackNo: 3, duration: 269, codec: 'mp3', fingerprint: 'f2' });
    repo2.upsertMusicTrack({ sourceId: srcId2, sourceKey: 'c.mp3', path: 'c.mp3', title: '孤曲', album: undefined, albumartist: undefined, codec: 'mp3', fingerprint: 'f3' });
    void storage2;
    const albums = repo2.listMusicAlbums([srcId2]);
    expect(albums).toHaveLength(2);
    const ye = albums.find((a) => a.album === '叶惠美')!;
    expect(ye.track_count).toBe(2);
    expect(ye.cover_track_id).not.toBeNull();
    const unk = albums.find((a) => a.album === null)!;
    expect(unk.track_count).toBe(1);
    expect(unk.cover_track_id).toBeNull();
    const tracks = repo2.listAlbumTracks([srcId2], '周杰伦', '叶惠美');
    expect(tracks.map((t2) => t2.title)).toEqual(['以父之名', '晴天']);
    expect(tracks[0].has_cover).toBe(1);
    const paged = repo2.listMusicTracksPaged([srcId2], 0, 200);
    expect(paged).toHaveLength(3);
    expect(repo2.listMusicTracksPaged([srcId2], 2, 1)).toHaveLength(1);
    // 跨来源隔离：另一来源无音轨
    const other = repo2.createSource({ kind: 'local', name: '其他库', root: '/x' });
    expect(repo2.listMusicAlbums([other])).toEqual([]);
  });

  it('cascades playlist items and cue entries on delete', () => {
    const db = openDatabaseAtPath(makeDbPath());
    db.prepare(
      "INSERT INTO music_tracks (source_id, source_key, title, fingerprint, owner_key) VALUES (NULL, 'x.flac', '外置', 'f5', 'local:9:x.flac')"
    ).run();
    const trackId = (db.prepare('SELECT id FROM music_tracks LIMIT 1').get() as { id: number }).id;
    db.prepare("INSERT INTO playlists (name) VALUES ('我的最爱')").run();
    const plId = (db.prepare('SELECT id FROM playlists LIMIT 1').get() as { id: number }).id;
    db.prepare(
      "INSERT INTO playlist_items (playlist_id, position, item_ref) VALUES (?, 0, 'music:track:' || ?)"
    ).run(plId, trackId);
    db.prepare(
      "INSERT INTO music_cue_entries (track_id, position, title, start) VALUES (?, 0, '第一轨', 0.0)"
    ).run(trackId);
    expect((db.prepare('SELECT COUNT(*) c FROM playlist_items').get() as { c: number }).c).toBe(1);
    expect((db.prepare('SELECT COUNT(*) c FROM music_cue_entries').get() as { c: number }).c).toBe(1);
    // 删除歌单 → 项级联；删除音轨 → cue 级联
    db.prepare('DELETE FROM playlists').run();
    db.prepare('DELETE FROM music_tracks').run();
    expect((db.prepare('SELECT COUNT(*) c FROM playlist_items').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM music_cue_entries').get() as { c: number }).c).toBe(0);
  });
});

function tableNames(db: Database.Database): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
      name: string;
    }>
  ).map((r) => r.name);
}

function getVersion(db: Database.Database): number {
  return (db.prepare('SELECT version FROM schema_version LIMIT 1').get() as { version: number }).version;
}

describe('skip_overrides (migration 006)', () => {
  it('applies migration 006 and round-trips series-scope overrides', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const storage = createStorage(db);
    // 初次无设定
    expect(storage.getSkipOverride('jellyfin', 7, 'ep-1', '绝命毒师')).toBeNull();
    // 设定整剧片头/片尾
    storage.setSkipOverride('jellyfin', 7, 'series', '绝命毒师', {
      intro: { start: 0, end: 95 },
      outro: { start: 1350, end: 1400 },
    });
    expect(storage.getSkipOverride('jellyfin', 7, 'ep-1', '绝命毒师')).toEqual({
      intro: { start: 0, end: 95 },
      outro: { start: 1350, end: 1400 },
    });
    // 单集覆盖优先于整剧
    storage.setSkipOverride('jellyfin', 7, 'episode', 'ep-1', { intro: { start: 0, end: 40 } });
    expect(storage.getSkipOverride('jellyfin', 7, 'ep-1', '绝命毒师')).toEqual({
      intro: { start: 0, end: 40 },
    });
    // 同名不同服务器不串（server_id 精确隔离）
    expect(storage.getSkipOverride('jellyfin', 9, 'ep-x', '绝命毒师')).toBeNull();
    // 全 null 行 = 清除语义；单集覆盖不受整剧清除影响（查另一集验证）。
    storage.setSkipOverride('jellyfin', 7, 'series', '绝命毒师', { intro: null, outro: null });
    expect(storage.getSkipOverride('jellyfin', 7, 'ep-other', '绝命毒师')).toBeNull();
  });

  it('invalid ranges (start>=end) are stored as cleared', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const storage = createStorage(db);
    storage.setSkipOverride('emby', 3, 'series', '老剧', {
      intro: { start: 100, end: 50 }, // 非法 → null
      outro: { start: 0, end: 30 },
    });
    expect(storage.getSkipOverride('emby', 3, 'e', '老剧')).toEqual({
      outro: { start: 0, end: 30 },
    });
  });
});

describe('source purpose normalization (migration 010, QYP3-041)', () => {
  it('folds legacy purposes into video and leaves music sources alone', () => {
    const path = makeDbPath();
    // 造一个停在 009 的库：三种用途各一行，再走完整迁移链
    const v9 = new Database(path);
    v9.pragma('journal_mode = WAL');
    runMigrations(v9, { upTo: 9 });
    expect(getVersion(v9)).toBe(9);
    const insert = v9.prepare(
      'INSERT INTO library_sources (kind, name, root, purpose) VALUES (?, ?, ?, ?)'
    );
    insert.run('local', '老影视库', '/data/old', 'all');
    insert.run('local', '音乐盘', '/data/music', 'music');
    insert.run('local', '影片盘', '/data/movies', 'video');
    v9.close();

    const db = openDatabaseAtPath(path);
    expect(getVersion(db)).toBe(22);
    const rows = db
      .prepare('SELECT name, purpose FROM library_sources ORDER BY id')
      .all() as Array<{ name: string; purpose: string }>;
    expect(rows).toEqual([
      { name: '老影视库', purpose: 'video' },
      { name: '音乐盘', purpose: 'music' },
      { name: '影片盘', purpose: 'video' },
    ]);
    db.close();
  });
});

describe('music history cleanup (migration 011, QYP3-053)', () => {
  it('drops audio rows from watch_history/playback_progress and keeps video + server rows', () => {
    const path = makeDbPath();
    // 造一个停在 010 的库，塞进"照旧会写入"的音乐行（历史 bug 的存量）
    const v10 = new Database(path);
    v10.pragma('journal_mode = WAL');
    runMigrations(v10, { upTo: 10 });
    expect(getVersion(v10)).toBe(10);

    v10.prepare('INSERT INTO local_media (path, title) VALUES (?, ?)').run('/music/a.mp3', '本地歌');
    v10.prepare('INSERT INTO local_media (path, title) VALUES (?, ?)').run('/music/sine.wav', '正弦');
    v10.prepare('INSERT INTO local_media (path, title) VALUES (?, ?)').run('/movies/a.mkv', '本地片');
    const idOf = (p: string): number =>
      (v10.prepare('SELECT id FROM local_media WHERE path = ?').get(p) as { id: number }).id;

    const history = v10.prepare(
      'INSERT INTO watch_history (media_type, media_id, title, path, position) VALUES (?, ?, ?, ?, ?)'
    );
    history.run('local', '/music/a.mp3', '本地歌', '/music/a.mp3', 30);
    history.run('local', '/music/sine.wav', '正弦', '/music/sine.wav', 5);
    // 大写扩展名（.APE）也要认——lower() 兜住
    history.run('local', '/music/b.APE', '无损', '/music/b.APE', 90);
    // WebDAV 音频的 watch_history 行没有 path，键是 <sourceId>:<path>
    history.run('webdav', '3:Music/c.flac', '云上歌', null, 12);
    history.run('local', '/movies/a.mkv', '本地片', '/movies/a.mkv', 600);
    history.run('emby', 'item-1', '在线片', null, 300);
    history.run('movie', '56', '在线电影', null, 20);

    const progress = v10.prepare(
      'INSERT INTO playback_progress (media_type, local_media_id, position, duration) VALUES (?, ?, ?, ?)'
    );
    progress.run('local', idOf('/music/a.mp3'), 30, 200);
    progress.run('local', idOf('/music/sine.wav'), 5, 10);
    progress.run('local', idOf('/movies/a.mkv'), 600, 7200);
    v10.close();

    const db = openDatabaseAtPath(path);
    expect(getVersion(db)).toBe(22);

    const titles = db
      .prepare('SELECT title FROM watch_history ORDER BY title')
      .all() as Array<{ title: string }>;
    expect(titles.map((r) => r.title)).toEqual(
      expect.arrayContaining(['本地片', '在线片', '在线电影'])
    );
    expect(titles).toHaveLength(3);
    expect(titles.map((r) => r.title)).not.toContain('本地歌');

    const remaining = db
      .prepare('SELECT position FROM playback_progress')
      .all() as Array<{ position: number }>;
    expect(remaining).toEqual([{ position: 600 }]);
    db.close();
  });
});

describe('getWatchHistory localOnly filter', () => {
  it('returns only local (path-bearing) records when localOnly=true', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const storage = createStorage(db);
    storage.addWatchHistory({ mediaType: 'local', mediaId: '/movies/a.mkv', title: '本地片', path: '/movies/a.mkv', position: 60 });
    storage.addWatchHistory({ mediaType: 'movie', mediaId: '56', title: '在线片', position: 30 });
    const all = storage.getWatchHistory(20);
    expect([...all.map((r) => r.title)].sort((a, b) => a.localeCompare(b, 'zh'))).toEqual(['本地片', '在线片']);
    const localOnly = storage.getWatchHistory(20, { localOnly: true });
    expect(localOnly.map((r) => r.title)).toEqual(['本地片']);
    expect(localOnly[0].path).toBe('/movies/a.mkv');
  });
});

describe('catalog migrations (005)', () => {
  it('applies the full chain on an empty database', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const tables = tableNames(db);
    for (const table of CATALOG_TABLES) expect(tables).toContain(table);
    for (const table of LEGACY_TABLES) expect(tables).toContain(table);
  });

  it('upgrades a v4 fixture and preserves legacy tables, rows and CHECKs', () => {
    const path = makeDbPath();
    // Build a real v4 database, then stop at migration 004.
    const v4 = new Database(path);
    v4.pragma('journal_mode = WAL');
    runMigrations(v4, { upTo: 4 });
    expect(getVersion(v4)).toBe(4);
    v4.prepare('INSERT INTO local_media (path, title, duration) VALUES (?, ?, ?)').run(
      '/old/library/movie.mkv',
      'Old Movie',
      7200
    );
    const legacyId = (v4.prepare('SELECT id FROM local_media').get() as { id: number }).id;
    v4.prepare(
      'INSERT INTO playback_progress (media_type, local_media_id, position, duration, is_finished) VALUES (?, ?, ?, ?, ?)'
    ).run('local', legacyId, 600, 7200, 0);
    v4.prepare(
      'INSERT INTO watch_history (media_type, media_id, title, position, series_name, season_number, episode_number) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('local', '/old/library/movie.mkv', 'Old Movie', 600, null, null, null);
    v4.close();

    // Reopen through the normal path: 005 + 006 both apply (append-only chain).
    const db = openDatabaseAtPath(path);
    expect(getVersion(db)).toBe(22);
    expect((db.prepare('SELECT COUNT(*) AS n FROM local_media').get() as { n: number }).n).toBe(1);
    expect((db.prepare('SELECT position FROM playback_progress').get() as { position: number }).position).toBe(600);

    // The legacy media_type CHECK must still be in force.
    expect(() =>
      db
        .prepare(
          'INSERT INTO playback_progress (media_type, server_id, position) VALUES (?, ?, ?)'
        )
        .run('webdav', 'x', 1)
    ).toThrow();
  });

  it('is idempotent across repeated openings', () => {
    const path = makeDbPath();
    const first = openDatabaseAtPath(path);
    const version = getVersion(first);
    first.close();
    const second = openDatabaseAtPath(path);
    expect(getVersion(second)).toBe(version);
    second.close();
    const third = openDatabaseAtPath(path);
    expect(getVersion(third)).toBe(version);
  });

  it('enforces foreign keys with cascade deletes', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const repo = createCatalogRepository(db);
    const sourceId = repo.createSource({ kind: 'local', name: 'Movies', root: '/data/movies' });
    const itemId = repo.upsertItem({ sourceId, sourceKey: 'Series', kind: 'series', title: 'Series' });
    const childId = repo.upsertItem({
      sourceId,
      sourceKey: 'Series/S01',
      parentId: itemId,
      kind: 'season',
      seasonNumber: 1,
    });
    repo.upsertFile({ sourceId, itemId: childId, relativePath: 'Series/S01/e01.mkv', size: 1 });
    repo.upsertUserState({ itemId: childId, position: 30, duration: 1800 });

    // FK: item under an unknown source is rejected.
    expect(() =>
      repo.upsertItem({ sourceId: 9999, sourceKey: 'ghost', kind: 'video' })
    ).toThrow();

    // Cascade: removing a source removes its items, files and user state.
    repo.deleteSource(sourceId);
    expect(repo.getItem(childId)).toBeUndefined();
    expect(repo.getUserState(childId)).toBeUndefined();
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM catalog_files').get() as { n: number }).n
    ).toBe(0);
  });

  it('enforces unique keys on items, files, external ids and streams', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const repo = createCatalogRepository(db);
    const sourceId = repo.createSource({ kind: 'local', name: 'S', root: '/data/s' });
    repo.upsertItem({ sourceId, sourceKey: 'a', kind: 'movie', title: 'A' });
    expect(() => {
      db.prepare('INSERT INTO catalog_items (source_id, source_key, kind) VALUES (?, ?, ?)').run(
        sourceId,
        'a',
        'movie'
      );
    }).toThrow();

    const itemId = repo.getItemKey(sourceId, 'a')!.id;
    repo.upsertFile({ sourceId, itemId, relativePath: 'a.mkv' });
    expect(() => {
      db.prepare('INSERT INTO catalog_files (source_id, item_id, relative_path) VALUES (?, ?, ?)').run(
        sourceId,
        itemId,
        'a.mkv'
      );
    }).toThrow();

    repo.upsertExternalId('tmdb', '42', itemId);
    expect(repo.findItemIdByExternalId('tmdb', '42')).toBe(itemId);
    expect(() =>
      db
        .prepare('INSERT INTO catalog_external_ids (provider, external_id, item_id) VALUES (?, ?, ?)')
        .run('tmdb', '42', itemId)
    ).toThrow();

    const fileId = repo.listFilesByItem(itemId)[0].id;
    repo.replaceStreams(fileId, [
      { streamIndex: 0, kind: 'video', codec: 'h264' },
      { streamIndex: 1, kind: 'audio', codec: 'aac', language: 'chi' },
    ]);
    expect(() =>
      db.prepare('INSERT INTO catalog_streams (file_id, stream_index, kind) VALUES (?, ?, ?)').run(
        fileId,
        0,
        'video'
      )
    ).toThrow();
    // Replace semantics: re-probing overwrites instead of duplicating.
    repo.replaceStreams(fileId, [{ streamIndex: 0, kind: 'video', codec: 'hevc' }]);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM catalog_streams WHERE file_id = ?').get(fileId) as { n: number }).n
    ).toBe(1);
  });

  it('library_sources rejects credential-bearing roots and bad kinds', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(() =>
      db
        .prepare('INSERT INTO library_sources (kind, name, root) VALUES (?, ?, ?)')
        .run('local', 'bad', 'https://user:pass@host/dav')
    ).toThrow();
    expect(() =>
      db
        .prepare('INSERT INTO library_sources (kind, name, root) VALUES (?, ?, ?)')
        .run('smb', 'bad', '/data')
    ).toThrow();
  });

  it('catalog upserts never null-out previously valid values', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const repo = createCatalogRepository(db);
    const sourceId = repo.createSource({ kind: 'local', name: 'S', root: '/data' });

    // Item: a rescan without title keeps the old title and bumps the same row.
    const id = repo.upsertItem({ sourceId, sourceKey: 'm', kind: 'movie', title: 'Kept', year: 2001 });
    const again = repo.upsertItem({ sourceId, sourceKey: 'm', kind: 'movie' });
    expect(again).toBe(id);
    const item = repo.getItem(id)!;
    expect(item.title).toBe('Kept');
    expect(item.year).toBe(2001);

    // User state: progress update without duration keeps the stored duration.
    repo.upsertUserState({ itemId: id, position: 100, duration: 5000 });
    repo.upsertUserState({ itemId: id, position: 200 });
    const state = repo.getUserState(id)!;
    expect(state.position).toBe(200);
    expect(state.duration).toBe(5000);

    // Episode numbers and file attributes survive partial rescans too.
    repo.upsertItem({ sourceId, sourceKey: 'e', kind: 'episode', seasonNumber: 1, episodeNumber: 5 });
    repo.upsertItem({ sourceId, sourceKey: 'e', kind: 'episode' });
    const episode = repo.getItem(repo.getItemKey(sourceId, 'e')!.id)!;
    expect(episode.season_number).toBe(1);
    expect(episode.episode_number).toBe(5);

    const fileId = repo.upsertFile({
      sourceId,
      itemId: episode.id,
      relativePath: 'e.mkv',
      size: 1234,
      mtime: 111111,
      fingerprint: 'e.mkv|1234|111111',
    });
    repo.upsertFile({ sourceId, itemId: episode.id, relativePath: 'e.mkv' });
    const file = repo.listFilesByItem(episode.id)[0];
    expect(file.id).toBe(fileId);
    expect(file.size).toBe(1234);
    expect(file.mtime).toBe(111111);
    expect(file.fingerprint).toBe('e.mkv|1234|111111');

    // metadata_revision is untouched by catalog upserts (owned by QYP2-022).
    expect(item.metadata_revision).toBe(0);
  });
});

describe('library_sources enabled column (migration 012)', () => {
  it('applies migration 012 and defaults enabled to 1', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    db.prepare("INSERT INTO library_sources (kind, name, root) VALUES ('local', '默认启用', '/media/1')").run();
    const row = db.prepare("SELECT name, enabled FROM library_sources WHERE name = '默认启用'").get() as {
      name: string;
      enabled: number;
    };
    expect(row.enabled).toBe(1);

    db.prepare("UPDATE library_sources SET enabled = 0 WHERE name = '默认启用'").run();
    const updated = db.prepare("SELECT name, enabled FROM library_sources WHERE name = '默认启用'").get() as {
      name: string;
      enabled: number;
    };
    expect(updated.enabled).toBe(0);
  });
});

describe('media_favorites (migration 013)', () => {
  it('creates media_favorites table and supports toggle, check, and list', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const storage = createStorage(db);

    expect(storage.listMediaFavorites()).toEqual([]);
    expect(storage.isMediaFavorite('jellyfin:1:movie-101')).toBe(false);

    // Toggle on
    const res1 = storage.toggleMediaFavorite({
      targetId: 'jellyfin:1:movie-101',
      provider: 'jellyfin',
      serverId: 1,
      itemId: 'movie-101',
      title: '盗梦空间',
      itemType: 'Movie',
      year: 2010,
    });
    expect(res1.isFavorite).toBe(true);
    expect(storage.isMediaFavorite('jellyfin:1:movie-101')).toBe(true);

    const list = storage.listMediaFavorites();
    expect(list.length).toBe(1);
    expect(list[0].title).toBe('盗梦空间');
    expect(list[0].targetId).toBe('jellyfin:1:movie-101');

    // Toggle off
    const res2 = storage.toggleMediaFavorite({
      targetId: 'jellyfin:1:movie-101',
      provider: 'jellyfin',
      serverId: 1,
      itemId: 'movie-101',
      title: '盗梦空间',
    });
    expect(res2.isFavorite).toBe(false);
    expect(storage.isMediaFavorite('jellyfin:1:movie-101')).toBe(false);
    expect(storage.listMediaFavorites().length).toBe(0);
  });
});

describe('subsonic_servers (migration 020)', () => {
  it('creates subsonic_servers without storing password columns', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const cols = db.prepare("PRAGMA table_info('subsonic_servers')").all() as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['id', 'name', 'base_url', 'username', 'enabled']));
    expect(names).not.toContain('password');
  });
});

describe('offline_downloads (migration 021)', () => {
  it('creates offline_downloads table with unique target key', () => {
    const db = openDatabaseAtPath(makeDbPath());
    expect(getVersion(db)).toBe(22);
    const cols = db.prepare("PRAGMA table_info('offline_downloads')").all() as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(['id', 'provider', 'owner_id', 'item_id', 'file_path', 'status', 'downloaded_bytes', 'media_source_id'])
    );
  });
});

describe('storage P0 fixes (localOnly history clear & server delete)', () => {
  it('clearWatchHistory({ localOnly: true }) clears only local history and local progress', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const storage = createStorage(db);

    storage.upsertLocalMedia({ path: '/movies/local.mp4', title: '本地电影' });
    const localMedia = storage.getLocalMediaByPath('/movies/local.mp4')!;
    storage.saveProgress({ mediaType: 'local', mediaId: '/movies/local.mp4', localMediaId: localMedia.id, position: 120 });
    storage.saveProgress({ mediaType: 'jellyfin', mediaId: 'jf-100', serverRefId: 1, position: 240 });

    storage.addWatchHistory({
      mediaType: 'local',
      mediaId: '/movies/local.mp4',
      title: '本地电影',
      path: '/movies/local.mp4',
      position: 120,
    });
    storage.addWatchHistory({
      mediaType: 'jellyfin',
      mediaId: 'jf-100',
      title: '在线电影',
      position: 240,
      serverId: 1,
    });

    storage.clearWatchHistory({ localOnly: true });

    expect(storage.getWatchHistory(20, { localOnly: true })).toHaveLength(0);
    const remainingHistory = storage.getWatchHistory(20);
    expect(remainingHistory).toHaveLength(1);
    expect(remainingHistory[0].media_id).toBe('jf-100');
    expect(storage.getProgress('local', '/movies/local.mp4')).toBeUndefined();
    expect(storage.getProgress('jellyfin', 'jf-100')?.position).toBe(240);
  });

  it('deleteServer removes server row completely', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const storage = createStorage(db);

    const id = storage.saveServer({
      type: 'jellyfin',
      name: '我的服务器',
      baseUrl: 'http://127.0.0.1:8096',
      username: 'user',
      userId: 'u1',
      isActive: true,
    });
    expect(storage.getServers()).toHaveLength(1);

    storage.deleteServer(id);
    expect(storage.getServers()).toHaveLength(0);
  });

  it('getWatchHistoryEntry still finds oldest entry when watch_history exceeds 200 rows', () => {
    const db = openDatabaseAtPath(makeDbPath());
    const storage = createStorage(db);

    storage.addWatchHistory({
      mediaType: 'openlist',
      mediaId: '1:/oldest.mkv',
      title: '老视频',
      position: 540,
      duration: 3600,
    });
    db.prepare('UPDATE watch_history SET watched_at = 1000 WHERE media_type = ? AND media_id = ?').run(
      'openlist',
      '1:/oldest.mkv'
    );

    for (let i = 0; i < 205; i++) {
      storage.addWatchHistory({
        mediaType: 'openlist',
        mediaId: `1:/newer-${i}.mkv`,
        title: `新视频 ${i}`,
        position: 100 + i,
        duration: 1800,
      });
    }

    // getWatchHistory(200) 已截断最旧记录，但按主键点查仍应命中
    expect(storage.getWatchHistory(200).some((h) => h.media_id === '1:/oldest.mkv')).toBe(false);
    expect(storage.getWatchHistoryEntry('openlist', '1:/oldest.mkv')).toEqual({
      position: 540,
      duration: 3600,
    });
  });
});
