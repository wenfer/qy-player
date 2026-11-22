import axios, { AxiosInstance } from 'axios';
import http from 'node:http';
import https from 'node:https';

/** 判断目标主机是否为局域网/本地私有地址 */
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

const defaultHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 32,
  maxFreeSockets: 10,
  timeout: 15000,
});

const defaultHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 32,
  maxFreeSockets: 10,
  timeout: 15000,
  // 允许局域网与自建媒体服务器自签名 SSL 证书与内网 IP HTTPS 握手
  rejectUnauthorized: false,
});

export interface JellyfinServerInfo {
  Id: string;
  ServerName: string;
  Version: string;
}

export interface JellyfinUser {
  Id: string;
  Name: string;
}

export interface JellyfinLibrary {
  Id: string;
  Name: string;
  CollectionType: string;
  ImageTags?: { Primary?: string; Backdrop?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
}

export interface JellyfinItem {
  Id: string;
  Name: string;
  Type: string;
  SeriesName?: string;
  SeasonName?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  Overview?: string;
  ProductionYear?: number;
  OfficialRating?: string;
  CommunityRating?: number;
  PrimaryImageAspectRatio?: number;
  ImageTags?: { Primary?: string; Backdrop?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
  BackdropImageTags?: string[];
  MediaSources?: Array<{
    Id: string;
    Protocol?: string;
    Path?: string;
    Type?: string;
    /**
     * QYP3-037：音频条目的编解码信息（`Type === 'Audio'` 那一条的 `Codec`
     * 决定能否走渲染层 Web Audio 引擎）。仅 getItemDetails 请求该 Field。
     */
    MediaStreams?: Array<{ Type?: string; Codec?: string }>;
  }>;
  RunTimeTicks?: number;
  /** Server watch state (§12.1: server UserData preferred). */
  UserData?: { PlaybackPositionTicks?: number; Played?: boolean; LastPlayedDate?: string };
  DateCreated?: string;
}

export interface JellyfinLyricsLine {
  Text: string;
  /** 起始时间（ticks，1 tick = 100ns）。 */
  Start?: number;
}

export interface JellyfinLyrics {
  Lyrics: JellyfinLyricsLine[];
  Metadata?: unknown;
}

export class JellyfinClient {
  protected client: AxiosInstance;
  protected baseUrl: string;
  protected accessToken?: string;
  protected userId?: string;

  constructor(baseUrl: string, accessToken?: string, userId?: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.accessToken = accessToken;
    this.userId = userId;

    let isPrivate = false;
    try {
      const url = new URL(this.baseUrl);
      isPrivate = isPrivateHost(url.hostname);
    } catch {
      // Malformed baseUrl falls back to default proxy behavior
    }

    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: 15000,
      httpAgent: defaultHttpAgent,
      httpsAgent: defaultHttpsAgent,
      // 局域网私有地址不走系统代理；公网域名允许遵循系统网络代理路由
      proxy: isPrivate ? false : undefined,
      headers: this.getHeaders(),
    });

    // 瞬时断开/TLS 握手竞争自动重试拦截器（最多 2 次指数退避重试）
    this.client.interceptors?.response?.use(
      (response) => response,
      async (error) => {
        const config = error.config as (typeof error.config & { __retryCount?: number }) | undefined;
        if (!config) return Promise.reject(error);

        config.__retryCount = config.__retryCount || 0;
        const maxRetries = 2;

        const isTransientNetworkError =
          !error.response &&
          (error.code === 'ECONNRESET' ||
            error.code === 'ETIMEDOUT' ||
            error.code === 'ECONNABORTED' ||
            error.code === 'EAI_AGAIN' ||
            error.code === 'EPIPE' ||
            String(error.message).includes('socket disconnected') ||
            String(error.message).includes('socket hang up') ||
            String(error.message).includes('TLS'));

        if (isTransientNetworkError && config.__retryCount < maxRetries) {
          config.__retryCount += 1;
          await new Promise((resolve) => setTimeout(resolve, 250 * config.__retryCount));
          return this.client(config);
        }

        return Promise.reject(error);
      }
    );
  }

