import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-downloads-test', name),
  },
}));

import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { createSecretStore, createStreamHeaderCache } from '../../../src/main/modules/security/secret-store';
import { createStreamRouteCache } from '../../../src/main/modules/security/stream-route-cache';
import { OfflineDownloadManager } from '../../../src/main/modules/downloads/download-manager';
import { resolvePlayback } from '../../../src/main/modules/player-core/playback-resolver';

const tempDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const fakeCipher = {
  isEncryptionAvailable: () => true,
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
};

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('QYP4-023 OfflineDownloadManager & offline-first playback resolver', () => {
  it('supports .part temp file, HTTP Range resume after restart/pause, and atomic completion', async () => {
    const dir = makeTmpDir('qy-dl-');
    const db = openDatabaseAtPath(join(dir, 'test.db'));
    const dlDir = join(dir, 'downloads');

    const payload = Buffer.from('HELLO_WORLD_OFFLINE_VIDEO_STREAM_DATA');
    const splitIdx = 11;
    let callCount = 0;

    let manager = new OfflineDownloadManager(db, {
      getDownloadDir: () => dlDir,
      resolveTarget: async () => ({ url: 'https://emby.lan/Videos/ep1/stream' }),
      openStream: async ({ rangeStart }) => {
        callCount += 1;
        const stream = new PassThrough();
        if (callCount === 1) {
          // Deliver first chunk cleanly to consumer before dropping the connection
          setTimeout(() => {
            stream.write(payload.subarray(0, splitIdx), () => {
              setTimeout(() => stream.destroy(new Error('NETWORK_DROP')), 10);
            });
          }, 10);
          return {
            statusCode: 200,
            contentLength: payload.length,
            acceptsRanges: true,
            stream,
            abort: () => stream.destroy(),
          };
        }
        // Second call resumes from existing .part size using HTTP 206
        expect(rangeStart).toBe(splitIdx);
        queueMicrotask(() => {
          stream.end(payload.subarray(rangeStart));
        });
        return {
          statusCode: 206,
          contentLength: payload.length,
          acceptsRanges: true,
          stream,
          abort: () => stream.destroy(),
        };
      },
    });

    const { enqueued } = manager.enqueue([
      {
        ref: { provider: 'jellyfin', serverId: 1, itemId: 'ep-1' },
        title: 'Episode 1',
        seriesId: 'ser-1',
        seriesName: 'Test Show',
        seasonNumber: 1,
        episodeNumber: 1,
        fileExt: '.mkv',
      },
    ]);
    expect(enqueued).toHaveLength(1);

    await vi.waitFor(() => {
      expect(manager.get(enqueued[0].id)?.status).toBe('failed');
    });
    expect(existsSync(`${enqueued[0].filePath}.part`)).toBe(true);
    expect(existsSync(enqueued[0].filePath)).toBe(false);

    // Resume interrupted task
    manager.resume(enqueued[0].id);
    await vi.waitFor(() => {
      expect(manager.get(enqueued[0].id)?.status).toBe('completed');
    });
    expect(existsSync(`${enqueued[0].filePath}.part`)).toBe(false);
    expect(readFileSync(enqueued[0].filePath).equals(payload)).toBe(true);

    // Offline-first playback hits completed local file EVEN WITH NO NETWORK / MISSING SERVER
    const storage = createStorage(db);
    const secrets = createSecretStore(db, fakeCipher);
    const offlineResolved = await resolvePlayback(
      {
        db,
        storage,
        secretStore: secrets,
        streamHeaders: createStreamHeaderCache(),
        streamRoutes: createStreamRouteCache(),
        createOnlineClient: () => {
          throw new Error('Network unreachable');
        },
        getResumePosition: (_type, mediaId) => (mediaId === 'ep-1' ? 123 : 0),
      },
      {
        ref: { provider: 'jellyfin', serverId: 1, itemId: 'ep-1' },
      }
    );

    expect(offlineResolved.kind).toBe('local-file');
    expect(offlineResolved.url).toBe(enqueued[0].filePath);
    expect(offlineResolved.startPosition).toBe(123);
    expect(offlineResolved.mediaContext.seriesName).toBe('Test Show');

    // Removing deletes file cleanly
    expect(manager.remove(enqueued[0].id)).toBe(true);
    expect(existsSync(enqueued[0].filePath)).toBe(false);
  });

  it('enforces max concurrency <= 2, reconciles stale rows on startup, and enforces quota', () => {
    const dir = makeTmpDir('qy-dl-quota-');
    const db = openDatabaseAtPath(join(dir, 'test.db'));
    const dlDir = join(dir, 'downloads');

    const active = new Map<number, PassThrough>();
    const manager = new OfflineDownloadManager(db, {
      getDownloadDir: () => dlDir,
      getQuotaBytes: () => 500,
      resolveTarget: async ({ ref }) => ({ url: `https://s/${ref.itemId}` }),
      openStream: async () => {
        const stream = new PassThrough();
        active.set(active.size + 1, stream);
        return {
          statusCode: 200,
          contentLength: 100,
          acceptsRanges: true,
          stream,
          abort: () => stream.destroy(),
        };
      },
    });

    manager.enqueue([
      {
        ref: { provider: 'emby', serverId: 1, itemId: 'e1' },
        title: 'E1',
        mediaSourceId: 'ms-1080-h264',
      },
      { ref: { provider: 'emby', serverId: 1, itemId: 'e2' }, title: 'E2' },
      { ref: { provider: 'emby', serverId: 1, itemId: 'e3' }, title: 'E3' },
    ]);

    const rows = manager.list();
    expect(rows.find((r) => r.itemId === 'e1')?.mediaSourceId).toBe('ms-1080-h264');
    expect(rows.filter((r) => r.status === 'downloading')).toHaveLength(2);
    expect(rows.filter((r) => r.status === 'queued')).toHaveLength(1);

    // Reconcile interrupted on restart converts downloading -> paused
    manager.reconcileInterrupted();
    expect(manager.list().filter((r) => r.status === 'paused')).toHaveLength(2);

    // Pause remaining queued item and cleanup streams
    for (const s of active.values()) s.destroy();

    // Quota exhaustion check
    writeFileSync(join(dlDir, 'big.part'), Buffer.alloc(600));
    db.prepare(
      `INSERT INTO offline_downloads (provider, owner_id, item_id, title, file_path, status) VALUES ('emby', 1, 'big', 'Big', ?, 'paused')`
    ).run(join(dlDir, 'big'));
    expect(() =>
      manager.enqueue([{ ref: { provider: 'emby', serverId: 1, itemId: 'e4' }, title: 'E4' }])
    ).toThrow(/配额/);
  });
});
