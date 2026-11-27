import { describe, expect, it } from 'vitest';
import {
  assertSafePublicHttpUrl,
  executeCustomSourceAction,
  isPrivateOrReservedIp,
} from '../../../src/main/modules/music-source/custom-source-sandbox';

describe('QYP4-026 custom music source worker + vm allowlist sandbox', () => {
  it('blocks private, loopback, link-local and non-HTTP URLs', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrReservedIp('fe90::1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    await expect(assertSafePublicHttpUrl('http://localhost:8096/Items')).rejects.toThrow(/本机|内网/);
    await expect(assertSafePublicHttpUrl('http://[::1]/api')).rejects.toThrow(/内网|回环/);
    await expect(assertSafePublicHttpUrl('http://100.64.0.1/api')).rejects.toThrow(/内网|回环/);
    await expect(assertSafePublicHttpUrl('http://[::ffff:7f00:1]/api')).rejects.toThrow(/内网|回环/);
    await expect(assertSafePublicHttpUrl('http://[fe90::1]/api')).rejects.toThrow(/内网|回环/);
    await expect(assertSafePublicHttpUrl('http://192.168.1.5/api')).rejects.toThrow(/内网/);
    await expect(assertSafePublicHttpUrl('file:///etc/passwd')).rejects.toThrow(/http/);
    await expect(
      assertSafePublicHttpUrl('https://evil.example.com', async () => [{ address: '127.0.0.1' }])
    ).rejects.toThrow(/内网/);

    const safe = await assertSafePublicHttpUrl('https://music.public.example/search', async () => [
      { address: '93.184.216.34' },
    ]);
    expect(safe.hostname).toBe('music.public.example');
  });

  it('runs valid script actions inside isolated worker + vm and returns results', async () => {
    const code = `
      module.exports = {
        async search(q) {
          const data = await qySource.fetchJson('https://music.public.example/api?q=' + encodeURIComponent(q));
          return data.items;
        },
      };
    `;
    const res = await executeCustomSourceAction<Array<{ id: string; title: string }>>(
      code,
      'search',
      ['晴天'],
      {
        httpFetchJson: async (url) => {
          expect(url).toContain('music.public.example');
          return { items: [{ id: '101', title: '晴天' }] };
        },
      }
    );
    expect(res).toEqual({ ok: true, result: [{ id: '101', title: '晴天' }] });
  });

  it('denies require/process/fs access and kills infinite loops on timeout', async () => {
    const escapeRes = await executeCustomSourceAction(
      `module.exports = { search() { return typeof process + ':' + typeof require('fs'); } };`,
      'search',
      [],
      { timeoutMs: 1000 }
    );
    expect(escapeRes.ok).toBe(false);

    const infiniteRes = await executeCustomSourceAction(
      `module.exports = { search() { while (true) {} } };`,
      'search',
      [],
      { timeoutMs: 250 }
    );
    expect(infiniteRes.ok).toBe(false);
    if (!infiniteRes.ok) {
      expect(infiniteRes.error).toMatch(/超时|execution timed out|Script execution/i);
    }
  });

  it('blocks prototype-chain constructor.constructor RCE escapes', async () => {
    const vectors = [
      `module.exports = { search() { return Object.constructor('return process')().version; } };`,
      `module.exports = { search() { return this.constructor.constructor('return process')().version; } };`,
      `module.exports = { search() { return qySource.fetchJson.constructor('return process')().version; } };`,
      `module.exports = { search() { try { null.x(); } catch (e) { return e.constructor.constructor('return process')().version; } } };`,
    ];
    for (const code of vectors) {
      const res = await executeCustomSourceAction(code, 'search', [], { timeoutMs: 1000 });
      expect(res.ok).toBe(false);
    }
  });
});