  protected getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      // Required by Jellyfin 10.9+ and Emby for AuthenticateByName
      'X-Emby-Authorization':
        'MediaBrowser Client="QY-Player", Device="QY-Player", DeviceId="qy-player-desktop", Version="1.0.0"',
    };
    if (this.accessToken) {
      headers['X-Emby-Token'] = this.accessToken;
    }
    return headers;
  }

  protected updateClientHeaders(): void {
    const headers = this.getHeaders();
    for (const [key, value] of Object.entries(headers)) {
      this.client.defaults.headers.common[key] = value;
    }
  }

  async discover(): Promise<JellyfinServerInfo> {
    const response = await this.client.get('/system/info/public');
    return response.data;
  }

  async authenticate(username: string, password: string): Promise<{ accessToken: string; userId: string }> {
    const response = await this.client.post('/Users/AuthenticateByName', {
      Username: username,
      Pw: password,
    });
    this.accessToken = response.data.AccessToken;
    this.userId = response.data.User.Id;
    this.updateClientHeaders();
    return { accessToken: this.accessToken!, userId: this.userId! };
  }

  async getViews(): Promise<JellyfinLibrary[]> {
    const response = await this.client.get(`/Users/${this.userId}/Views`);
    return response.data.Items || [];
  }

  async getItems(
    parentId?: string,
    options?: {
      includeItemTypes?: string;
      recursive?: boolean;
      sortBy?: string;
      sortOrder?: string;
      limit?: number;
      startIndex?: number;
      searchTerm?: string;
    }
  ): Promise<JellyfinItem[]> {
    const params: Record<string, unknown> = {
      UserId: this.userId,
      // Fields is a whitelist - poster year/rating and the home page's
      // "recently added" (DateCreated sort) all depend on these being present
      Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,DateCreated,ProductionYear,CommunityRating,Overview',
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ...options,
    };
    if (parentId) {
      params.ParentId = parentId;
    }
    const response = await this.client.get(`/Users/${this.userId}/Items`, { params });
    return response.data.Items || [];
  }

  protected detailsCache = new Map<string, { time: number; data: JellyfinItem }>();

  async getItemDetails(itemId: string): Promise<JellyfinItem> {
    const cached = this.detailsCache.get(itemId);
    const now = Date.now();
    if (cached && now - cached.time < 15000) {
      return cached.data;
    }
    const response = await this.client.get(`/Users/${this.userId}/Items/${itemId}`, {
      params: {
        // MediaStreams：音频条目要靠 Codec 判定能否走内置引擎（QYP3-037）
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,MediaStreams,Overview,Genres,People',
      },
    });
    this.detailsCache.set(itemId, { time: now, data: response.data });
    if (this.detailsCache.size > 100) {
      const oldest = this.detailsCache.keys().next().value;
      if (oldest) this.detailsCache.delete(oldest);
    }
    return response.data;
  }

  /**
   * 歌单条目（P2 只读浏览）：Jellyfin/Emby 的规范端点是
   * `/Playlists/{id}/Items`（父级 Items 查询对歌单容器不保证返回条目）。
   * 顺序即歌单顺序，因此不排序。
   */
  async getPlaylistItems(playlistId: string): Promise<JellyfinItem[]> {
    const response = await this.client.get(`/Playlists/${playlistId}/Items`, {
      params: { UserId: this.userId },
    });
    return response.data.Items || [];
  }

  async getContinueWatching(): Promise<JellyfinItem[]> {
    const response = await this.client.get(`/Users/${this.userId}/Items/Resume`, {
      params: {
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo',
        ImageTypeLimit: 1,
        EnableImageTypes: 'Primary,Backdrop,Thumb',
        MediaTypes: 'Video',
      },
    });
    return response.data.Items || [];
  }

  /**
   * 剧集跳过片头/片尾的分段（Jellyfin 10.9+ MediaSegments）。
   * 旧版本服务器/Emby 无此端点会 404/400 —— 调用方 catch 后视为无分段，
   * 绝不阻塞播放。Emby 暂不支持，自动跳过仅对 Jellyfin 生效。
   */
  async getMediaSegments(itemId: string): Promise<unknown> {
    const response = await this.client.get(`/MediaSegments/${itemId}`, {
      params: this.userId ? { userId: this.userId } : undefined,
    });
    return response.data;
  }

  /**
   * 歌词（QYP3-020，Jellyfin 10.9+）：GET /Audio/{itemId}/Lyrics。
   * 歌词不是播放关键路径——旧服务器 404、条目无词、网络异常一律返回
   * null（调用方按"无词"处理，桌面歌词自动隐藏），绝不阻塞播放。
   */
  async getLyrics(itemId: string): Promise<JellyfinLyrics | null> {
    try {
      const response = await this.client.get(`/Audio/${itemId}/Lyrics`);
      const lines = response.data?.Lyrics;
      if (!Array.isArray(lines) || lines.length === 0) return null;
      return response.data as JellyfinLyrics;
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 404) return null;
      console.error('[LYRICS] 服务器歌词获取失败:', e instanceof Error ? e.message : e);
      return null;
    }
  }

  async getNextUp(seriesId?: string): Promise<JellyfinItem[]> {
    const params: Record<string, unknown> = {
      UserId: this.userId,
      Fields: 'PrimaryImageAspectRatio,BasicSyncInfo',
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
    };
    if (seriesId) {
      params.SeriesId = seriesId;
    }
    const response = await this.client.get('/Shows/NextUp', { params });
    return response.data.Items || [];
  }

  getImageUrl(itemId: string, imageType = 'Primary', maxHeight = 500): string {
    return `${this.baseUrl}/Items/${itemId}/Images/${imageType}?maxHeight=${maxHeight}&quality=90`;
  }

  getBackdropUrl(itemId: string, index = 0): string {
    return `${this.baseUrl}/Items/${itemId}/Images/Backdrop/${index}?maxHeight=1080&quality=90`;
  }

  getStreamingUrl(
    itemId: string,
    mediaSourceId: string,
    mode: 'direct' | 'transcode' = 'direct',
    playSessionId?: string
  ): string {
    if (mode === 'transcode') {
      // Server-side transcode to HLS (see emby-client for the auth note)
      const params = new URLSearchParams({
        MediaSourceId: mediaSourceId,
        api_key: this.accessToken || '',
        PlaySessionId: playSessionId || '',
        MaxStreamingBitrate: '8000000',
        SegmentContainer: 'ts',
        VideoCodec: 'h264',
        AudioCodec: 'aac',
      });
      return `${this.baseUrl}/Videos/${itemId}/master.m3u8?${params.toString()}`;
    }
    // Direct play of the original file (Static=true) - client-side decode
    const params = new URLSearchParams({
      MediaSourceId: mediaSourceId,
      api_key: this.accessToken || '',
      Static: 'true',
    });
    return `${this.baseUrl}/Videos/${itemId}/stream?${params.toString()}`;
  }

  /**
   * Report playback progress to the server so that resume position
   * is synced across devices (web, mobile, other clients).
   */
  /**
   * 播放开始报告（POST /Sessions/Playing）：创建服务端播放会话。
   * Emby 要求后续 Progress/Stopped 携带同一 PlaySessionId，否则 400
   * （实测：缺失时进度上报永远被拒，UserData 永不更新）。失败静默。
   */
  async reportPlayingStart(
    itemId: string,
    mediaSourceId: string,
    playSessionId: string,
    playMethod: 'DirectPlay' | 'Transcode' | 'DirectStream' = 'DirectPlay'
  ): Promise<void> {
    await this.client.post('/Sessions/Playing', {
      ItemId: itemId,
      MediaSourceId: mediaSourceId,
      PlaySessionId: playSessionId,
      CanSeek: true,
      PlayMethod: playMethod,
    });
  }

  async reportProgress(
    itemId: string,
    mediaSourceId: string,
    positionTicks: number,
    isFinished: boolean,
    isPaused: boolean,
    playMethod: 'DirectPlay' | 'Transcode' | 'DirectStream' = 'DirectPlay',
    playSessionId?: string
  ): Promise<void> {
    const endpoint = isFinished ? '/Sessions/Playing/Stopped' : '/Sessions/Playing/Progress';
    await this.client.post(endpoint, {
      ItemId: itemId,
      MediaSourceId: mediaSourceId,
      PositionTicks: positionTicks,
      IsPaused: isPaused,
      PlayMethod: playMethod,
      ...(playSessionId ? { PlaySessionId: playSessionId } : {}),
    });
  }
}
