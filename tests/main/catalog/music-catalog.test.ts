import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createCatalogRepository, type CatalogRepository } from '../../../src/main/modules/catalog/repository';
import { createUnifiedQueryService } from '../../../src/main/modules/catalog/unified-query';

/**
 * QYP3-008a：歌手聚合、收藏、统一搜索接入音乐。
 * 收藏标记落在 music_tracks 行上（catalog_user_state 的 item_id 外键指向
 * catalog_items，音乐条目不在该域内）。
 */

let dbDir: string;
let repo: CatalogRepository;
let sourceId: number;

beforeEach(() => {
  dbDir = mkdtempSync(join(tmpdir(), 'qy-music-cat-'));
  const db = openDatabaseAtPath(join(dbDir, 'catalog.db'));
  repo = createCatalogRepository(db);
  // QYP3-055：统一搜索的音乐卡片按域过滤——来源必须是音乐域才会被搜到
  sourceId = repo.createSource({ kind: 'local', name: '音乐库', root: '/music', purpose: 'music' });
  const seed: Array<[string, string, string, number, boolean]> = [
    ['a1', '晴天', '叶惠美', 3, true],
    ['a2', '懦夫', '叶惠美', 4, false],
    ['b1', '七里香', '七里香', 1, true],
  ];
  for (const [key, title, album, trackNo, cover] of seed) {
    repo.upsertMusicTrack({
      sourceId,
      sourceKey: key,
      path: `/music/${key}.mp3`,
      title,
      artist: '周杰伦',
      album,
      albumartist: '周杰伦',
      trackNo,
      year: album === '叶惠美' ? 2003 : 2004,
      duration: 260,
      codec: 'mp3',
      hasCover: cover,
      hasLyrics: false,
      fingerprint: `fp-${key}`,
    });
  }
  // 另一个歌手（验证分组与搜索的歌手维度）
  repo.upsertMusicTrack({
    sourceId,
    sourceKey: 'c1',
    path: '/music/c1.mp3',
    title: '青花瓷',
    artist: '周杰伦',
    album: '我很忙',
    albumartist: '周杰伦',
    trackNo: 2,
    duration: 240,
    codec: 'mp3',
    fingerprint: 'fp-c1',
  });
  repo.upsertMusicTrack({
    sourceId,
    sourceKey: 'd1',
    path: '/music/d1.mp3',
    title: '演员',
    artist: '薛之谦',
    album: '绅士',
    albumartist: '薛之谦',
    trackNo: 1,
    duration: 250,
    codec: 'mp3',
    fingerprint: 'fp-d1',
  });
});

afterEach(() => {
  rmSync(dbDir, { recursive: true, force: true });
});

