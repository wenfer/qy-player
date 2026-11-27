import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-trakt-test', name),
  },
}));

import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { createSecretStore } from '../../../src/main/modules/security/secret-store';
import { PlaybackStateManager } from '../../../src/main/modules/playback-state';
import {
  buildTraktScrobblePayload,
  extractTraktProviderIds,
  TraktSyncService,
} from '../../../src/main/modules/sync/trakt-service';

const tempDirs: string[] = [];
function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'qy-trakt-'));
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

describe('QYP4-024 Trakt sync service & PlaybackStateManager non-blocking hook', () => {
  it('extracts ProviderIds (Imdb/Tmdb/Tvdb) and builds movie/episode scrobble payloads', () => {
    expect(extractTraktProviderIds({ Imdb: 'tt1375666', Tmdb: '27205', Tvdb: '121361' })).toEqual({
      imdb: 'tt1375666',
      tmdb: 27205,
      tvdb: 121361,
    });

    const moviePayload = buildTraktScrobblePayload(
      {
        mediaType: 'jellyfin',
        mediaId: 'm1',
        title: 'Inception',
        year: 2010,
        providerIds: { Imdb: 'tt1375666', Tmdb: '27205' },
      },
      42.6
    );
    expect(moviePayload).toEqual({
      movie: {
        title: 'Inception',
        year: 2010,
        ids: { imdb: 'tt1375666', tmdb: 27205 },
      },
      progress: 43,
    });

    const epPayload = buildTraktScrobblePayload(
      {
        mediaType: 'emby',
        mediaId: 'e1',
        title: 'Pilot',
        seriesName: 'Breaking Bad',
        seasonNumber: 1,
        episodeNumber: 1,
        seriesProviderIds: { Tvdb: '81189' },
        episodeProviderIds: { Imdb: 'tt0959621' },
      },
      95.2
    );
    expect(epPayload).toEqual({
      show: { title: 'Breaking Bad', ids: { tvdb: 81189 } },
      episode: { season: 1, number: 1, ids: { imdb: 'tt0959621' } },
      progress: 95,
    });
  });

  it('stores credentials in SecretStore, authenticates via device code/token, and scrobbles safely offline', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const secrets = createSecretStore(db, fakeCipher);
    const requestJson = vi.fn(async (opts: { path: string }) => {
      if (opts.path === '/oauth/device/code') {
        return {
          status: 200,
          data: { device_code: 'dev1', user_code: 'ABCD-1234', verification_url: 'https://trakt.tv/activate' },
        };
      }
      if (opts.path === '/oauth/device/token') {
        return { status: 200, data: { access_token: 'tok-xyz', refresh_token: 'ref-xyz' } };
      }
      if (opts.path === '/users/settings') {
        return { status: 200, data: { user: { username: 'cinephile' } } };
      }
      if (opts.path.startsWith('/scrobble/')) {
        return { status: 201, data: { action: 'start' } };
      }
      return { status: 404, data: null };
    });

    const trakt = new TraktSyncService(storage, secrets, { requestJson });
    const device = await trakt.startDeviceAuth('client-1');
    expect(device.userCode).toBe('ABCD-1234');

    const poll = await trakt.pollDeviceToken({
      clientId: 'client-1',
      clientSecret: 'secret-1',
      deviceCode: 'dev1',
    });
    expect(poll).toEqual({ status: 'authorized', username: 'cinephile' });
    expect(trakt.getStatus()).toMatchObject({ enabled: true, connected: true, username: 'cinephile' });

    expect(
      await trakt.scrobble(
        'start',
        { mediaType: 'jellyfin', mediaId: 'm1', title: 'Dune', providerIds: { Tmdb: '438631' } },
        10
      )
    ).toBe(true);

    // Simulate network down during scrobble -> silent false, never throws
    requestJson.mockRejectedValueOnce(new Error('ENOTFOUND'));
    expect(
      await trakt.scrobble('stop', { mediaType: 'jellyfin', mediaId: 'm1', title: 'Dune' }, 95)
    ).toBe(false);

    trakt.disconnect();
    expect(trakt.getStatus().connected).toBe(false);
    expect(trakt.getCredentials()).toBeNull();
  });

  it('never blocks PlaybackStateManager local SQLite save when Trakt hook hangs or rejects', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const fakePlayer = Object.assign(new EventEmitter(), {
      getState: () => ({ currentTime: 240, duration: 1000 }),
    });
    const events: string[] = [];

    const manager = new PlaybackStateManager(fakePlayer as never, storage, undefined, () => false);
    manager.setOnTraktScrobble(async (action) => {
      events.push(action);
      await new Promise((_, reject) => setTimeout(() => reject(new Error('offline')), 5));
    });
    manager.init();
    storage.upsertLocalMedia({ path: '/movies/test.mkv', title: 'Test Film' });
    const lm = storage.getLocalMediaByPath('/movies/test.mkv');
    manager.setCurrentMedia('local', '/movies/test.mkv', 'Test Film', undefined, lm?.id);
    fakePlayer.emit('pause', true);
    fakePlayer.emit('pause', false);
    fakePlayer.emit('eof');

    expect(storage.getProgress('local', '/movies/test.mkv')?.position).toBe(240);
    expect(events).toEqual(['start', 'pause', 'start', 'stop']);
    manager.destroy();
  });
});
