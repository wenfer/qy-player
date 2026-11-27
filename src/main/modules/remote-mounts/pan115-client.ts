import http from 'node:http';
import https from 'node:https';
import type { RemoteTreeEntry } from './tree-service';
import { classifyRemoteEntryKind } from './tree-service';

export const PAN115_SECRET_NAMESPACE = 'pan115';
export const PAN115_DOWNLOAD_UA = '115disk';
const PAN115_WEB_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export interface Pan115User {
  userId: string;
  userName: string;
}

export interface Pan115QrToken {
  uid: string;
  time: number;
  sign: string;
  qrcodeUrl: string;
}

export type Pan115QrStatus = 'waiting' | 'scanned' | 'success' | 'expired' | 'cancelled';

export interface Pan115RawFile {
  id: string;
  cid: string;
  name: string;
  isFolder: boolean;
  size: number;
  pickcode: string;
  updateTime?: number;
  thumb?: string;
}

export interface Pan115ClientDeps {
  httpGetJson?: (
    url: string,
    headers?: Record<string, string>
  ) => Promise<{ data: unknown; setCookie?: string[] }>;
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

async function defaultHttpGetJson(
  urlStr: string,
  headers?: Record<string, string>
): Promise<{ data: unknown; setCookie?: string[] }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.get(
      parsed,
      { headers: headers ?? {}, timeout: 12000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            reject(new Error(`HTTP ${res.statusCode ?? 0}`));
            return;
          }
          try {
            const setCookie = Array.isArray(res.headers['set-cookie'])
              ? res.headers['set-cookie']
              : undefined;
            resolve({ data: JSON.parse(text), setCookie });
          } catch {
            reject(new Error('115 接口返回格式无效'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('115 请求超时')));
    req.on('error', reject);
  });
}

