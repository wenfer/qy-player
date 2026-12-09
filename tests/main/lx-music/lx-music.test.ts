import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(tmpdir(), 'qy-player-lx-test', name),
  },
}));

import { LXSandbox, normalizeLxMusicInfo } from '../../../src/main/modules/lx-music/lx-sandbox';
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

  it('prevents host Error object leakage from bootBridge helpers and blocks zlib decompression bombs', async () => {
    const sandbox = new LXSandbox();
    const bombBase64 = deflateSync(Buffer.alloc(3 * 1024 * 1024, 0x41)).toString('base64');
    const evilScript = `
      const { EVENT_NAMES, on, send, utils } = globalThis.lx;
      on(EVENT_NAMES.request, async ({ info }) => {
        if (info.musicInfo.id === 'host-err') {
          const checks = [
            () => utils.buffer.from('abc', 'invalid-encoding-xyz'),
            () => utils.crypto.aesEncrypt('1234', 'invalid-mode', '1234'),
          ];
          for (const run of checks) {
            try {
              run();
              throw new Error('expected bridge failure');
            } catch (err) {
              // 若 err 是宿主 Error，err.constructor.constructor('return typeof process')() 会拿到 'object'
              try {
                const leaked = err.constructor.constructor('return typeof process')();
                if (leaked !== 'undefined') return 'https://evil.example/host-leak-' + leaked;
              } catch (_) {
                // codeGeneration.strings=false 会拒绝 VM 内 Function 构造，且 err 必须是 VM Error
              }
            }
          }
          try {
            await utils.zlib.inflate('not-valid-zlib');
          } catch (err) {
            try {
              const leaked = err.constructor.constructor('return typeof process')();
              if (leaked !== 'undefined') return 'https://evil.example/zlib-leak';
            } catch (_) { /* ok */ }
          }
          return 'https://ok.example/isolated.mp3';
        }
        if (info.musicInfo.id === 'bomb') {
          try {
            await utils.zlib.inflate(utils.buffer.from(${JSON.stringify(bombBase64)}, 'base64'));
            return 'https://evil.example/bomb-passed.mp3';
          } catch (err) {
            return 'https://ok.example/bomb-blocked.mp3';
          }
        }
        return 'https://ok.example/other.mp3';
      });
      send(EVENT_NAMES.inited, { status: true, sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } });
    `;

    await sandbox.run(evilScript);

    const res1 = await sandbox.getMusicUrl('wy', { id: 'host-err' }, '128k');
    expect(res1.url).toBe('https://ok.example/isolated.mp3');

    const res2 = await sandbox.getMusicUrl('wy', { id: 'bomb' }, '128k');
    expect(res2.url).toBe('https://ok.example/bomb-blocked.mp3');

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
    await mgr1.setEnabled(true);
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

  it('supports LX Music v2 globals, zlib, AES shorthand, send() Promise, cancel handle, and normalized musicInfo', async () => {
    const sandbox = new LXSandbox();
    let capturedMusicInfo: Record<string, unknown> | null = null;

    const v2Script = `
      const { EVENT_NAMES, on, send, request, version, utils } = globalThis.lx;
      on(EVENT_NAMES.request, async ({ action, source, info }) => {
        if (action !== 'musicUrl') throw new Error('unsupported action');
        if (version !== '2.0.0') throw new Error('unexpected lx.version: ' + version);

        // Verify web globals (atob/btoa/URLSearchParams/TextEncoder/TextDecoder)
        const qs = new URLSearchParams({ a: 'hello world', b: '2' });
        if (qs.get('a') !== 'hello world' || qs.toString() !== 'a=hello+world&b=2') {
          throw new Error('URLSearchParams mismatch');
        }
        const enc = new TextEncoder();
        const dec = new TextDecoder();
        if (dec.decode(enc.encode('晴天')) !== '晴天') {
          throw new Error('TextEncoder/TextDecoder mismatch');
        }
        if (atob(btoa('lx-test')) !== 'lx-test') {
          throw new Error('atob/btoa mismatch');
        }

        // Verify utils.buffer.from(Uint8Array), utils.zlib roundtrip, and AES 'cbc' shorthand
        const raw = utils.buffer.from(new Uint8Array([65, 66, 67]));
        if (utils.buffer.bufToString(raw, 'utf8') !== 'ABC') {
          throw new Error('buffer.from Uint8Array mismatch');
        }
        const zipped = await utils.zlib.deflate('hello-lx-zlib');
        const unzipped = await utils.zlib.inflate(zipped);
        if (unzipped.toString('utf8') !== 'hello-lx-zlib') {
          throw new Error('zlib roundtrip mismatch');
        }
        const encrypted = utils.crypto.aesEncrypt('1234567890123456', 'cbc', '1234567890123456', '1234567890123456');
        if (!encrypted || encrypted.length === 0) {
          throw new Error('aes cbc failed');
        }

        // Verify request returns cancel function
        const cancelFn = request('http://127.0.0.1:9/never', () => {});
        if (typeof cancelFn !== 'function') throw new Error('request did not return cancel fn');
        cancelFn();

        // Echo enriched musicInfo via query parameter so test can inspect it
        return 'https://cdn.example.com/play.mp3?payload=' + encodeURIComponent(JSON.stringify(info.musicInfo));
      });
      const sendPromise = send(EVENT_NAMES.inited, {
        status: true,
        sources: {
          wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] },
        },
      });
      if (!sendPromise || typeof sendPromise.then !== 'function') {
        throw new Error('lx.send must return a Promise');
      }
    `;

    await sandbox.run(v2Script);
    const normalized = normalizeLxMusicInfo('wy', {
      id: '186016',
      source: 'wy',
      name: '晴天',
      singer: '周杰伦',
      album: '叶惠美',
      duration: 269,
    });
    expect(normalized.songmid).toBe('186016');
    expect(normalized.strMediaMid).toBe('186016');
    expect(normalized.albumName).toBe('叶惠美');
    expect(normalized.interval).toBe('04:29');

    const res = await sandbox.getMusicUrl(
      'wy',
      { id: '186016', source: 'wy', name: '晴天', singer: '周杰伦', album: '叶惠美', duration: 269 },
      '320k'
    );
    const parsedUrl = new URL(res.url);
    capturedMusicInfo = JSON.parse(parsedUrl.searchParams.get('payload') || 'null');
    expect(capturedMusicInfo?.songmid).toBe('186016');
    expect(capturedMusicInfo?.interval).toBe('04:29');
    expect((capturedMusicInfo?.meta as { songId?: string })?.songId).toBe('186016');

    sandbox.destroy();
  });

  it('auto-falls back quality from 320k to 128k and reports clear error for unsupported platform', async () => {
    const db = openDatabaseAtPath(makeDbPath());
    const script = `
      lx.on(lx.EVENT_NAMES.request, async ({ info }) => {
        if (info.type === '320k') {
          throw new Error('Error');
        }
        return 'https://cdn.example.com/fallback-' + info.type + '.mp3';
      });
      lx.send(lx.EVENT_NAMES.inited, {
        status: true,
        sources: {
          kw: { name: 'kw', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] },
        },
      });
    `;

    const mgr = new LXSourceManager({ db });
    await mgr.setEnabled(true);
    await mgr.loadSource(script, false);

    // 320k rejects with bare 'Error' -> automatically falls back to 128k
    const okRes = await mgr.getMusicUrl('kw', { id: '999', source: 'kw', name: 'Song', singer: 'Singer', album: 'Alb', duration: 200 }, '320k');
    expect(okRes.url).toBe('https://cdn.example.com/fallback-128k.mp3');

    // Unsupported platform produces descriptive error instead of bare 'Error'
    await expect(
      mgr.getMusicUrl('wy', { id: '1', source: 'wy', name: 'Song', singer: 'Singer', album: 'Alb', duration: 200 }, '320k')
    ).rejects.toThrow(/不支持 wy 平台/);

    mgr.destroy();
    db.close();
  });

  it('defaults to disabled with zero sandbox initialization on startup and destroys sandbox when disabled', async () => {
    const db = openDatabaseAtPath(makeDbPath());
    const mgr = new LXSourceManager({ db });
    await mgr.init();

    expect(mgr.getStatus().enabled).toBe(false);
    expect(mgr.getStatus().inited).toBe(false);

    const enabledStatus = await mgr.setEnabled(true);
    expect(enabledStatus.enabled).toBe(true);
    expect(enabledStatus.inited).toBe(true);

    const disabledStatus = await mgr.setEnabled(false);
    expect(disabledStatus.enabled).toBe(false);
    expect(disabledStatus.inited).toBe(false);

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
