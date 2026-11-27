import https from 'node:https';
import type { SecretStore } from '../security/secret-store';
import type { Storage } from '../storage/db';
import { decodeConfigValue, encodeConfigValue } from '../storage/config-value';

export const TRAKT_SECRET_NAMESPACE = 'trakt';
const TRAKT_SECRET_KEY = 'credentials';
const TRAKT_TIMEOUT_MS = 5000;

export interface TraktCredentials {
  clientId: string;
  clientSecret?: string;
  accessToken: string;
  refreshToken?: string;
}

export interface TraktProviderIds {
  imdb?: string;
  tmdb?: number;
  tvdb?: number;
}

export interface TraktScrobbleItem {
  mediaType: string;
  mediaId: string;
  title: string;
  year?: number;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  providerIds?: Record<string, string | undefined>;
  seriesProviderIds?: Record<string, string | undefined>;
  episodeProviderIds?: Record<string, string | undefined>;
}

export interface TraktStatus {
  enabled: boolean;
  connected: boolean;
  hasClientId: boolean;
  username?: string;
}

export interface TraktDeviceCodeResult {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export interface TraktHttpDeps {
  requestJson?: (opts: {
    method: 'GET' | 'POST';
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  }) => Promise<{ status: number; data: unknown }>;
}

/** 从 Jellyfin/Emby ProviderIds 或本地元数据提取 Imdb / Tmdb / Tvdb 标识符。 */
export function extractTraktProviderIds(
  raw?: Record<string, string | undefined> | null
): TraktProviderIds {
  if (!raw) return {};
  const imdbRaw = raw.Imdb ?? raw.imdb;
  const tmdbRaw = raw.Tmdb ?? raw.tmdb;
  const tvdbRaw = raw.Tvdb ?? raw.tvdb;

  const out: TraktProviderIds = {};
  if (typeof imdbRaw === 'string' && imdbRaw.trim()) {
    out.imdb = imdbRaw.trim();
  }
  if (tmdbRaw) {
    const num = Number.parseInt(String(tmdbRaw), 10);
    if (Number.isInteger(num) && num > 0) out.tmdb = num;
  }
  if (tvdbRaw) {
    const num = Number.parseInt(String(tvdbRaw), 10);
    if (Number.isInteger(num) && num > 0) out.tvdb = num;
  }
  return out;
}

/** 构造 Trakt `/scrobble/{action}` 请求体。 */
export function buildTraktScrobblePayload(
  item: TraktScrobbleItem,
  progressPercent: number
): Record<string, unknown> {
  const progress = Math.min(100, Math.max(0, Math.round(progressPercent)));
  const ids = extractTraktProviderIds(item.providerIds);
  const isEpisode = Boolean(
    item.seriesName ||
      (item.seasonNumber !== undefined && item.episodeNumber !== undefined)
  );

  if (isEpisode) {
    const showIds = extractTraktProviderIds(
      item.seriesProviderIds ?? (item.episodeProviderIds ? undefined : item.providerIds)
    );
    const epIds = extractTraktProviderIds(item.episodeProviderIds);
    return {
      show: {
        title: item.seriesName || item.title,
        ...(Object.keys(showIds).length > 0 ? { ids: showIds } : {}),
      },
      episode: {
        season: item.seasonNumber ?? 1,
        number: item.episodeNumber ?? 1,
        ...(Object.keys(epIds).length > 0 ? { ids: epIds } : {}),
      },
      progress,
    };
  }

  return {
    movie: {
      title: item.title,
      ...(item.year ? { year: item.year } : {}),
      ...(Object.keys(ids).length > 0 ? { ids } : {}),
    },
    progress,
  };
}

async function defaultTraktRequestJson(opts: {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}): Promise<{ status: number; data: unknown }> {
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const timeoutMs = opts.timeoutMs ?? TRAKT_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.trakt.tv',
        port: 443,
        path: opts.path,
        method: opts.method,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'trakt-api-version': '2',
          'User-Agent': 'QY-Player/1.5',
          ...(payload ? { 'Content-Length': String(Buffer.byteLength(payload, 'utf8')) } : {}),
          ...(opts.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode ?? 0, data: parsed });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Trakt 请求超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Trakt 观影实时同步服务（QYP4-024）：
 * Client ID + OAuth Token 严格存入 SecretStore；全部 scrobble 上报强制 5s 超时并静默容错。
 */
export class TraktSyncService {
  private readonly storage: Storage;
  private readonly secrets: SecretStore;
  private readonly requestJson: NonNullable<TraktHttpDeps['requestJson']>;

  constructor(storage: Storage, secrets: SecretStore, deps?: TraktHttpDeps) {
    this.storage = storage;
    this.secrets = secrets;
    this.requestJson = deps?.requestJson ?? defaultTraktRequestJson;
  }

