import { describe, expect, it } from 'vitest';
import {
  assertSafePublicHttpUrl,
  createHttpsAgentPair,
  isPrivateHost,
  isPrivateOrReservedIp,
  pickHttpsAgent,
  resolveAxiosProxy,
  sanitizeMpvProxyEnv,
} from '../../../src/main/modules/security/net-guard';

describe('net-guard (isPrivateHost, SSRF guard & TLS policy)', () => {
  it('blocks private, loopback, link-local, CGNAT and non-HTTP URLs via SSRF guard', async () => {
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
  it('identifies private IPv4, loopback, and link-local hosts', () => {
    expect(isPrivateHost('127.0.0.1')).toBe(true);
    expect(isPrivateHost('10.20.30.40')).toBe(true);
    expect(isPrivateHost('192.168.1.100')).toBe(true);
    expect(isPrivateHost('172.16.0.1')).toBe(true);
    expect(isPrivateHost('172.31.255.254')).toBe(true);
    expect(isPrivateHost('169.254.169.254')).toBe(true);
    expect(isPrivateHost('0.0.0.0')).toBe(true);

    expect(isPrivateHost('172.32.0.1')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('1.1.1.1')).toBe(false);
  });

  it('identifies private IPv6, IPv4-mapped IPv6, and local domain names', () => {
    expect(isPrivateHost('::1')).toBe(true);
    expect(isPrivateHost('[::1]')).toBe(true);
    expect(isPrivateHost('fc00::1')).toBe(true);
    expect(isPrivateHost('fd12:3456:789a::1')).toBe(true);
    expect(isPrivateHost('fe80::1')).toBe(true);
    expect(isPrivateHost('::ffff:192.168.1.10')).toBe(true);
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('nas.local')).toBe(true);
    expect(isPrivateHost('emby.lan')).toBe(true);

    expect(isPrivateHost('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateHost('media.example.com')).toBe(false);
    expect(isPrivateHost('')).toBe(false);
  });

  it('picks lanAgent for LAN/localhost URLs and strictAgent for public/invalid URLs', () => {
    const pair = createHttpsAgentPair({ keepAlive: true });

    expect(pickHttpsAgent('https://192.168.1.50:8920/emby', pair)).toBe(pair.lanAgent);
    expect(pickHttpsAgent('https://localhost:5244', pair)).toBe(pair.lanAgent);
    expect(pickHttpsAgent('nas.local', pair)).toBe(pair.lanAgent);

    expect(pickHttpsAgent('https://media.example.com:8920', pair)).toBe(pair.strictAgent);
    expect(pickHttpsAgent('https://1.1.1.1/file.mkv', pair)).toBe(pair.strictAgent);
    expect(pickHttpsAgent('not a://valid url', pair)).toBe(pair.strictAgent);
  });

  it('bypasses proxy for private hosts, NO_PROXY matches, and unsupported SOCKS proxy env vars', () => {
    expect(
      resolveAxiosProxy('http://192.168.1.10:8096/Items', { HTTP_PROXY: 'http://127.0.0.1:7890' })
    ).toBe(false);
    expect(
      resolveAxiosProxy('https://localhost:8443/System/Info/Public', {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      })
    ).toBe(false);
    expect(
      resolveAxiosProxy('https://yj.192815.xyz:8443/System/Info/Public', {
        HTTPS_PROXY: 'socks5://127.0.0.1:7897',
      })
    ).toBe(false);
    expect(
      resolveAxiosProxy('https://yj.192815.xyz:8443/System/Info/Public', {
        https_proxy: 'socks5h://127.0.0.1:7897',
      })
    ).toBe(false);
    expect(
      resolveAxiosProxy('http://example.com/api', {
        http_proxy: 'socks4://127.0.0.1:1080',
      })
    ).toBe(false);
    expect(
      resolveAxiosProxy('https://yj.192815.xyz:8443/System/Info/Public', {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      })
    ).toBeUndefined();
    expect(
      resolveAxiosProxy('https://yj.192815.xyz:8443/System/Info/Public', {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        NO_PROXY: '192815.xyz',
      })
    ).toBe(false);
    expect(resolveAxiosProxy('https://yj.192815.xyz:8443/System/Info/Public', {})).toBeUndefined();
  });

  it('strips unsupported socks proxy env vars for mpv while preserving http proxies', () => {
    const cleaned = sanitizeMpvProxyEnv({
      PATH: '/usr/bin',
      LD_LIBRARY_PATH: '/home/user/.local/lib',
      http_proxy: 'socks5://127.0.0.1:7897',
      HTTPS_PROXY: 'socks5h://127.0.0.1:7897',
      ALL_PROXY: 'socks5://127.0.0.1:7897',
      HTTP_PROXY: 'http://127.0.0.1:7890',
    });

    expect(cleaned.PATH).toBe('/usr/bin');
    expect(cleaned.LD_LIBRARY_PATH).toBe('/home/user/.local/lib');
    expect(cleaned.http_proxy).toBeUndefined();
    expect(cleaned.HTTPS_PROXY).toBeUndefined();
    expect(cleaned.ALL_PROXY).toBeUndefined();
    expect(cleaned.HTTP_PROXY).toBe('http://127.0.0.1:7890');
  });
});
