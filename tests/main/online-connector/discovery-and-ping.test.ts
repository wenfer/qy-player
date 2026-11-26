import { EventEmitter } from 'node:events';
import type dgram from 'node:dgram';
import { describe, it, expect, vi } from 'vitest';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { detectServer, normalizeServerUrl, determineServerType } from '../../../src/main/modules/online-connector/server-detector';
import { discoverLanServers, LAN_DISCOVERY_MAX_CONCURRENCY } from '../../../src/main/modules/online-connector/lan-discovery';
import { pingActiveSources } from '../../../src/main/modules/online-connector/server-ping';

class FakeUdpSocket extends EventEmitter {
  closed = false;
  broadcasts: Array<{ msg: string; port: number; addr: string }> = [];

  bind(_port: number, cb?: () => void) {
    cb?.();
    return this;
  }
  setBroadcast() {
    // mock no-op
  }
  send(buf: Buffer, _off: number, _len: number, port: number, addr: string) {
    this.broadcasts.push({ msg: buf.toString('utf8'), port, addr });
    if (buf.toString('utf8').includes('Jellyfin')) {
      setTimeout(() => {
        this.emit(
          'message',
          Buffer.from(
            JSON.stringify({
              Id: 'jf-udp-1',
              Name: 'LivingRoom Jellyfin',
              Address: 'http://192.168.1.55:8096',
            })
          ),
          { address: '192.168.1.55', port: 7359 }
        );
      }, 15);
    }
  }
  close() {
    this.closed = true;
  }
}

describe('QYP4-006: server-detector, lan-discovery & server-ping', () => {
  it('normalizes IP:port and identifies Jellyfin vs Emby concurrently', async () => {
    expect(normalizeServerUrl(' 192.168.1.100:8096/ ')).toBe('http://192.168.1.100:8096');
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(determineServerType({ ProductName: 'Emby Server', Version: '4.8.0.0' })).toBe('emby');
    expect(determineServerType({ Version: '10.9.11' })).toBe('jellyfin');

    const detectedEmby = await detectServer('10.0.0.5:8096', {
      httpGet: async (url) => {
        if (url === 'http://10.0.0.5:8096/emby/System/Info/Public') {
          return { Id: 'emby-1', ServerName: 'NAS Emby', Version: '4.8.10.0' };
        }
        return null;
      },
    });
    expect(detectedEmby).toEqual({
      serverType: 'emby',
      serverName: 'NAS Emby',
      normalizedUrl: 'http://10.0.0.5:8096',
      version: '4.8.10.0',
      serverId: 'emby-1',
    });
  });

  it('discovers LAN servers via UDP broadcast + bounded concurrency <= 24 and always closes UDP socket', async () => {
    const fakeSocket = new FakeUdpSocket();
    let activeProbes = 0;
    let peakConcurrency = 0;

    const results = await discoverLanServers({
      customSubnetPrefix: '192.168.88',
      udpWindowMs: 60,
      timeoutMs: 600,
      createUdpSocket: () => fakeSocket as unknown as dgram.Socket,
      listLocalSubnets: () => ['192.168.88'],
      probeUrl: async (url, port) => {
        activeProbes += 1;
        peakConcurrency = Math.max(peakConcurrency, activeProbes);
        await new Promise((r) => setTimeout(r, 5));
        activeProbes -= 1;
        if (url === 'http://192.168.88.100:5244' && port === 5244) {
          return {
            id: 'openlist:1',
            name: 'NAS OpenList',
            url,
            serverType: 'openlist',
            source: 'probe',
          };
        }
        return null;
      },
    });

    expect(fakeSocket.closed).toBe(true);
    expect(fakeSocket.broadcasts.map((b) => b.msg)).toEqual([
      'who is JellyfinServer?',
      'who is EmbyServer?',
    ]);
    expect(peakConcurrency).toBeLessThanOrEqual(LAN_DISCOVERY_MAX_CONCURRENCY);
    expect(results.some((r) => r.serverType === 'jellyfin' && r.url === 'http://192.168.1.55:8096')).toBe(true);
    expect(results.some((r) => r.serverType === 'openlist' && r.url === 'http://192.168.88.100:5244')).toBe(true);
  });

  it('pings active servers & webdav sources and marks failures offline', async () => {
    const db = openDatabaseAtPath(':memory:');
    try {
      db.prepare(
        `INSERT INTO servers (type, name, base_url, is_active) VALUES
         ('jellyfin', 'OnlineJF', 'http://jf.local:8096', 1),
         ('emby', 'OfflineEmby', 'http://emby.local:8096', 1)`
      ).run();
      db.prepare(
        `INSERT INTO library_sources (kind, name, root, purpose, enabled) VALUES
         ('webdav', 'CloudDAV', 'https://dav.local/media', 'video', 1)`
      ).run();

      const reqFn = vi.fn(async (url: string) => url.includes('jf.local') || url.includes('dav.local'));
      const pings = await pingActiveSources(db, { requestFn: reqFn });

      expect(pings['server-1'].ok).toBe(true);
      expect(pings['server-1'].status).toBe('online');
      expect(typeof pings['server-1'].rttMs).toBe('number');
      expect(pings['server-2']).toEqual({ key: 'server-2', ok: false, rttMs: null, status: 'offline' });
      expect(pings['source-1'].ok).toBe(true);
    } finally {
      db.close();
    }
  });
});