  getCredentials(): TraktCredentials | null {
    const raw = this.secrets.getSecret(TRAKT_SECRET_NAMESPACE, TRAKT_SECRET_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as TraktCredentials;
      if (!parsed.clientId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  getStatus(): TraktStatus {
    const creds = this.getCredentials();
    const enabled = decodeConfigValue(this.storage.getConfig('trakt.enabled')) === true;
    const usernameRaw = decodeConfigValue(this.storage.getConfig('trakt.username'));
    return {
      enabled,
      connected: Boolean(creds?.clientId && creds?.accessToken),
      hasClientId: Boolean(creds?.clientId),
      username: typeof usernameRaw === 'string' && usernameRaw ? usernameRaw : undefined,
    };
  }

  setEnabled(enabled: boolean): TraktStatus {
    this.storage.setConfig('trakt.enabled', encodeConfigValue(enabled));
    return this.getStatus();
  }

  disconnect(): TraktStatus {
    this.secrets.deleteSecret(TRAKT_SECRET_NAMESPACE, TRAKT_SECRET_KEY);
    this.storage.setConfig('trakt.enabled', encodeConfigValue(false));
    this.storage.setConfig('trakt.username', encodeConfigValue(''));
    return this.getStatus();
  }

  async verifyAndSaveToken(input: {
    clientId: string;
    accessToken: string;
    clientSecret?: string;
    refreshToken?: string;
  }): Promise<{ ok: true; username: string } | { ok: false; message: string }> {
    const clientId = input.clientId.trim();
    const accessToken = input.accessToken.trim();
    if (!clientId || !accessToken) {
      return { ok: false, message: 'Client ID 与 Access Token 均不能为空' };
    }
    try {
      const res = await this.requestJson({
        method: 'GET',
        path: '/users/settings',
        timeoutMs: TRAKT_TIMEOUT_MS,
        headers: {
          'trakt-api-key': clientId,
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, message: `Trakt 授权校验失败 (HTTP ${res.status})` };
      }
      const user = (res.data as { user?: { username?: string; name?: string } })?.user;
      if (!user?.username) {
        return { ok: false, message: 'Trakt 未返回有效用户信息' };
      }
      this.secrets.setSecret(
        TRAKT_SECRET_NAMESPACE,
        TRAKT_SECRET_KEY,
        JSON.stringify({
          clientId,
          ...(input.clientSecret?.trim() ? { clientSecret: input.clientSecret.trim() } : {}),
          accessToken,
          ...(input.refreshToken?.trim() ? { refreshToken: input.refreshToken.trim() } : {}),
        } satisfies TraktCredentials)
      );
      this.storage.setConfig('trakt.enabled', encodeConfigValue(true));
      this.storage.setConfig('trakt.username', encodeConfigValue(user.username));
      return { ok: true, username: user.username };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '连接 Trakt 失败' };
    }
  }

  async startDeviceAuth(clientId: string): Promise<TraktDeviceCodeResult> {
    const cleanId = clientId.trim();
    if (!cleanId) throw new Error('请先输入 Trakt Client ID');
    const res = await this.requestJson({
      method: 'POST',
      path: '/oauth/device/code',
      body: { client_id: cleanId },
      timeoutMs: TRAKT_TIMEOUT_MS,
    });
    const data = res.data as {
      device_code?: string;
      user_code?: string;
      verification_url?: string;
      expires_in?: number;
      interval?: number;
    };
    if (res.status < 200 || res.status >= 300 || !data?.device_code || !data?.user_code) {
      throw new Error(`Trakt 获取设备授权码失败 (HTTP ${res.status})`);
    }
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUrl: data.verification_url || 'https://trakt.tv/activate',
      expiresIn: data.expires_in ?? 600,
      interval: data.interval ?? 5,
    };
  }

  async pollDeviceToken(input: {
    clientId: string;
    clientSecret: string;
    deviceCode: string;
  }): Promise<{ status: 'pending' | 'authorized' | 'expired'; username?: string }> {
    const res = await this.requestJson({
      method: 'POST',
      path: '/oauth/device/token',
      body: {
        code: input.deviceCode,
        client_id: input.clientId.trim(),
        client_secret: input.clientSecret.trim(),
      },
      timeoutMs: TRAKT_TIMEOUT_MS,
    });
    if (res.status === 400) return { status: 'pending' };
    if (res.status === 404 || res.status === 410 || res.status === 418) return { status: 'expired' };
    const body = res.data as { access_token?: string; refresh_token?: string };
    if (res.status >= 200 && res.status < 300 && body?.access_token) {
      const verified = await this.verifyAndSaveToken({
        clientId: input.clientId,
        clientSecret: input.clientSecret,
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
      });
      if (verified.ok) {
        return { status: 'authorized', username: verified.username };
      }
    }
    return { status: 'pending' };
  }

  /** 非阻塞旁路 Scrobble：5s 超时，断网或 API 异常静默返回 false。 */
  async scrobble(
    action: 'start' | 'pause' | 'stop',
    item: TraktScrobbleItem,
    progressPercent: number
  ): Promise<boolean> {
    const status = this.getStatus();
    if (!status.enabled || !status.connected) return false;
    const creds = this.getCredentials();
    if (!creds?.clientId || !creds?.accessToken) return false;

    try {
      const payload = buildTraktScrobblePayload(item, progressPercent);
      const res = await this.requestJson({
        method: 'POST',
        path: `/scrobble/${action}`,
        body: payload,
        timeoutMs: TRAKT_TIMEOUT_MS,
        headers: {
          'trakt-api-key': creds.clientId,
          Authorization: `Bearer ${creds.accessToken}`,
        },
      });
      return res.status >= 200 && res.status < 300;
    } catch {
      return false;
    }
  }
}