describe('music catalog queries (QYP3-008a)', () => {
  it('aggregates artists with album/track counts and a cover track', () => {
    const artists = repo.listMusicArtists([sourceId]);
    expect(artists).toHaveLength(2);
    const jay = artists.find((a) => a.albumartist === '周杰伦')!;
    expect(jay.album_count).toBe(3);
    expect(jay.track_count).toBe(4);
    expect(jay.cover_track_id).not.toBeNull();
    const xue = artists.find((a) => a.albumartist === '薛之谦')!;
    expect(xue.album_count).toBe(1);
    expect(xue.cover_track_id).toBeNull();
  });

  it('lists albums of one artist only', () => {
    const albums = repo.listArtistAlbums([sourceId], '周杰伦');
    expect(albums.map((a) => a.album)).toEqual(['七里香', '叶惠美', '我很忙']);
    expect(repo.listArtistAlbums([sourceId], '不存在')).toEqual([]);
  });

  it('toggles favorites and lists only favorited tracks', () => {
    expect(repo.listFavoriteMusicTracks([sourceId])).toEqual([]);
    const all = repo.listMusicTracksPaged([sourceId], 0, 200);
    const target = all.find((t) => t.title === '晴天')!;
    expect(target.favorite).toBe(0);
    expect(repo.setMusicFavorite(target.id, true)).toBe(true);
    const favorites = repo.listFavoriteMusicTracks([sourceId]);
    expect(favorites.map((t) => t.title)).toEqual(['晴天']);
    expect(favorites[0].favorite).toBe(1);
    // 关掉后从收藏列表消失
    repo.setMusicFavorite(target.id, false);
    expect(repo.listFavoriteMusicTracks([sourceId])).toEqual([]);
  });

  it('backfills a track duration (QYP3-052)', () => {
    const target = repo.listMusicTracksPaged([sourceId], 0, 200).find((t) => t.title === '晴天')!;
    repo.setMusicTrackDuration(target.id, 269.5);
    expect(repo.listMusicTracksPaged([sourceId], 0, 200).find((t) => t.id === target.id)?.duration).toBe(269.5);
    // 播放期给的是真实值，旧的估算值直接被覆盖
    repo.setMusicTrackDuration(target.id, 271);
    expect(repo.listMusicTracksPaged([sourceId], 0, 200).find((t) => t.id === target.id)?.duration).toBe(271);
    // 顺带覆盖扫描器用来判断"要不要补时长"的投影
    const index = repo.listMusicTracks(sourceId).find((r) => r.source_key === 'a1');
    expect(index?.duration).toBe(271);
  });

  it('searches music by title, artist and album', () => {
    expect(repo.searchMusicTracks([sourceId], '晴天').map((t) => t.title)).toEqual(['晴天']);
    expect(repo.searchMusicTracks([sourceId], '薛之谦').map((t) => t.title)).toEqual(['演员']);
    expect(repo.searchMusicTracks([sourceId], '叶惠美')).toHaveLength(2);
    // % 与 _ 是字面量（不是通配符）
    expect(repo.searchMusicTracks([sourceId], '%')).toEqual([]);
    expect(repo.searchMusicTracks([sourceId], '   ')).toEqual([]);
  });

  it('includes music cards in the unified search (provider=music)', async () => {
    const db = openDatabaseAtPath(join(dbDir, 'catalog.db'));
    const unified = createUnifiedQueryService({
      db,
      onlineContinueWatching: async () => [],
      onlineSearch: async () => [],
      onlineRecent: async () => [],
    });
    const { items } = await unified.search('晴天', 1);
    const music = items.find((c) => c.ref.provider === 'music');
    expect(music).toBeTruthy();
    expect(music!.title).toBe('晴天');
    expect(music!.kind).toBe('audio');
    // 歌手名也能搜到（且不与其他来源互相去重）
    const byArtist = await unified.search('薛之谦', 1);
    expect(byArtist.items.some((c) => c.ref.provider === 'music' && c.title === '演员')).toBe(true);
  });
});

describe('music domain scoping (QYP3-055)', () => {
  it('unified search ignores tracks of non-music sources', async () => {
    // 影视域来源上的音轨（QYP3-041 拆域遗留）：不进音乐搜索
    const videoSourceId = repo.createSource({ kind: 'local', name: '影片盘', root: '/movies' });
    repo.upsertMusicTrack({
      sourceId: videoSourceId,
      sourceKey: 'v1',
      path: '/movies/晴天.mp3',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      albumartist: '周杰伦',
      trackNo: 1,
      duration: 260,
      codec: 'mp3',
      fingerprint: 'fp-v1',
    });
    const db = openDatabaseAtPath(join(dbDir, 'catalog.db'));
    const unified = createUnifiedQueryService({
      db,
      onlineContinueWatching: async () => [],
      onlineSearch: async () => [],
      onlineRecent: async () => [],
    });
    const { items } = await unified.search('晴天', 1);
    expect(items.filter((c) => c.ref.provider === 'music')).toHaveLength(1);
    expect(
      items.find((c) => c.ref.provider === 'music' && c.ref.sourceId === sourceId)
    ).toBeTruthy();
  });

  it('lists only music-purpose sources and flips a source between domains', () => {
    const videoId = repo.createSource({ kind: 'local', name: '影片盘', root: '/movies' });
    expect(repo.getSource(videoId)?.purpose).toBe('video'); // 默认归一成影视
    expect(repo.listMusicSourceIds()).toEqual([sourceId]);
    // 转域只改用途标签：音轨行不动，音乐域范围随之变化
    repo.setSourcePurpose(sourceId, 'video');
    expect(repo.listMusicSourceIds()).toEqual([]);
    repo.setSourcePurpose(videoId, 'music');
    expect(repo.listMusicSourceIds()).toEqual([videoId]);
    // 幂等无副作用
    repo.setSourcePurpose(videoId, 'music');
    expect(repo.listMusicSourceIds()).toEqual([videoId]);
  });

  it('excludes disabled music sources from listMusicSourceIds and unified search', async () => {
    expect(repo.listMusicSourceIds()).toEqual([sourceId]);
    repo.setSourceEnabled(sourceId, false);
    expect(repo.listMusicSourceIds()).toEqual([]);

    const db = openDatabaseAtPath(join(dbDir, 'catalog.db'));
    const unified = createUnifiedQueryService({
      db,
      onlineContinueWatching: async () => [],
      onlineSearch: async () => [],
      onlineRecent: async () => [],
    });
    const { items } = await unified.search('晴天', 1);
    expect(items.filter((c) => c.ref.provider === 'music')).toHaveLength(0);

    // Re-enabling brings them back
    repo.setSourceEnabled(sourceId, true);
    expect(repo.listMusicSourceIds()).toEqual([sourceId]);
    const { items: reEnabledItems } = await unified.search('晴天', 1);
    expect(reEnabledItems.filter((c) => c.ref.provider === 'music')).toHaveLength(1);
  });
});