/** 从面包屑目录路径（如 `/电影@12345/动作@67890`）提取末端 115 cid，默认根目录 `'0'`。 */
export function extractPan115Cid(dirPath?: string): string {
  const clean = (dirPath ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return '0';
  const lastSeg = clean.split('/').pop() ?? '';
  const atIdx = lastSeg.lastIndexOf('@');
  if (atIdx !== -1) {
    const candidate = lastSeg.slice(atIdx + 1).trim();
    if (/^\d+$/.test(candidate)) return candidate;
  }
  if (/^\d+$/.test(lastSeg)) return lastSeg;
  return '0';
}

/** 从 115 条目路径或直接标识符解码出 pickcode、可选父 cid 及可读文件名。 */
export function parsePan115ItemId(itemId: string): {
  pickcode: string;
  parentCid?: string;
  displayName: string;
} {
  const marker = '::pc:';
  const idx = itemId.lastIndexOf(marker);
  if (idx !== -1) {
    const namePart = itemId.slice(0, idx).split('/').pop() ?? itemId;
    const tail = itemId.slice(idx + marker.length);
    const [pickcode = '', parentCid] = tail.split(':');
    return {
      pickcode: pickcode.trim(),
      parentCid: parentCid?.trim() || undefined,
      displayName: namePart,
    };
  }
  return {
    pickcode: itemId.trim(),
    displayName: itemId.trim(),
  };
}

const sharedPan115Throttle = {
  lastCallAt: 0,
  gate: Promise.resolve(),
};

/**
 * 115 云盘客户端（QYP4-022）：
 * 内置串行请求限流队列（默认 >=350ms 间隔防风控，默认跨实例共享防多次实例化绕过限流），
 * 支持二维码登录、Cookie 校验、目录与 pickcode 直链解析。
 */
export class Pan115Client {
  private cookies: string;
  private readonly httpGetJson: NonNullable<Pan115ClientDeps['httpGetJson']>;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly throttleState: { lastCallAt: number; gate: Promise<void> };

  constructor(cookies = '', deps?: Pan115ClientDeps) {
    this.cookies = cookies.trim();
    this.httpGetJson = deps?.httpGetJson ?? defaultHttpGetJson;
    this.minIntervalMs = deps?.minIntervalMs ?? 350;
    this.now = deps?.now ?? (() => Date.now());
    this.sleep = deps?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const usesCustomTimer = Boolean(deps?.now || deps?.sleep || deps?.minIntervalMs === 0);
    this.throttleState = usesCustomTimer ? { lastCallAt: 0, gate: Promise.resolve() } : sharedPan115Throttle;
  }

  getCookies(): string {
    return this.cookies;
  }

  setCookies(cookies: string): void {
    this.cookies = cookies.trim();
  }

  isLoggedIn(): boolean {
    return Boolean(this.cookies && (this.cookies.includes('UID=') || this.cookies.includes('CID=')));
  }

  private async throttledGet(url: string, withAuth = true): Promise<{ data: unknown; setCookie?: string[] }> {
    const state = this.throttleState;
    const run = async (): Promise<{ data: unknown; setCookie?: string[] }> => {
      if (this.minIntervalMs > 0) {
        const wait = this.minIntervalMs - (this.now() - state.lastCallAt);
        if (wait > 0) await this.sleep(wait);
      }
      state.lastCallAt = this.now();
      const headers: Record<string, string> = {
        'User-Agent': PAN115_WEB_UA,
      };
      if (withAuth && this.cookies) {
        headers.Cookie = this.cookies;
      }
      return this.httpGetJson(url, headers);
    };

    const next = state.gate.then(run, run);
    state.gate = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async getQrCodeToken(): Promise<Pan115QrToken> {
    const res = await this.throttledGet('https://qrcodeapi.115.com/api/1.0/web/1.0/token/', false);
    const body = res.data as {
      state?: number;
      msg?: string;
      data?: { uid?: string; time?: number; sign?: string; qrcode?: string };
    };
    if (body?.state === 1 && body.data?.uid && body.data.sign && body.data.time !== undefined) {
      const { uid, time, sign, qrcode } = body.data;
      return {
        uid,
        time,
        sign,
        qrcodeUrl: qrcode || `https://qrcodeapi.115.com/api/1.0/mac/1.0/qrcode?uid=${encodeURIComponent(uid)}`,
      };
    }
    throw new Error(body?.msg || '获取 115 登录二维码失败');
  }

  async checkQrCodeStatus(input: {
    uid: string;
    sign: string;
    time: number;
  }): Promise<{ status: Pan115QrStatus; cookies?: string; user?: Pan115User; errorMsg?: string }> {
    const qs = new URLSearchParams({
      uid: input.uid,
      sign: input.sign,
      time: String(input.time),
      _: String(Date.now()),
    });
    const res = await this.throttledGet(`https://qrcodeapi.115.com/get/status/?${qs.toString()}`, false);
    const body = res.data as {
      data?: {
        status?: number;
        cookie?: Record<string, string>;
        user_id?: string | number;
        user_name?: string;
      };
    };
    const code = body?.data?.status;
    if (code === 1) return { status: 'scanned' };
    if (code === -1) return { status: 'expired', errorMsg: '二维码已过期，请刷新' };
    if (code === -2) return { status: 'cancelled', errorMsg: '扫码已取消' };
    if (code === 2) {
      let cookieString = '';
      if (body?.data?.cookie && typeof body.data.cookie === 'object') {
        cookieString = Object.entries(body.data.cookie)
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }
      if (!cookieString && res.setCookie) {
        cookieString = res.setCookie
          .map((c) => c.split(';')[0].trim())
          .filter((kv) => kv.includes('='))
          .join('; ');
      }
      if (cookieString) this.setCookies(cookieString);
      return {
        status: 'success',
        cookies: cookieString || undefined,
        user: {
          userId: String(body?.data?.user_id ?? ''),
          userName: String(body?.data?.user_name ?? '115用户'),
        },
      };
    }
    return { status: 'waiting' };
  }

  async checkLoginStatus(): Promise<boolean> {
    if (!this.isLoggedIn()) return false;
    try {
      const res = await this.throttledGet('https://webapi.115.com/files?aid=1&cid=0&limit=1&format=json');
      const body = res.data as { state?: boolean; data?: unknown };
      return Boolean(body?.state === true || body?.data);
    } catch {
      return false;
    }
  }

  private mapRawFiles(rawList: Array<Record<string, unknown>>): Pan115RawFile[] {
    return rawList.map((item) => {
      const isFolder = item.tp === 0 || !item.fid;
      return {
        id: String(item.fid || item.cid || ''),
        cid: String(item.cid || item.fid || '0'),
        name: String(item.n || item.name || ''),
        isFolder,
        size: Number(item.s || item.size || 0),
        pickcode: String(item.pc || item.pick_code || ''),
        updateTime: Number(item.t || item.user_ptime || 0) || undefined,
        thumb: typeof item.u === 'string' ? item.u : undefined,
      };
    });
  }

  async getFiles(cid = '0', offset = 0, limit = 100): Promise<Pan115RawFile[]> {
    if (!this.isLoggedIn()) {
      throw new Error('115 云盘未登录或 Cookie 已失效');
    }
    const qs = new URLSearchParams({
      aid: '1',
      cid,
      o: 'user_ptime',
      asc: '0',
      offset: String(offset),
      show_dir: '1',
      limit: String(limit),
      format: 'json',
    });
    const res = await this.throttledGet(`https://webapi.115.com/files?${qs.toString()}`);
    const body = res.data as { state?: boolean; error?: string; msg?: string; data?: Array<Record<string, unknown>> };
    if (body?.state === false) {
      throw new Error(body.error || body.msg || '加载 115 目录失败');
    }
    return this.mapRawFiles(Array.isArray(body?.data) ? body.data : []);
  }

  async searchFiles(keyword: string, cid = '0', limit = 80): Promise<Pan115RawFile[]> {
    if (!this.isLoggedIn()) {
      throw new Error('115 云盘未登录或 Cookie 已失效');
    }
    const qs = new URLSearchParams({
      aid: '1',
      cid,
      search_value: keyword.trim(),
      offset: '0',
      limit: String(limit),
      format: 'json',
    });
    const res = await this.throttledGet(`https://webapi.115.com/files/search?${qs.toString()}`);
    const body = res.data as { state?: boolean; error?: string; msg?: string; data?: Array<Record<string, unknown>> };
    if (body?.state === false) {
      throw new Error(body.error || body.msg || '115 搜索失败');
    }
    return this.mapRawFiles(Array.isArray(body?.data) ? body.data : []);
  }

  /** 将原始 115 列表转为与 OpenList / WebDAV 共用 RemoteBrowser 的树形条目。 */
  toTreeEntries(files: ReadonlyArray<Pan115RawFile>, dirPrefix = ''): RemoteTreeEntry[] {
    const base = dirPrefix.replace(/\/+$/, '');
    const mapped = files.map((file): RemoteTreeEntry => {
      const kind = classifyRemoteEntryKind(file.name, file.isFolder);
      if (file.isFolder) {
        const cleanSeg = file.name.replace(/[/@]/g, ' ').trim() || file.cid;
        return {
          name: file.name,
          path: `${base}/${cleanSeg}@${file.cid}`,
          isDir: true,
          kind,
          size: file.size,
          ...(file.thumb ? { thumb: file.thumb } : {}),
        };
      }
      return {
        name: file.name,
        path: `${file.name}::pc:${file.pickcode}:${file.cid}`,
        isDir: false,
        kind,
        size: file.size,
        ...(file.thumb ? { thumb: file.thumb } : {}),
      };
    });
    return mapped.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  async getFileDownloadUrl(
    pickcode: string
  ): Promise<{ downloadUrl: string; headerLines: string[] }> {
    if (!this.isLoggedIn()) {
      throw new Error('115 云盘未登录或 Cookie 已失效');
    }
    const qs = new URLSearchParams({ pickcode: pickcode.trim() });
    const res = await this.throttledGet(`https://webapi.115.com/files/download?${qs.toString()}`);
    const body = res.data as { file_url?: string; msg?: string; error?: string };
    if (!body?.file_url) {
      throw new Error(body?.msg || body?.error || '获取 115 播放直链失败');
    }
    return {
      downloadUrl: body.file_url,
      headerLines: [`User-Agent: ${PAN115_DOWNLOAD_UA}`, `Cookie: ${this.cookies}`],
    };
  }
}
