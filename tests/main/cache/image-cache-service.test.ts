import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { ImageCacheService, isValidImageBuffer } from '../../../src/main/modules/cache/image-cache-service';

vi.mock('axios');

function makeJpeg(tag = 'payload'): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`-${tag}-12345678`)]);
}

describe('ImageCacheService', () => {
  let tmpDir: string;
  let service: ImageCacheService;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'img-cache-test-'));
    service = new ImageCacheService({ cacheDir: tmpDir, timeoutMs: 1000, maxRetries: 0 });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('sanitizes unsafe characters in cache key', () => {
    const safe = service.getCachePath('../../etc/passwd?x=1');
    expect(safe).not.toContain('..');
    expect(safe.startsWith(tmpDir)).toBe(true);
  });

  it('returns cached path immediately if valid file exists', async () => {
    const key = 'test-image.jpg';
    const filePath = join(tmpDir, key);
    writeFileSync(filePath, makeJpeg('cached'));

    expect(service.isCached(key)).toBe(true);
    const result = await service.ensureImage(key, 'http://example.com/image.jpg');
    expect(result).toBe(filePath);
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('downloads and saves valid image atomically when not cached', async () => {
    const key = 'new-image.jpg';
    const fakeData = makeJpeg('new');
    vi.mocked(axios.get).mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      data: fakeData,
    });

    const result = await service.ensureImage(key, 'http://example.com/new.jpg');
    const targetPath = join(tmpDir, key);
    expect(result).toBe(targetPath);
    expect(existsSync(targetPath)).toBe(true);
    expect(readFileSync(targetPath)).toEqual(fakeData);
  });

  it('deduplicates in-flight downloads for the same key', async () => {
    const key = 'shared.jpg';
    let resolveGet: (val: unknown) => void;
    const promise = new Promise((res) => {
      resolveGet = res;
    });
    vi.mocked(axios.get).mockReturnValueOnce(promise as ReturnType<typeof axios.get>);

    const req1 = service.ensureImage(key, 'http://example.com/shared.jpg');
    const req2 = service.ensureImage(key, 'http://example.com/shared.jpg');

    const sharedBuf = makeJpeg('shared');
    resolveGet!({ status: 200, headers: { 'content-type': 'image/jpeg' }, data: sharedBuf });

    const [res1, res2] = await Promise.all([req1, req2]);
    expect(res1).toBe(res2);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  it('returns null gracefully on download failure', async () => {
    const key = 'failed.jpg';
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('Network error'));

    const result = await service.ensureImage(key, 'http://example.com/failed.jpg');
    expect(result).toBeNull();
    expect(service.isCached(key)).toBe(false);
  });

  it('rejects HTTP 200 HTML/non-image responses without poisoning cache', async () => {
    expect(isValidImageBuffer(Buffer.from('<html>502</html>'), 'text/html')).toBe(false);
    const key = 'html-error.jpg';
    vi.mocked(axios.get).mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      data: Buffer.from('<html><body>Rate limited</body></html>'),
    });

    const result = await service.ensureImage(key, 'http://example.com/bad.jpg');
    expect(result).toBeNull();
    expect(existsSync(join(tmpDir, key))).toBe(false);
  });

  it('self-heals corrupted cached files on disk by removing and re-downloading', async () => {
    const key = 'corrupt.jpg';
    const filePath = join(tmpDir, key);
    writeFileSync(filePath, '<html>corrupted</html>');
    expect(service.isCached(key)).toBe(false);
    expect(existsSync(filePath)).toBe(false);

    const fresh = makeJpeg('healed');
    vi.mocked(axios.get).mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      data: fresh,
    });
    const result = await service.ensureImage(key, 'http://example.com/healed.jpg');
    expect(result).toBe(filePath);
    expect(readFileSync(filePath)).toEqual(fresh);
  });

  it('passes resolveHeaders (e.g. X-Emby-Token) to axios.get', async () => {
    const authed = new ImageCacheService({
      cacheDir: tmpDir,
      maxRetries: 0,
      resolveHeaders: () => ({ 'X-Emby-Token': 'secret-token-123' }),
    });
    vi.mocked(axios.get).mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      data: makeJpeg('auth'),
    });

    await authed.ensureImage('s1-10-Primary-tag1-500.jpg', 'https://emby.example.com/emby/Items/10/Images/Primary');
    const config = vi.mocked(axios.get).mock.calls[0]?.[1] as { headers?: Record<string, string> };
    expect(config?.headers?.['X-Emby-Token']).toBe('secret-token-123');
  });

  it('falls back to latest valid stale cache of same item when exact tag misses and remote fails', async () => {
    const olderKey = 's1-100-Primary-oldtag-500.jpg';
    const newerStaleKey = 's1-100-Primary-prevtag-800.jpg';
    const olderPath = join(tmpDir, olderKey);
    const newerPath = join(tmpDir, newerStaleKey);
    writeFileSync(olderPath, makeJpeg('older'));
    writeFileSync(newerPath, makeJpeg('newer'));
    utimesSync(olderPath, 1000, 1000);
    utimesSync(newerPath, 2000, 2000);

    vi.mocked(axios.get).mockRejectedValueOnce(new Error('503 Service Unavailable'));

    const result = await service.ensureImage(
      's1-100-Primary-newtag-500.jpg',
      'https://emby.example.com/emby/Items/100/Images/Primary?tag=newtag'
    );
    expect(result).toBe(newerPath);
  });

  it('throttles concurrent downloads to maxConcurrency', async () => {
    const throttled = new ImageCacheService({
      cacheDir: tmpDir,
      maxConcurrency: 2,
      maxRetries: 0,
    });
    let currentActive = 0;
    let maxObserved = 0;
    const resolvers: Array<() => void> = [];

    vi.mocked(axios.get).mockImplementation(
      () =>
        new Promise((resolve) => {
          currentActive += 1;
          maxObserved = Math.max(maxObserved, currentActive);
          resolvers.push(() => {
            currentActive -= 1;
            resolve({
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
              data: makeJpeg('conc'),
            });
          });
        })
    );

    const tasks = [
      throttled.ensureImage('k1.jpg', 'https://emby.example.com/1.jpg'),
      throttled.ensureImage('k2.jpg', 'https://emby.example.com/2.jpg'),
      throttled.ensureImage('k3.jpg', 'https://emby.example.com/3.jpg'),
      throttled.ensureImage('k4.jpg', 'https://emby.example.com/4.jpg'),
    ];

    await new Promise((r) => setTimeout(r, 10));
    expect(maxObserved).toBe(2);
    while (resolvers.length > 0) {
      const fn = resolvers.shift()!;
      fn();
      await new Promise((r) => setTimeout(r, 5));
    }
    const results = await Promise.all(tasks);
    expect(results.every((r) => typeof r === 'string')).toBe(true);
    expect(maxObserved).toBeLessThanOrEqual(2);
  });
});
