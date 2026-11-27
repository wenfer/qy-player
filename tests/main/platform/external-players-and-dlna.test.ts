import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildExternalPlayerArgs,
  detectExternalPlayers,
  launchExternalPlayer,
} from '../../../src/main/modules/platform/external-players';
import {
  buildPlaySoap,
  buildSetAVTransportUriSoap,
  buildSsdpMSearchPacket,
  buildStopSoap,
  castToDlnaDevice,
  discoverDlnaDevices,
  DlnaMediaRelay,
  parseDeviceDescriptionXml,
  parseSsdpResponse,
  stopDlnaDevice,
} from '../../../src/main/modules/dlna/ssdp-soap';

describe('QYP4-019 external players & DLNA casting', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('external player detection & launch', () => {
    it('detects Linux / macOS / Windows players deterministically and supports custom path', () => {
      const linuxPlayers = detectExternalPlayers({
        platform: 'linux',
        env: { HOME: '/home/tester' },
        exists: (p) => p === '/usr/bin/vlc' || p === '/usr/bin/celluloid' || p === '/opt/myplayer',
        customPath: '/opt/myplayer',
      });
      expect(linuxPlayers.find((p) => p.id === 'vlc')).toMatchObject({ available: true, path: '/usr/bin/vlc' });
      expect(linuxPlayers.find((p) => p.id === 'celluloid')).toMatchObject({
        available: true,
        path: '/usr/bin/celluloid',
      });
      expect(linuxPlayers.find((p) => p.id === 'custom')).toMatchObject({
        available: true,
        path: '/opt/myplayer',
        isCustom: true,
      });

      const macPlayers = detectExternalPlayers({
        platform: 'darwin',
        env: {},
        exists: (p) => p === '/Applications/IINA.app/Contents/MacOS/IINA',
      });
      expect(macPlayers.find((p) => p.id === 'iina')?.available).toBe(true);
      expect(macPlayers.find((p) => p.id === 'vlc')?.available).toBe(false);

      const winPlayers = detectExternalPlayers({
        platform: 'win32',
        env: { PROGRAMFILES: 'C:\\Program Files' },
        exists: (p) => p === 'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
      });
      expect(winPlayers.find((p) => p.id === 'potplayer')).toMatchObject({
        available: true,
        path: 'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
      });
    });

    it('builds safe args and spawns detached player without shell', () => {
      expect(
        buildExternalPlayerArgs('mpv', {
          url: 'https://emby.local/stream.mkv',
          startPosition: 120.7,
          title: 'Movie Title',
          headers: ['Authorization: Basic abc'],
        })
      ).toEqual([
        '--start=120',
        '--force-media-title=Movie Title',
        '--http-header-fields=Authorization: Basic abc',
        '--',
        'https://emby.local/stream.mkv',
      ]);

      const unref = vi.fn();
      const spawnProc = vi.fn().mockReturnValue({ pid: 4321, unref });

      const result = launchExternalPlayer(
        {
          playerId: 'vlc',
          url: 'https://jellyfin.local/v/1',
          startPosition: 45,
          title: 'Episode 1',
        },
        {
          platform: 'linux',
          exists: (p) => p === '/usr/bin/vlc',
          spawnProc,
        }
      );

      expect(result).toEqual({ ok: true, path: '/usr/bin/vlc', pid: 4321 });
      expect(spawnProc).toHaveBeenCalledWith(
        '/usr/bin/vlc',
        ['--start-time=45', '--meta-title=Episode 1', '--', 'https://jellyfin.local/v/1'],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      expect(unref).toHaveBeenCalledOnce();
    });

    it('rejects empty/control URLs and missing player binaries', () => {
      expect(launchExternalPlayer({ playerId: 'vlc', url: '   ' })).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
      });
      expect(launchExternalPlayer({ playerId: 'vlc', url: 'http://a\nb' })).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
      });
      expect(launchExternalPlayer({ playerId: 'mpv', url: '--script=/evil.lua' })).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
      });
      expect(
        launchExternalPlayer(
          { playerId: 'potplayer', url: 'https://a.com/v.mp4' },
          { platform: 'linux', exists: () => false }
        )
      ).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    });
  });

  describe('SSDP discovery, device XML & UPnP AVTransport SOAP', () => {
    it('builds valid M-SEARCH packet and parses SSDP response', () => {
      const pkt = buildSsdpMSearchPacket();
      expect(pkt).toContain('M-SEARCH * HTTP/1.1');
      expect(pkt).toContain('239.255.255.250:1900');
      expect(pkt).toContain('urn:schemas-upnp-org:device:MediaRenderer:1');

      const parsed = parseSsdpResponse(
        [
          'HTTP/1.1 200 OK',
          'CACHE-CONTROL: max-age=1800',
          'LOCATION: http://192.168.1.88:49152/description.xml',
          'ST: urn:schemas-upnp-org:device:MediaRenderer:1',
          'USN: uuid:tv-1234',
        ].join('\r\n')
      );
      expect(parsed).toEqual({
        location: 'http://192.168.1.88:49152/description.xml',
        st: 'urn:schemas-upnp-org:device:MediaRenderer:1',
        usn: 'uuid:tv-1234',
      });
      expect(parseSsdpResponse('HTTP/1.1 200 OK\r\nLOCATION: invalid-url')).toBeNull();
    });

    it('extracts AVTransport controlURL and friendlyName from device description XML', () => {
      const xml = `<?xml version="1.0"?>
        <root xmlns="urn:schemas-upnp-org:device-1-0">
          <device>
            <friendlyName>客厅电视 Sony</friendlyName>
            <manufacturer>Sony</manufacturer>
            <modelName>BRAVIA 4K</modelName>
            <UDN>uuid:sony-bravia-1</UDN>
            <serviceList>
              <service>
                <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
                <controlURL>/upnp/control/RenderingControl</controlURL>
              </service>
              <service>
                <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                <controlURL>/upnp/control/AVTransport</controlURL>
              </service>
            </serviceList>
          </device>
        </root>`;
      const device = parseDeviceDescriptionXml(xml, 'http://192.168.1.50:52235/dmr.xml');
      expect(device).toEqual({
        udn: 'uuid:sony-bravia-1',
        friendlyName: '客厅电视 Sony',
        manufacturer: 'Sony',
        modelName: 'BRAVIA 4K',
        location: 'http://192.168.1.50:52235/dmr.xml',
        controlUrl: 'http://192.168.1.50:52235/upnp/control/AVTransport',
      });
    });

    it('discovers deduplicated DLNA devices under injected dgram socket', async () => {
      let msgCb: ((buf: Buffer) => void) | undefined;
      const close = vi.fn();
      const socket = {
        on: vi.fn((event: string, cb: (arg: unknown) => void) => {
          if (event === 'message') msgCb = cb as (buf: Buffer) => void;
        }),
        bind: vi.fn((cb: () => void) => cb()),
        send: vi.fn((_b: Buffer, _o: number, _l: number, _p: number, _a: string, cb?: (err: Error | null) => void) => {
          cb?.(null);
          msgCb?.(Buffer.from('HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.50:9000/desc.xml\r\n'));
          msgCb?.(Buffer.from('HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.50:9000/desc.xml\r\n'));
        }),
        close,
      };

      const devices = await discoverDlnaDevices(
        { timeoutMs: 320 },
        {
          createSocket: () => socket as never,
          fetchText: async () =>
            '<root><device><friendlyName>Bedroom TV</friendlyName><UDN>uuid:bedroom</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/avt</controlURL></service></serviceList></device></root>',
        }
      );

      expect(devices).toHaveLength(1);
      expect(devices[0]).toMatchObject({
        udn: 'uuid:bedroom',
        friendlyName: 'Bedroom TV',
        controlUrl: 'http://192.168.1.50:9000/avt',
      });
      expect(close).toHaveBeenCalled();
    });

    it('builds escaped SOAP envelopes and casts/stops cleanly', async () => {
      const soap = buildSetAVTransportUriSoap('https://host/v.mkv?a=1&b=2', 'Tom & Jerry <1>');
      expect(soap).toContain('Tom &amp;amp; Jerry &amp;lt;1&amp;gt;');
      expect(soap).toContain('https://host/v.mkv?a=1&amp;b=2');
      expect(buildPlaySoap()).toContain('<u:Play');
      expect(buildStopSoap()).toContain('<u:Stop');

      const postSoap = vi.fn().mockResolvedValue({ status: 200, text: '<ok/>' });
      await castToDlnaDevice(
        { controlUrl: 'http://192.168.1.50:9000/avt', mediaUrl: 'http://192.168.1.10/movie.mp4', title: 'Movie' },
        { postSoap }
      );
      expect(postSoap).toHaveBeenNthCalledWith(1, 'http://192.168.1.50:9000/avt', 'SetAVTransportURI', expect.any(String));
      expect(postSoap).toHaveBeenNthCalledWith(2, 'http://192.168.1.50:9000/avt', 'Play', expect.any(String));

      await stopDlnaDevice({ controlUrl: 'http://192.168.1.50:9000/avt' }, { postSoap });
      expect(postSoap).toHaveBeenNthCalledWith(3, 'http://192.168.1.50:9000/avt', 'Stop', expect.any(String));
    });

    it('exposes local files via ephemeral HTTP Range relay for DLNA', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'qy-dlna-relay-'));
      tempDirs.push(dir);
      const samplePath = join(dir, 'sample.mp4');
      writeFileSync(samplePath, Buffer.from('0123456789abcdef'));

      const relay = new DlnaMediaRelay();
      try {
        const directUrl = await relay.expose({ url: 'https://public.cdn.example/video.mp4' });
        expect(directUrl).toBe('https://public.cdn.example/video.mp4');

        const localUrl = await relay.expose({ url: samplePath });
        const portMatch = /:(\d+)\//.exec(localUrl);
        expect(portMatch).not.toBeNull();
        const pathOnly = new URL(localUrl).pathname;
        const localTestUrl = `http://127.0.0.1:${portMatch![1]}${pathOnly}`;

        const rangeRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = http.get(localTestUrl, { headers: { Range: 'bytes=2-5' } }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
            );
          });
          req.on('error', reject);
        });
        expect(rangeRes.status).toBe(206);
        expect(rangeRes.body).toBe('2345');
      } finally {
        await relay.stop();
      }
    });
  });
});
