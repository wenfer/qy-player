import dgram from 'node:dgram';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { createReadStream, statSync } from 'node:fs';
import { extname } from 'node:path';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';

export interface DlnaDevice {
  udn: string;
  friendlyName: string;
  location: string;
  controlUrl: string;
  manufacturer?: string;
  modelName?: string;
}

export interface DlnaDiscoverDeps {
  createSocket?: () => {
    on(event: 'message', cb: (msg: Buffer) => void): void;
    on(event: 'error', cb: (err: Error) => void): void;
    bind(cb: () => void): void;
    send(msg: Buffer, offset: number, length: number, port: number, address: string, cb?: (err: Error | null) => void): void;
    close(): void;
  };
  fetchText?: (url: string, timeoutMs: number) => Promise<string>;
}

export interface DlnaHttpDeps {
  postSoap?: (controlUrl: string, soapAction: string, body: string) => Promise<{ status: number; text: string }>;
}

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const AV_TRANSPORT_TYPE = 'urn:schemas-upnp-org:service:AVTransport:1';
const MEDIA_RENDERER_ST = 'urn:schemas-upnp-org:device:MediaRenderer:1';

/** 构造 SSDP M-SEARCH 发现报文。 */
export function buildSsdpMSearchPacket(searchTarget = MEDIA_RENDERER_ST, mxSeconds = 2): string {
  return [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mxSeconds}`,
    `ST: ${searchTarget}`,
    '',
    '',
  ].join('\r\n');
}

/** 解析单条 SSDP 响应中的 LOCATION / USN / ST 字段。 */
export function parseSsdpResponse(raw: string): { location: string; usn?: string; st?: string } | null {
  const lines = raw.split(/\r?\n/);
  let location = '';
  let usn: string | undefined;
  let st: string | undefined;

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    if (!val) continue;
    if (key === 'location') location = val;
    else if (key === 'usn') usn = val;
    else if (key === 'st') st = val;
  }

  if (!location || !/^https?:\/\//i.test(location)) {
    return null;
  }
  return { location, usn, st };
}

function readXmlTag(xml: string, tagName: string): string | undefined {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const match = re.exec(xml);
  return match?.[1]?.trim() || undefined;
}

/** 解析 UPnP Device Description XML，提取 AVTransport 控制点。 */
export function parseDeviceDescriptionXml(xml: string, locationUrl: string): DlnaDevice | null {
  if (!xml) return null;
  const serviceBlocks = xml.match(/<(?:[a-zA-Z0-9_-]+:)?service\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?service>/gi) ?? [];
  let controlPath: string | undefined;
  for (const block of serviceBlocks) {
    const st = readXmlTag(block, 'serviceType');
    if (st && st.toLowerCase().includes('avtransport')) {
      controlPath = readXmlTag(block, 'controlURL');
      if (controlPath) break;
    }
  }
  if (!controlPath) return null;

  const urlBase = readXmlTag(xml, 'URLBase') ?? locationUrl;
  let controlUrl: string;
  try {
    controlUrl = new URL(controlPath, urlBase).toString();
  } catch {
    return null;
  }

  const friendlyName = readXmlTag(xml, 'friendlyName') ?? new URL(locationUrl).hostname;
  const udn = readXmlTag(xml, 'UDN') ?? locationUrl;
  const manufacturer = readXmlTag(xml, 'manufacturer');
  const modelName = readXmlTag(xml, 'modelName');

  return {
    udn,
    friendlyName,
    location: locationUrl,
    controlUrl,
    ...(manufacturer ? { manufacturer } : {}),
    ...(modelName ? { modelName } : {}),
  };
}

export function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function guessMimeType(urlOrPath: string): string {
  const clean = urlOrPath.split('?')[0] ?? urlOrPath;
  const ext = extname(clean).toLowerCase();
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.ts' || ext === '.m2ts') return 'video/mp2t';
  if (ext === '.avi') return 'video/x-msvideo';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.mp3') return 'audio/mpeg';
  return 'video/mp4';
}

export function buildSetAVTransportUriSoap(mediaUrl: string, title = 'QY Player Cast', mimeType?: string): string {
  const mime = mimeType ?? guessMimeType(mediaUrl);
  const didl = [
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"',
    ' xmlns:dc="http://purl.org/dc/elements/1.1/"',
    ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">',
    '<item id="0" parentID="-1" restricted="1">',
    `<dc:title>${escapeXml(title)}</dc:title>`,
    '<upnp:class>object.item.videoItem</upnp:class>',
    `<res protocolInfo="http-get:*:${escapeXml(mime)}:*">${escapeXml(mediaUrl)}</res>`,
    '</item>',
    '</DIDL-Lite>',
  ].join('');

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
    '<s:Body>',
    `<u:SetAVTransportURI xmlns:u="${AV_TRANSPORT_TYPE}">`,
    '<InstanceID>0</InstanceID>',
    `<CurrentURI>${escapeXml(mediaUrl)}</CurrentURI>`,
    `<CurrentURIMetaData>${escapeXml(didl)}</CurrentURIMetaData>`,
    '</u:SetAVTransportURI>',
    '</s:Body>',
    '</s:Envelope>',
  ].join('');
}

export function buildPlaySoap(): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
    '<s:Body>',
    `<u:Play xmlns:u="${AV_TRANSPORT_TYPE}">`,
    '<InstanceID>0</InstanceID>',
    '<Speed>1</Speed>',
    '</u:Play>',
    '</s:Body>',
    '</s:Envelope>',
  ].join('');
}

export function buildStopSoap(): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
    '<s:Body>',
    `<u:Stop xmlns:u="${AV_TRANSPORT_TYPE}">`,
    '<InstanceID>0</InstanceID>',
    '</u:Stop>',
    '</s:Body>',
    '</s:Envelope>',
  ].join('');
}

function httpRequestBuffer(
  urlStr: string,
  options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; timeoutMs: number }
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(
      parsed,
      {
        method: options.method ?? 'GET',
        headers: options.headers,
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('HTTP timeout'));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function defaultFetchText(url: string, timeoutMs: number): Promise<string> {
  const res = await httpRequestBuffer(url, { method: 'GET', timeoutMs });
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  return res.text;
}

async function defaultPostSoap(
  controlUrl: string,
  soapAction: string,
  body: string
): Promise<{ status: number; text: string }> {
  return httpRequestBuffer(controlUrl, {
    method: 'POST',
    timeoutMs: 5000,
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      SOAPAction: `"${AV_TRANSPORT_TYPE}#${soapAction}"`,
    },
    body,
  });
}

/**
 * 3 秒内基于纯 Node UDP SSDP 组播发现局域网内支持的 DLNA MediaRenderer 设备。
 */
export async function discoverDlnaDevices(
  options?: { timeoutMs?: number },
  deps?: DlnaDiscoverDeps
): Promise<DlnaDevice[]> {
  const timeoutMs = Math.min(Math.max(options?.timeoutMs ?? 2400, 300), 3000);
  const socket = deps?.createSocket ? deps.createSocket() : dgram.createSocket('udp4');
  const fetchText = deps?.fetchText ?? defaultFetchText;
  const seenLocations = new Set<string>();

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // socket may already be closed
      }
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    socket.on('message', (buf) => {
      const parsed = parseSsdpResponse(buf.toString('utf8'));
      if (parsed?.location) {
        seenLocations.add(parsed.location);
      }
    });

    socket.on('error', () => {
      finish();
    });

    socket.bind(() => {
      const packet = Buffer.from(buildSsdpMSearchPacket(MEDIA_RENDERER_ST, Math.max(1, Math.floor(timeoutMs / 1000))), 'utf8');
      socket.send(packet, 0, packet.length, SSDP_PORT, SSDP_ADDR, (err) => {
        if (err) finish();
      });
    });
  });

  const locations = Array.from(seenLocations);
  const devices: DlnaDevice[] = [];
  const seenUdns = new Set<string>();

  await Promise.all(
    locations.map(async (location) => {
      try {
        const xml = await fetchText(location, 1500);
        const device = parseDeviceDescriptionXml(xml, location);
        if (device && !seenUdns.has(device.udn)) {
          seenUdns.add(device.udn);
          devices.push(device);
        }
      } catch {
        // Ignore single unresponsive device description
      }
    })
  );

  return devices;
}

export async function castToDlnaDevice(
  input: { controlUrl: string; mediaUrl: string; title?: string; mimeType?: string },
  deps?: DlnaHttpDeps
): Promise<void> {
  const postSoap = deps?.postSoap ?? defaultPostSoap;
  const setUriXml = buildSetAVTransportUriSoap(input.mediaUrl, input.title, input.mimeType);
  const setRes = await postSoap(input.controlUrl, 'SetAVTransportURI', setUriXml);
  if (setRes.status >= 400) {
    throw new Error(`DLNA SetAVTransportURI 失败 (HTTP ${setRes.status})`);
  }
  const playRes = await postSoap(input.controlUrl, 'Play', buildPlaySoap());
  if (playRes.status >= 400) {
    throw new Error(`DLNA Play 失败 (HTTP ${playRes.status})`);
  }
}

export async function stopDlnaDevice(
  input: { controlUrl: string },
  deps?: DlnaHttpDeps
): Promise<void> {
  const postSoap = deps?.postSoap ?? defaultPostSoap;
  const res = await postSoap(input.controlUrl, 'Stop', buildStopSoap());
  if (res.status >= 400) {
    throw new Error(`DLNA Stop 失败 (HTTP ${res.status})`);
  }
}

function getPrimaryLanIpv4(): string {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

interface RelayTarget {
  token: string;
  kind: 'file' | 'http';
  target: string;
  headers?: Record<string, string>;
}

/**
 * 轻量局域网 HTTP Range 中继：将本地文件或带认证头的 WebDAV 流转为纯 HTTP URL 供电视拉取。
 */
export class DlnaMediaRelay {
  private server: http.Server | null = null;
  private activeTarget: RelayTarget | null = null;
  private port = 0;

  async expose(input: { url: string; headers?: Record<string, string> }): Promise<string> {
    const isHttp = /^https?:\/\//i.test(input.url);
    const hasHeaders = Boolean(input.headers && Object.keys(input.headers).length > 0);
    let isLoopbackHttp = false;
    if (isHttp) {
      try {
        const h = new URL(input.url).hostname.toLowerCase();
        isLoopbackHttp = h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
      } catch {
        // ignore
      }
    }
    if (isHttp && !hasHeaders && !isLoopbackHttp) {
      return input.url;
    }

    await this.ensureListening();
    const token = randomUUID();
    this.activeTarget = {
      token,
      kind: isHttp ? 'http' : 'file',
      target: input.url,
      headers: input.headers,
    };
    const ext = extname(input.url.split('?')[0] ?? '') || '.mp4';
    const ip = getPrimaryLanIpv4();
    return `http://${ip}:${this.port}/cast/${token}/stream${ext}`;
  }

  async stop(): Promise<void> {
    this.activeTarget = null;
    if (this.server) {
      const s = this.server;
      this.server = null;
      this.port = 0;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  }

  private async ensureListening(): Promise<void> {
    if (this.server && this.port > 0) return;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(0, '0.0.0.0', () => {
        const addr = this.server?.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const current = this.activeTarget;
    if (!current || !req.url?.startsWith(`/cast/${current.token}/`)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    if (current.kind === 'file') {
      try {
        const stat = statSync(current.target);
        const total = stat.size;
        const mime = guessMimeType(current.target);
        const range = req.headers.range;
        if (range) {
          const match = /^bytes=(\d+)-(\d*)$/i.exec(range.trim());
          const start = match ? Number(match[1]) : 0;
          const end = match && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
          if (start >= total || end < start) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Content-Type': mime,
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          const rangeStream = createReadStream(current.target, { start, end });
          rangeStream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          req.once('close', () => rangeStream.destroy());
          res.once('close', () => rangeStream.destroy());
          rangeStream.pipe(res);
          return;
        }
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total),
          'Content-Type': mime,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const fullStream = createReadStream(current.target);
        fullStream.on('error', () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        req.once('close', () => fullStream.destroy());
        res.once('close', () => fullStream.destroy());
        fullStream.pipe(res);
      } catch {
        res.writeHead(404);
        res.end('File Unavailable');
      }
      return;
    }

    try {
      const upstreamHeaders: Record<string, string> = { ...(current.headers ?? {}) };
      if (req.headers.range) upstreamHeaders.Range = req.headers.range;
      const parsed = new URL(current.target);
      const transport = parsed.protocol === 'https:' ? https : http;
      const upstreamReq = transport.request(
        parsed,
        { method: req.method ?? 'GET', headers: upstreamHeaders },
        (upstreamRes) => {
          const forwardHeaders: Record<string, string | string[]> = {};
          for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const v = upstreamRes.headers[h];
            if (v) forwardHeaders[h] = v;
          }
          res.writeHead(upstreamRes.statusCode ?? 200, forwardHeaders);
          upstreamRes.pipe(res);
        }
      );
      upstreamReq.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.once('close', () => {
        upstreamReq.destroy();
      });
      upstreamReq.end();
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  }
}