describe('upsert tri-state flags (QYP3-060)', () => {
  it('undefined/null preserves previous flags; definitive false overwrites', () => {
    const id = repo.upsertMusicTrack({
      sourceId,
      sourceKey: 'tri',
      path: '/music/tri.mp3',
      title: '回归',
      artist: '周杰伦',
      codec: 'mp3',
      hasCover: true,
      hasLyrics: true,
      fingerprint: 'fp-tri',
    });
    const get = () => repo.getMusicTrack(sourceId, id)!;
    expect(get().has_cover).toBe(1);
    expect(get().has_lyrics).toBe(1);

    // 本轮没读到（读取钩子缺位/失败）→ undefined：保留上一轮的成果
    repo.upsertMusicTrack({
      sourceId,
      sourceKey: 'tri',
      path: '/music/tri.mp3',
      title: '回归',
      artist: '周杰伦',
      codec: 'mp3',
      fingerprint: 'fp-tri',
    });
    expect(get().has_cover).toBe(1);
    expect(get().has_lyrics).toBe(1);

    // 显式 false 是确定性结论（这一轮真读到了，文件里确实没有）→ 覆盖
    repo.upsertMusicTrack({
      sourceId,
      sourceKey: 'tri',
      path: '/music/tri.mp3',
      title: '回归',
      artist: '周杰伦',
      codec: 'mp3',
      fingerprint: 'fp-tri',
      hasCover: false,
      hasLyrics: false,
    });
    expect(get().has_cover).toBe(0);
    expect(get().has_lyrics).toBe(0);

    // 之后再传 null：0 也是旧值，保留
    repo.upsertMusicTrack({
      sourceId,
      sourceKey: 'tri',
      path: '/music/tri.mp3',
      title: '回归',
      artist: '周杰伦',
      codec: 'mp3',
      fingerprint: 'fp-tri',
      hasCover: null,
      hasLyrics: null,
    });
    expect(get().has_cover).toBe(0);
    expect(get().has_lyrics).toBe(0);

    // 新行 + 未判定：落列默认 0
    const id2 = repo.upsertMusicTrack({
      sourceId,
      sourceKey: 'tri2',
      path: '/music/tri2.mp3',
      title: '新歌',
      codec: 'mp3',
      fingerprint: 'fp-tri2',
    });
    expect(repo.getMusicTrack(sourceId, id2)!.has_cover).toBe(0);
  });
});

describe('playlist reorder (UNIQUE constraint safety)', () => {
  it('reorders items upward >= 2 positions and downward without UNIQUE violation', () => {
    const playlistId = repo.createPlaylist('重排测试歌单');
    repo.addManyToPlaylist(playlistId, ['music:1:10', 'music:1:20', 'music:1:30', 'music:1:40']);

    // Upward >= 2 positions (3 -> 0) previously failed with SQLite UNIQUE constraint
    expect(repo.reorderPlaylistItem(playlistId, 3, 0)).toBe(true);
    expect(repo.listPlaylistItems(playlistId).map((i) => [i.position, i.item_ref])).toEqual([
      [0, 'music:1:40'],
      [1, 'music:1:10'],
      [2, 'music:1:20'],
      [3, 'music:1:30'],
    ]);

    // Downward (0 -> 3) restores order
    expect(repo.reorderPlaylistItem(playlistId, 0, 3)).toBe(true);
    expect(repo.listPlaylistItems(playlistId).map((i) => [i.position, i.item_ref])).toEqual([
      [0, 'music:1:10'],
      [1, 'music:1:20'],
      [2, 'music:1:30'],
      [3, 'music:1:40'],
    ]);
  });
});
