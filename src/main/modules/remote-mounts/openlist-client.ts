import axios, { type AxiosInstance } from 'axios';
import http from 'node:http';
import https from 'node:https';

function isPrivateHost(host: string): boolean {
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.lan')
  ) {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16, timeout: 15000 });
const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 16,
  timeout: 15000,
  rejectUnauthorized: false,
});

export interface OpenListConfig {
  url: string;
  token?: string;
  username?: string;
  password?: string;
}

export interface OpenListFileItem {
  name: string;
  size: number;
  isDir: boolean;
  modified: string;
  rawUrl?: string;
  thumb?: string;
  type: number;
  path: string;
}

export class OpenListAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenListAuthError';
  }
}

export class OpenListClient {
  private readonly baseUrl: string;
  private readonly client: AxiosInstance;
  private token?: string;
  private username?: string;
  private password?: string;

  constructor(config: OpenListConfig) {
    this.baseUrl = config.url.replace(/\/+$/, '');
    this.token = config.token;
    this.username = config.username;
    this.password = config.password;

    let isPrivate = false;
    try {
      isPrivate = isPrivateHost(new URL(this.baseUrl).hostname);
    } catch {
      // malformed URL fallback
    }

    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: 15000,
      httpAgent,
      httpsAgent,
      proxy: isPrivate ? false : undefined,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  getToken(): string | undefined {
    return this.token;
  }

  setToken(token: string): void {
    this.token = token;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) h.Authorization = this.token;
    return h;
  }

  async login(): Promise<string> {
    if (!this.username || !this.password) {
      throw new OpenListAuthError('OpenList 登录需要用户名和密码');
    }
    const res = await this.client.post('/api/auth/login', {
      username: this.username,
      password: this.password,
    });
    const body = res.data as { code?: number; message?: string; data?: { token?: string } };
    if (body?.code !== 200 || !body.data?.token) {
      throw new OpenListAuthError(body?.message || 'OpenList 登录失败：未返回 Token');
    }
    this.token = String(body.data.token);
    return this.token;
  }

  private async postAuthed<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const exec = async () => {
      const res = await this.client.post(path, payload, { headers: this.headers() });
      const body = res.data as { code?: number; message?: string; data?: T };
      if (body?.code === 401 || body?.code === 403) {
        throw new OpenListAuthError(body.message || 'OpenList 认证已失效');
      }
      if (body?.code !== 200) {
        throw new Error(body?.message || `OpenList 请求失败 (${body?.code ?? res.status})`);
      }
      return body.data as T;
    };
    try {
      return await exec();
    } catch (err) {
      if (err instanceof OpenListAuthError && this.username && this.password) {
        await this.login();
        return exec();
      }
      throw err;
    }
  }

  async listFiles(dirPath = '/', page = 1, perPage = 200): Promise<{ items: OpenListFileItem[]; total: number }> {
    const normalizedPath = dirPath.startsWith('/') ? dirPath : `/${dirPath}`;
    const data = await this.postAuthed<{
      content?: Array<Record<string, unknown>>;
      total?: number;
    }>('/api/fs/list', {
      path: normalizedPath,
      page,
      per_page: Math.min(200, Math.max(1, perPage)),
      refresh: false,
    });
    const contentList = Array.isArray(data?.content) ? data.content : [];
    const total = typeof data?.total === 'number' ? data.total : contentList.length;
    const items: OpenListFileItem[] = contentList.map((item) => {
      const isDir = Boolean(item.is_dir);
      const name = String(item.name || '');
      const itemPath = normalizedPath.endsWith('/')
        ? `${normalizedPath}${name}`
        : `${normalizedPath}/${name}`;
      return {
        name,
        size: Number(item.size) || 0,
        isDir,
        modified: String(item.modified || ''),
        rawUrl: item.raw_url ? String(item.raw_url) : undefined,
        thumb: item.thumb ? String(item.thumb) : undefined,
        type: Number(item.type) || (isDir ? 1 : 0),
        path: itemPath,
      };
    });
    return { items, total };
  }

  async getFileDetail(filePath: string): Promise<OpenListFileItem> {
    const normalizedPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
    const data = await this.postAuthed<Record<string, unknown>>('/api/fs/get', {
      path: normalizedPath,
    });
    if (!data) throw new Error('OpenList 未返回文件详情');
    const rawUrl = data.raw_url ? String(data.raw_url) : `${this.baseUrl}/d${normalizedPath}`;
    return {
      name: String(data.name || ''),
      size: Number(data.size) || 0,
      isDir: Boolean(data.is_dir),
      modified: String(data.modified || ''),
      rawUrl,
      thumb: data.thumb ? String(data.thumb) : undefined,
      type: Number(data.type) || 2,
      path: normalizedPath,
    };
  }

  async getStreamUrl(filePath: string): Promise<string> {
    try {
      const detail = await this.getFileDetail(filePath);
      if (detail.rawUrl) return detail.rawUrl;
    } catch {
      // fallback to /d route
    }
    const normalizedPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
    const directUrl = `${this.baseUrl}/d${normalizedPath}`;
    return this.token ? `${directUrl}?sign=${encodeURIComponent(this.token)}` : directUrl;
  }

  async search(keyword: string, parentPath = '/'): Promise<OpenListFileItem[]> {
    const normalizedParent = parentPath.startsWith('/') ? parentPath : `/${parentPath}`;
    const data = await this.postAuthed<{ content?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(
      '/api/fs/search',
      {
        parent: normalizedParent,
        keywords: keyword,
        page: 1,
        per_page: 50,
      }
    );
    const rawList = Array.isArray((data as { content?: unknown[] })?.content)
      ? ((data as { content: Array<Record<string, unknown>> }).content)
      : Array.isArray(data)
        ? data
        : [];
    return rawList.map((item) => {
      const name = String(item.name || '');
      const isDir = Boolean(item.is_dir);
      const parent = String(item.parent || '/');
      const itemPath = parent.endsWith('/') ? `${parent}${name}` : `${parent}/${name}`;
      return {
        name,
        size: Number(item.size) || 0,
        isDir,
        modified: String(item.modified || ''),
        rawUrl: item.raw_url ? String(item.raw_url) : undefined,
        thumb: item.thumb ? String(item.thumb) : undefined,
        type: Number(item.type) || (isDir ? 1 : 2),
        path: itemPath,
      };
    });
  }

  async fetchText(rawOrFilePath: string, maxBytes = 2 * 1024 * 1024): Promise<string> {
    const targetUrl = /^https?:\/\//i.test(rawOrFilePath)
      ? rawOrFilePath
      : await this.getStreamUrl(rawOrFilePath);
    const res = await this.client.get<ArrayBuffer>(targetUrl, {
      responseType: 'arraybuffer',
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
    });
    return Buffer.from(res.data).toString('utf8');
  }
}
