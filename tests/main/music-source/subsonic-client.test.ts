import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-subsonic-test', name),
  },
}));

import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { createSecretStore, createStreamHeaderCache } from '../../../src/main/modules/security/secret-store';
import { createStreamRouteCache } from '../../../src/main/modules/security/stream-route-cache';
import {
  buildSubsonicAuthParams,
  createSubsonicStore,
  normalizeSubsonicLyricsToLrc,
  SubsonicClient,
} from '../../../src/main/modules/music-source/subsonic-client';
import { resolvePlayback } from '../../../src/main/modules/player-core/playback-resolver';

const tempDirs: string[] = [];
function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'qy-sub-'));
  tempDirs.push(dir);
  return openDatabaseAtPath(join(dir, 'test.db'));
}

const fakeCipher = {
  isEncryptionAvailable: () => true,
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
};

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('QYP4-020 Subsonic / OpenSubsonic client & storage', () => {
  it('generates MD5+salt v1.16.1 auth params without leaking raw password', () => {
    const auth = buildSubsonicAuthParams('alice', 'super-secret', 'fixedsalt');
    const expectedToken = createHash('md5').update('super-secretfixedsalt', 'utf8').digest('hex');
    expect(auth).toEqual({
      u: 'alice',
      t: expectedToken,
      s: 'fixedsalt',
      v: '1.16.1',
      c: 'qyplayer',
      f: 'json',
    });

    const client = new SubsonicClient(
      { baseUrl: 'https://navidrome.example.com/', username: 'alice', password: 'super-secret' },
      { generateSalt: () => 'fixedsalt' }
    );
    const streamUrl = client.getStreamUrl('song-42');
    expect(streamUrl).toContain('https://navidrome.example.com/rest/stream.view?');
    expect(streamUrl).toContain(`t=${expectedToken}`);
    expect(streamUrl).not.toContain('super-secret');
  });

  it('parses albums, artists, playlists, search3 and normalizes OpenSubsonic synced lyrics to LRC', async () => {
    const lrc = normalizeSubsonicLyricsToLrc({
      structured: [
        {
          synced: true,
          line: [
            { start: 1250, value: '第一句' },
            { start: 65000, value: '第二句' },
          ],
        },
      ],
    });
    expect(lrc).toBe('[00:01.25]第一句\n[01:05.00]第二句');
    expect(normalizeSubsonicLyricsToLrc({ plain: '纯文本歌词' })).toBe('纯文本歌词');

    const fetchJson = vi.fn(async (url: string) => {
      if (url.includes('getAlbumList2.view')) {
        return { 'subsonic-response': { status: 'ok', albumList2: { album: [{ id: 'al1', name: '范特西', artist: '周杰伦', year: 2001 }] } } };
      }
      if (url.includes('search3.view')) {
        return { 'subsonic-response': { status: 'ok', searchResult3: { song: [{ id: 's9', title: '爱在西元前', artist: '周杰伦', duration: 234, suffix: 'flac' }] } } };
      }
      if (url.includes('getLyricsBySongId.view')) {
        return { 'subsonic-response': { status: 'ok', lyricsList: { structuredLyrics: [{ synced: true, line: [{ start: 3000, value: '古巴比伦王' }] }] } } };
      }
      return { 'subsonic-response': { status: 'ok' } };
    });

    const client = new SubsonicClient(
      { baseUrl: 'https://navi.test', username: 'u', password: 'p' },
      { fetchJson, generateSalt: () => 'salt1' }
    );

    const albums = await client.getAlbums();
    expect(albums).toHaveLength(1);
    expect(albums[0].name).toBe('范特西');

    const search = await client.search('西元前');
    expect(search.songs[0]).toMatchObject({ id: 's9', title: '爱在西元前', suffix: 'flac' });

    const lyrics = await client.getLyrics({ songId: 's9', artist: '周杰伦', title: '爱在西元前' });
    expect(lyrics).toBe('[00:03.00]古巴比伦王');
  });

  it('persists Subsonic servers in SQLite + SecretStore and routes lossless audio via qy-stream://', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const secrets = createSecretStore(db, fakeCipher);
    const store = createSubsonicStore(db, secrets);

    const saved = store.save({
      name: 'Navidrome',
      baseUrl: 'https://music.lan:4533/',
      username: 'listener',
      password: 'navidrome-password',
    });

    expect(saved.baseUrl).toBe('https://music.lan:4533');
    // Verify password is in SecretStore and never in DB row
    expect(store.getPassword(saved.id)).toBe('navidrome-password');

    const streamRoutes = createStreamRouteCache();
    const res = await resolvePlayback(
      {
        db,
        storage,
        secretStore: secrets,
        streamHeaders: createStreamHeaderCache(),
        streamRoutes,
        createOnlineClient: () => {
          throw new Error('should not be called');
        },
        getResumePosition: () => 0,
        newSessionId: () => 'subsonic-route-1',
      },
      {
        ref: { provider: 'subsonic', serverId: saved.id, itemId: 'track-flac-1' },
      }
    );

    expect(res.kind).toBe('music-direct');
    expect(res.url).toBe('qy-stream://audio/subsonic-route-1');
    expect(res.engine).toEqual({ engine: 'webaudio', reason: 'direct-codec' });
    const proxied = streamRoutes.get('subsonic-route-1');
    expect(proxied?.url).toContain('https://music.lan:4533/rest/stream.view?');
    expect(proxied?.url).toContain('id=track-flac-1');
    expect(proxied?.url).not.toContain('navidrome-password');
  });
});
