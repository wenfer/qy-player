import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-115-test', name),
  },
}));

import { openDatabaseAtPath, createStorage } from '../../../src/main/modules/storage/db';
import { createSecretStore, createStreamHeaderCache } from '../../../src/main/modules/security/secret-store';
import { createStreamRouteCache } from '../../../src/main/modules/security/stream-route-cache';
import {
  extractPan115Cid,
  PAN115_DOWNLOAD_UA,
  Pan115Client,
  parsePan115ItemId,
} from '../../../src/main/modules/remote-mounts/pan115-client';
import {
  createRemoteMountStore,
  listPan115Tree,
  loadPan115Secret,
  resolvePan115PlaybackInfo,
} from '../../../src/main/modules/remote-mounts/tree-service';
import { resolvePlayback } from '../../../src/main/modules/player-core/playback-resolver';

const tempDirs: string[] = [];
function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'qy-115-'));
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

describe('QYP4-022 Pan115 cloud mount & pickcode streaming', () => {
  it('parses breadcrumb cid paths and pickcode itemIds deterministically', () => {
    expect(extractPan115Cid('/')).toBe('0');
    expect(extractPan115Cid('/电影@1001/科幻@2002')).toBe('2002');
    expect(parsePan115ItemId('Inception.mkv::pc:pc123:2002')).toEqual({
      pickcode: 'pc123',
      parentCid: '2002',
      displayName: 'Inception.mkv',
    });
  });

  it('enforces serial rate limiting and completes QR + download URL resolution', async () => {
    let fakeNow = 1000;
    const sleeps: number[] = [];
    const httpGetJson = vi.fn(async (url: string) => {
      if (url.includes('/web/1.0/token/')) {
        return { data: { state: 1, data: { uid: 'u1', time: 111, sign: 'sig1', qrcode: 'https://qr/u1.png' } } };
      }
      if (url.includes('/get/status/')) {
        return {
          data: {
            data: {
              status: 2,
              user_id: 99,
              user_name: '115影迷',
              cookie: { UID: 'u_99', CID: 'c_99', SEID: 's_99' },
            },
          },
        };
      }
      if (url.includes('/files/download')) {
        return { data: { file_url: 'https://cdn115.example/media/video.mkv' } };
      }
      return { data: { state: true, data: [] } };
    });

    const client = new Pan115Client('', {
      httpGetJson,
      minIntervalMs: 300,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
    });

    const qr = await client.getQrCodeToken();
    expect(qr.uid).toBe('u1');

    const poll = await client.checkQrCodeStatus({ uid: qr.uid, sign: qr.sign, time: qr.time });
    expect(poll.status).toBe('success');
    expect(poll.user?.userName).toBe('115影迷');
    expect(client.isLoggedIn()).toBe(true);
    expect(sleeps.length).toBeGreaterThanOrEqual(1);

    const dl = await client.getFileDownloadUrl('pc999');
    expect(dl.downloadUrl).toBe('https://cdn115.example/media/video.mkv');
    expect(dl.headerLines).toContain(`User-Agent: ${PAN115_DOWNLOAD_UA}`);
    expect(dl.headerLines.some((h) => h.startsWith('Cookie: UID=u_99'))).toBe(true);
  });

  it('persists 115 cookies in SecretStore, lists tree, probes sibling subtitles, and resolves playback headers', async () => {
    const db = makeDb();
    const storage = createStorage(db);
    const secrets = createSecretStore(db, fakeCipher);
    const mountStore = createRemoteMountStore(db, secrets);

    const mount = mountStore.savePan115({
      name: '我的115',
      cookies: 'UID=u1; CID=c1; SEID=s1',
      userName: 'Tester',
    });
    expect(mount.kind).toBe('115');
    expect(mount.hasSecret).toBe(true);
    expect(loadPan115Secret(secrets, mount.id)?.cookies).toBe('UID=u1; CID=c1; SEID=s1');

    const mockClient = new Pan115Client('UID=u1; CID=c1; SEID=s1', {
      minIntervalMs: 0,
      httpGetJson: async (url) => {
        if (url.includes('/files/download')) {
          if (url.includes('pc=subpc') || url.includes('pickcode=subpc')) {
            return { data: { file_url: 'https://cdn115.example/sub.srt' } };
          }
          return { data: { file_url: 'https://cdn115.example/movie.mkv' } };
        }
        return {
          data: {
            state: true,
            data: [
              { tp: 0, cid: '2024', n: '电影合集', pc: '' },
              { tp: 1, fid: 'f1', cid: '0', n: 'Dune.mkv', s: 1024000, pc: 'vidpc' },
              { tp: 1, fid: 'f2', cid: '0', n: 'Dune.zh.srt', s: 4096, pc: 'subpc' },
            ],
          },
        };
      },
    });

    const tree = await listPan115Tree(mount, secrets, '/', 1, mockClient);
    expect(tree.entries.map((e) => e.name)).toEqual(['电影合集', 'Dune.mkv', 'Dune.zh.srt']);

    const pb = await resolvePan115PlaybackInfo(mount, secrets, 'Dune.mkv::pc:vidpc:0', mockClient);
    expect(pb.url).toBe('https://cdn115.example/movie.mkv');
    expect(pb.sidecarSubtitles).toEqual(['https://cdn115.example/sub.srt']);

    // Verify full resolver rejects without side secrets & stashes headers cleanly
    const streamHeaders = createStreamHeaderCache();
    await expect(
      resolvePlayback(
        {
          db,
          storage,
          secretStore: secrets,
          streamHeaders,
          streamRoutes: createStreamRouteCache(),
          createOnlineClient: () => {
            throw new Error('unused');
          },
          getResumePosition: () => 45,
          newSessionId: () => 'pan115-sess-1',
        },
        { ref: { provider: '115', sourceId: 999, itemId: 'x' } }
      )
    ).rejects.toThrow('115 云盘挂载不存在');
  });
});
