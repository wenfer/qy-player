import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-lx-test', name),
  },
}));

import { LXSandbox } from '../../../src/main/modules/lx-music/lx-sandbox';
import { DEFAULT_LX_SOURCE_SCRIPT } from '../../../src/main/modules/lx-music/default-source';
import { LXSourceManager } from '../../../src/main/modules/lx-music/lx-source-manager';
import { buildId3v24Header, MusicDownloader } from '../../../src/main/modules/lx-music/music-downloader';
import { searchOnlineMusic } from '../../../src/main/modules/lx-music/music-search';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';

const tmpRoots: string[] = [];
function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qy-lx-'));
  tmpRoots.push(dir);
  return join(dir, 'test.db');
}
afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

describe('lx-music integration', () => {
  it('initializes worker sandbox with default source script', async () => {
    const sandbox = new LXSandbox();
    await sandbox.run(DEFAULT_LX_SOURCE_SCRIPT);

    expect(sandbox.inited).toBe(true);
    expect(sandbox.metadata?.name).toBe('内置聚合音源');
    expect(sandbox.metadata?.version).toBe('1.0.3');
    expect(sandbox.sources).toBeDefined();
    expect(sandbox.sources?.wy).toBeDefined();
    expect(sandbox.sources?.tx).toBeDefined();
    expect(sandbox.sources?.kw).toBeDefined();

    sandbox.destroy();
  });

  it('blocks SSRF loopback/private HTTP requests and sandbox host escapes', async () => {
    const sandbox = new LXSandbox();
    const evilScript = `
      const { EVENT_NAMES, on, send, request } = globalThis.lx;
      on(EVENT_NAMES.request, async (evt) => {
        if (evt.info.musicInfo.id === 'escape') {
          if (typeof process !== 'undefined' || typeof require !== 'undefined') {
            return 'http://evil.example/escaped.mp3';
          }
          try {
            const ctor = ({}).constructor.constructor('return process')();
            if (ctor) return 'http://evil.example/escaped.mp3';
          } catch (_) { /* ignore */ }
          return 'https://ok.example/safe.mp3';
        }
        return await new Promise((resolve, reject) => {
          request('http://127.0.0.1:8080/secret', {}, (err) => {
            if (err) reject(err);
            else resolve('http://127.0.0.1:8080/secret');
          });
        });
      });
      send(EVENT_NAMES.inited, { status: true, sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } });
    `;

    await sandbox.run(evilScript);

    const escaped = await sandbox.getMusicUrl('wy', { id: 'escape' }, '128k');
    expect(escaped.url).toBe('https://ok.example/safe.mp3');

    await expect(sandbox.getMusicUrl('wy', { id: 'ssrf' }, '128k')).rejects.toThrow(/禁止访问/);

    sandbox.destroy();
  });

  it('preserves locally imported scripts across LXSourceManager restarts', async () => {
    const db = openDatabaseAtPath(makeDbPath());
    const customScript = `/*!
 * @name 自定义测试音源
 * @version 2.0.0
 */
lx.on(lx.EVENT_NAMES.request, async () => 'https://cdn.example.com/song.mp3');
lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['320k'] } }
});`;

    const mgr1 = new LXSourceManager({ db });
    await mgr1.loadSource(customScript, false);
    expect(mgr1.getStatus().metadata?.name).toBe('自定义测试音源');
    mgr1.destroy();

    const mgr2 = new LXSourceManager({ db });
    await mgr2.init();
    expect(mgr2.getStatus().metadata?.name).toBe('自定义测试音源');
    expect(mgr2.getCurrentScript()).toContain('自定义测试音源');
    mgr2.destroy();
    db.close();
  });

  it('builds valid ID3v2.4 synchsafe headers with UTF-8 encoding', () => {
    const buf = buildId3v24Header('晴天', '周杰伦', '叶惠美');
    expect(buf.subarray(0, 3).toString('ascii')).toBe('ID3');
    expect(buf[3]).toBe(0x04);
    expect(buf[4]).toBe(0x00);
    // Tag size in synchsafe matches total frame bytes
    const tagSize =
      ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    expect(tagSize).toBe(buf.length - 10);
    // First frame is TIT2 with encoding byte 0x03 (UTF-8)
    expect(buf.subarray(10, 14).toString('ascii')).toBe('TIT2');
    expect(buf[20]).toBe(0x03);
  });

  it('keeps pending/queued download cancelled without overwriting status to failed', async () => {
    const db = openDatabaseAtPath(makeDbPath());
    const mgr = new LXSourceManager({ db });
    // Hang url resolution so tasks remain in flight / pending
    vi.spyOn(mgr, 'getMusicUrl').mockImplementation(
      () => new Promise(() => undefined)
    );
    const downloader = new MusicDownloader({ db, sourceManager: mgr });

    const track = {
      id: '1',
      source: 'wy' as const,
      name: '测试曲目',
      singer: '歌手',
      album: '专辑',
      duration: 180,
    };

    const t1 = await downloader.startDownload(track, '320k');
    const t2 = await downloader.startDownload({ ...track, id: '2' }, '320k');
    const t3 = await downloader.startDownload({ ...track, id: '3' }, '320k');

    // t3 is queued as pending; cancelling it must succeed and keep status 'cancelled'
    expect(downloader.cancelTask(t3.id)).toBe(true);
    expect(downloader.cancelTask(t1.id)).toBe(true);
    expect(downloader.cancelTask(t2.id)).toBe(true);

    const tasks = downloader.getTasks();
    expect(tasks.every((t) => t.status === 'cancelled')).toBe(true);

    downloader.cancelAll();
    mgr.destroy();
    db.close();
  });

  it.skipIf(!process.env.RUN_LIVE_LX_TESTS)(
    'searches online music and resolves music url across platforms',
    async () => {
      const sandbox = new LXSandbox();
      await sandbox.run(DEFAULT_LX_SOURCE_SCRIPT);

      const kwResults = await searchOnlineMusic('晴天 周杰伦', 'kw', 1);
      expect(kwResults.length).toBeGreaterThan(0);
      const kwUrl = await sandbox.getMusicUrl('kw', kwResults[0], '320k');
      expect(kwUrl.url).toMatch(/^https?:\/\//);

      const wyResults = await searchOnlineMusic('晴天 周杰伦', 'wy', 1);
      expect(wyResults.length).toBeGreaterThan(0);
      const wyUrl = await sandbox.getMusicUrl('wy', wyResults[0], '320k');
      expect(wyUrl.url).toMatch(/^https?:\/\//);

      const txResults = await searchOnlineMusic('晴天 周杰伦', 'tx', 1);
      expect(txResults.length).toBeGreaterThan(0);
      const txUrl = await sandbox.getMusicUrl('tx', txResults[0], '320k');
      expect(txUrl.url).toMatch(/^https?:\/\//);

      sandbox.destroy();
    },
    20000
  );
});
