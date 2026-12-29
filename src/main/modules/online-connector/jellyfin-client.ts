import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import http from 'node:http';
import { createHttpsAgentPair, pickHttpsAgent, resolveAxiosProxy } from '../security/net-guard';

interface RetryableRequestConfig extends AxiosRequestConfig {
  __retryCount?: number;
  __retryOnTransient?: boolean;
}

const defaultHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 32,
  maxFreeSockets: 10,
  timeout: 15000,
});

const httpsAgents = createHttpsAgentPair({
  keepAlive: true,
  keepAliveMsecs: 5000,
  maxSockets: 32,
  maxFreeSockets: 10,
  timeout: 15000,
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
  SeriesId?: string;
  SeasonId?: string;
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
    Name?: string;
    Size?: number;
    Bitrate?: number;
    Container?: string;
    Protocol?: string;
    Path?: string;
    Type?: string;
    /**
     * QYP3-037 / QYP4-001：音视频流规格字段（分辨率/编码/HDR/声道）。
     */
    MediaStreams?: Array<{
      Type?: string;
      Codec?: string;
      Width?: number;
      Height?: number;
      Channels?: number;
      BitRate?: number;
      VideoRange?: string;
      VideoRangeType?: string;
      ExtendedVideoType?: string;
      ColorTransfer?: string | null;
      ColorPrimaries?: string | null;
      AudioSpatialFormat?: string;
      DisplayTitle?: string;
      Language?: string;
      Index?: number;
      IsDefault?: boolean;
    }>;
  }>;
  RunTimeTicks?: number;
  Chapters?: Array<{ StartPositionTicks?: number; Name?: string }>;
  Trickplay?: Record<
    string,
    Record<
      string,
      {
        Width?: number;
        Height?: number;
        TileWidth?: number;
        TileHeight?: number;
        ThumbnailCount?: number;
        Interval?: number;
      }
    >
  >;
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
  protected readonly apiPrefix: string = '';
  protected client: AxiosInstance;
  protected baseUrl: string;
  protected accessToken?: string;
  protected userId?: string;

  constructor(baseUrl: string, accessToken?: string, userId?: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.accessToken = accessToken;
    this.userId = userId;

    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: 15000,
      httpAgent: defaultHttpAgent,
      httpsAgent: pickHttpsAgent(this.baseUrl, httpsAgents),
      // 局域网私有地址与非 HTTP(S) 系统代理（如 socks5）直接直连，避免 follow-redirects 报 protocol mismatch
      proxy: resolveAxiosProxy(this.baseUrl),
      headers: this.getHeaders(),
    });

    // 瞬时断开/TLS 握手竞争自动重试拦截器（最多 2 次指数退避重试）
    this.client.interceptors?.response?.use(
      (response) => response,
      async (error) => {
        const config = error.config as RetryableRequestConfig | undefined;
        if (!config) return Promise.reject(error);

        config.__retryCount = config.__retryCount || 0;
        const maxRetries = 2;

        const messageLower = String(error.message ?? '').toLowerCase();
        const isTransientNetworkError =
          !error.response &&
          (error.code === 'ECONNRESET' ||
            error.code === 'ETIMEDOUT' ||
            error.code === 'ECONNABORTED' ||
            error.code === 'EAI_AGAIN' ||
            error.code === 'EPIPE' ||
            messageLower.includes('aborted') ||
            messageLower.includes('socket disconnected') ||
            messageLower.includes('socket hang up') ||
            messageLower.includes('tls'));

        const method = String((config as { method?: unknown }).method ?? 'get').toUpperCase();
        const isIdempotent = method === 'GET' || method === 'HEAD';
        const canRetry = isIdempotent || config.__retryOnTransient === true;

        const retryCount = config.__retryCount ?? 0;
        if (canRetry && isTransientNetworkError && retryCount < maxRetries) {
          const nextRetry = retryCount + 1;
          config.__retryCount = nextRetry;
          await new Promise((resolve) => setTimeout(resolve, 250 * nextRetry));
          return this.client(config);
        }

        return Promise.reject(error);
      }
    );
  }

  protected getHeaders(): Record<string, string> {
    const mediaBrowserBase =
      'MediaBrowser Client="QY-Player", Device="QY-Player", DeviceId="qy-player-desktop", Version="1.0.0"';
    const authorization = this.accessToken
      ? `${mediaBrowserBase}, Token="${this.accessToken}"`
      : mediaBrowserBase;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      // Jellyfin 12.x / YiJie standard Authorization header, plus legacy X-Emby-* compatibility
      'Authorization': authorization,
      'X-Emby-Authorization': mediaBrowserBase,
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
    const response = await this.client.get(`${this.apiPrefix}/system/info/public`);
    return response.data;
  }

  async authenticate(username: string, password: string): Promise<{ accessToken: string; userId: string }> {
    const reqConfig: RetryableRequestConfig = { __retryOnTransient: true };
    const response = await this.client.post(
      `${this.apiPrefix}/Users/AuthenticateByName`,
      {
        Username: username,
        Pw: password,
      },
      reqConfig
    );
    this.accessToken = response.data.AccessToken;
    this.userId = response.data.User.Id;
    this.updateClientHeaders();
    return { accessToken: this.accessToken!, userId: this.userId! };
  }

  async getViews(): Promise<JellyfinLibrary[]> {
    const response = await this.client.get(`${this.apiPrefix}/Users/${this.userId}/Views`);
    return response.data.Items || [];
  }

  private static extractItems(data: unknown): JellyfinItem[] {
    if (Array.isArray(data)) return data as JellyfinItem[];
    const items = (data as { Items?: unknown } | null | undefined)?.Items;
    return Array.isArray(items) ? (items as JellyfinItem[]) : [];
  }

  private static isAuthError(err: unknown): boolean {
    const status = (err as { response?: { status?: number } })?.response?.status;
    return status === 401 || status === 403;
  }

  async getSeasons(seriesId: string): Promise<JellyfinItem[]> {
    const response = await this.client.get(
      `${this.apiPrefix}/Shows/${encodeURIComponent(seriesId)}/Seasons`,
      {
        params: {
          UserId: this.userId,
          Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Overview,DateCreated',
          ImageTypeLimit: 1,
          EnableImageTypes: 'Primary,Backdrop,Thumb',
        },
      }
    );
    return JellyfinClient.extractItems(response.data);
  }

  async getEpisodes(
    seriesId: string,
    options?: { seasonId?: string; limit?: number; startIndex?: number }
  ): Promise<JellyfinItem[]> {
    const params: Record<string, unknown> = {
      UserId: this.userId,
      Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,DateCreated,Overview',
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ...(options?.seasonId ? { SeasonId: options.seasonId } : {}),
      ...(options?.limit !== undefined ? { Limit: options.limit } : {}),
      ...(options?.startIndex !== undefined ? { StartIndex: options.startIndex } : {}),
    };
    const response = await this.client.get(
      `${this.apiPrefix}/Shows/${encodeURIComponent(seriesId)}/Episodes`,
      { params }
    );
    return JellyfinClient.extractItems(response.data);
  }

  private async queryUsersItems(
    parentId?: string,
    options?: {
      includeItemTypes?: string;
      recursive?: boolean;
      sortBy?: string;
      sortOrder?: string;
      limit?: number;
      startIndex?: number;
      searchTerm?: string;
      genres?: string;
      filters?: string;
      minPremiereDate?: string;
      maxPremiereDate?: string;
      minCommunityRating?: number;
      personIds?: string;
    }
  ): Promise<JellyfinItem[]> {
    const {
      includeItemTypes,
      recursive,
      sortBy,
      sortOrder,
      limit,
      startIndex,
      searchTerm,
      genres,
      filters,
      minPremiereDate,
      maxPremiereDate,
      minCommunityRating,
      personIds,
    } = options ?? {};
    const params: Record<string, unknown> = {
      UserId: this.userId,
      // Fields is a whitelist - poster year/rating and the home page's
      // "recently added" (DateCreated sort) all depend on these being present
      Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,DateCreated,ProductionYear,CommunityRating,Overview,Genres',
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ...(includeItemTypes ? { IncludeItemTypes: includeItemTypes } : {}),
      ...(recursive !== undefined ? { Recursive: recursive } : {}),
      ...(sortBy ? { SortBy: sortBy } : {}),
      ...(sortOrder ? { SortOrder: sortOrder } : {}),
      ...(limit !== undefined ? { Limit: limit } : {}),
      ...(startIndex !== undefined ? { StartIndex: startIndex } : {}),
      ...(searchTerm ? { SearchTerm: searchTerm } : {}),
      ...(genres ? { Genres: genres } : {}),
      ...(filters ? { Filters: filters } : {}),
      ...(minPremiereDate ? { MinPremiereDate: minPremiereDate } : {}),
      ...(maxPremiereDate ? { MaxPremiereDate: maxPremiereDate } : {}),
      ...(minCommunityRating !== undefined ? { MinCommunityRating: minCommunityRating } : {}),
      ...(personIds ? { PersonIds: personIds } : {}),
    };
    if (parentId) {
      params.ParentId = parentId;
    }
    const response = await this.client.get(`${this.apiPrefix}/Users/${this.userId}/Items`, { params });
    return JellyfinClient.extractItems(response.data);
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
      genres?: string;
      filters?: string;
      minPremiereDate?: string;
      maxPremiereDate?: string;
      minCommunityRating?: number;
      personIds?: string;
      seriesId?: string;
      seasonId?: string;
      seasonNumber?: number;
    }
  ): Promise<JellyfinItem[]> {
    const includeItemTypes = options?.includeItemTypes;

    if (includeItemTypes === 'Season' && parentId) {
      try {
        const seasons = await this.getSeasons(parentId);
        if (seasons.length > 0) return seasons;
      } catch (err) {
        if (JellyfinClient.isAuthError(err)) throw err;
      }
      return this.queryUsersItems(parentId, options);
    }

    if (includeItemTypes === 'Episode' && options?.seriesId) {
      const { seriesId, seasonId, seasonNumber, limit, startIndex } = options;
      try {
        const episodes = await this.getEpisodes(seriesId, { seasonId, limit, startIndex });
        if (episodes.length > 0) return episodes;
      } catch (err) {
        if (JellyfinClient.isAuthError(err)) throw err;
      }

      if (seasonId) {
        if (parentId) {
          try {
            const byParent = await this.queryUsersItems(parentId, {
              ...options,
              recursive: options.recursive ?? true,
              sortBy: options.sortBy ?? 'ParentIndexNumber,IndexNumber,SortName',
              sortOrder: options.sortOrder ?? 'Ascending',
            });
            if (byParent.length > 0) return byParent;
          } catch (err) {
            if (JellyfinClient.isAuthError(err)) throw err;
          }
        }
        try {
          const allEpisodes = await this.getEpisodes(seriesId);
          return allEpisodes.filter(
            (ep) =>
              ep.SeasonId === seasonId ||
              (seasonNumber !== undefined && ep.ParentIndexNumber === seasonNumber)
          );
        } catch (err) {
          if (JellyfinClient.isAuthError(err)) throw err;
          return [];
        }
      }

      return this.queryUsersItems(parentId || seriesId, {
        ...options,
        recursive: options.recursive ?? true,
      });
    }

    if (includeItemTypes === 'Episode' && parentId) {
      let primaryErr: unknown = null;
      try {
        const items = await this.queryUsersItems(parentId, options);
        if (items.length > 0) return items;
      } catch (err) {
        if (JellyfinClient.isAuthError(err)) throw err;
        primaryErr = err;
      }
      try {
        const fallback = await this.getEpisodes(parentId, {
          limit: options?.limit,
          startIndex: options?.startIndex,
        });
        if (fallback.length > 0) return fallback;
      } catch (err) {
        if (JellyfinClient.isAuthError(err)) throw err;
        if (primaryErr) throw primaryErr;
      }
      if (primaryErr) throw primaryErr;
      return [];
    }

    return this.queryUsersItems(parentId, options);
  }

  private static extractGenreNames(rawGenres: unknown): string[] {
    if (!Array.isArray(rawGenres)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of rawGenres) {
      const name =
        typeof entry === 'string'
          ? entry.trim()
          : entry && typeof entry === 'object' && typeof (entry as { Name?: unknown }).Name === 'string'
            ? (entry as { Name: string }).Name.trim()
            : '';
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  private static isNotFoundError(err: unknown): boolean {
    const status = (err as { response?: { status?: number } })?.response?.status;
    return status === 404;
  }

  async getGenres(parentId?: string): Promise<string[]> {
    const params: Record<string, unknown> = {
      UserId: this.userId,
      ...(parentId ? { ParentId: parentId } : {}),
    };
    try {
      const response = await this.client.get(`${this.apiPrefix}/Genres`, { params });
      return JellyfinClient.extractGenreNames(response.data?.Items);
    } catch (err) {
      if (!JellyfinClient.isNotFoundError(err)) {
        throw err;
      }
    }
    try {
      const fallback = await this.client.get(`${this.apiPrefix}/Items/Filters`, { params });
      return JellyfinClient.extractGenreNames(fallback.data?.Genres);
    } catch (fallbackErr) {
      if (JellyfinClient.isNotFoundError(fallbackErr)) {
        return [];
      }
      throw fallbackErr;
    }
  }

  protected detailsCache = new Map<string, { time: number; data: JellyfinItem }>();

  private static isValidItem(value: unknown): value is JellyfinItem {
    return Boolean(
      value &&
      typeof value === 'object' &&
      typeof (value as JellyfinItem).Id === 'string' &&
      typeof (value as JellyfinItem).Type === 'string'
    );
  }

  async getItemDetails(itemId: string): Promise<JellyfinItem> {
    const cached = this.detailsCache.get(itemId);
    const now = Date.now();
    if (cached && now - cached.time < 15000 && JellyfinClient.isValidItem(cached.data)) {
      return cached.data;
    }

    const cacheAndReturn = (item: JellyfinItem): JellyfinItem => {
      this.detailsCache.set(itemId, { time: Date.now(), data: item });
      if (this.detailsCache.size > 100) {
        const oldest = this.detailsCache.keys().next().value;
        if (oldest) this.detailsCache.delete(oldest);
      }
      return item;
    };

    let primaryErr: unknown = null;
    try {
      const response = await this.client.get(
        `${this.apiPrefix}/Users/${this.userId}/Items/${encodeURIComponent(itemId)}`,
        {
          params: {
            // MediaStreams：音频条目要靠 Codec 判定能否走内置引擎（QYP3-037）
            Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,MediaStreams,Chapters,Trickplay,DateCreated,ProductionYear,CommunityRating,Overview,Genres,People',
          },
        }
      );
      if (JellyfinClient.isValidItem(response.data)) {
        return cacheAndReturn(response.data);
      }
      primaryErr = new Error('服务器返回了无效的媒体详情');
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401 || status === 403) {
        throw err;
      }
      primaryErr = err;
    }

    // 兼容部分 Emby 反代或旧版端点的回退查询（去除 Jellyfin 10.9 专属 Trickplay 字段）
    try {
      const fallback = await this.client.get(`${this.apiPrefix}/Users/${this.userId}/Items`, {
        params: {
          Ids: itemId,
          Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,MediaStreams,Chapters,DateCreated,ProductionYear,CommunityRating,Overview,Genres,People',
        },
      });
      const fallbackItem = Array.isArray(fallback.data?.Items) ? fallback.data.Items[0] : undefined;
      if (JellyfinClient.isValidItem(fallbackItem)) {
        return cacheAndReturn(fallbackItem);
      }
    } catch (fallbackErr) {
      if (!primaryErr) primaryErr = fallbackErr;
    }

    throw primaryErr instanceof Error ? primaryErr : new Error('无法获取有效的媒体详情');
  }

  /**
   * 歌单条目（P2 只读浏览）：Jellyfin/Emby 的规范端点是
   * `/Playlists/{id}/Items`（父级 Items 查询对歌单容器不保证返回条目）。
   * 顺序即歌单顺序，因此不排序。
   */
  async getPlaylistItems(playlistId: string): Promise<JellyfinItem[]> {
    const response = await this.client.get(
      `${this.apiPrefix}/Playlists/${encodeURIComponent(playlistId)}/Items`,
      {
        params: { UserId: this.userId },
      }
    );
    return response.data.Items || [];
  }

  async getSimilarItems(itemId: string, limit = 12): Promise<JellyfinItem[]> {
    const response = await this.client.get(
      `${this.apiPrefix}/Items/${encodeURIComponent(itemId)}/Similar`,
      {
        params: {
          UserId: this.userId,
          Limit: limit,
          Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,DateCreated,ProductionYear,CommunityRating',
          ImageTypeLimit: 1,
          EnableImageTypes: 'Primary,Backdrop,Thumb',
        },
      }
    );
    return response.data.Items || [];
  }

  async searchRemoteSubtitles(
    itemId: string,
    language = 'zho'
  ): Promise<Array<{
    Id: string;
    Name?: string;
    Format?: string;
    Language?: string;
    ProviderName?: string;
    DownloadCount?: number;
    IsHashMatch?: boolean;
  }>> {
    const lang = encodeURIComponent(language.trim() || 'zho');
    const response = await this.client.get(
      `${this.apiPrefix}/Items/${encodeURIComponent(itemId)}/RemoteSearch/Subtitles/${lang}`
    );
    return Array.isArray(response.data) ? response.data : [];
  }

  async downloadRemoteSubtitle(itemId: string, subtitleId: string): Promise<void> {
    await this.client.post(
      `${this.apiPrefix}/Items/${encodeURIComponent(itemId)}/RemoteSearch/Subtitles/${encodeURIComponent(subtitleId)}`
    );
  }

  async getContinueWatching(): Promise<JellyfinItem[]> {
    const response = await this.client.get(`${this.apiPrefix}/Users/${this.userId}/Items/Resume`, {
      params: {
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,DateCreated',
        ImageTypeLimit: 1,
        EnableImageTypes: 'Primary,Backdrop,Thumb',
        MediaTypes: 'Video',
      },
    });
    return response.data.Items || [];
  }

  async getNextUp(limit = 20): Promise<JellyfinItem[]> {
    const response = await this.client.get(`${this.apiPrefix}/Shows/NextUp`, {
      params: {
        UserId: this.userId,
        Limit: limit,
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,DateCreated,ProductionYear,CommunityRating',
        ImageTypeLimit: 1,
        EnableImageTypes: 'Primary,Backdrop,Thumb',
      },
    });
    return response.data.Items || [];
  }

  async getBoxSets(limit = 20): Promise<JellyfinItem[]> {
    const response = await this.client.get(`${this.apiPrefix}/Users/${this.userId}/Items`, {
      params: {
        UserId: this.userId,
        IncludeItemTypes: 'BoxSet',
        Recursive: true,
        SortBy: 'DateCreated',
        SortOrder: 'Descending',
        Limit: limit,
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,DateCreated,ProductionYear,CommunityRating',
        ImageTypeLimit: 1,
        EnableImageTypes: 'Primary,Backdrop,Thumb',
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
    const response = await this.client.get(`/MediaSegments/${encodeURIComponent(itemId)}`, {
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
      const response = await this.client.get(`/Audio/${encodeURIComponent(itemId)}/Lyrics`);
      const lines = response.data?.Lyrics;
      if (!Array.isArray(lines) || lines.length === 0) return null;
      return response.data as JellyfinLyrics;
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 404) return null;
      console.error('[LYRICS] 服务器歌词获取失败:', e instanceof Error ? e.message : e);
      return null;
    }
  }

  getStreamingUrl(
    itemId: string,
    mediaSourceId: string,
    mode: 'direct' | 'transcode' = 'direct',
    playSessionId?: string,
    maxBitrate?: number,
    maxWidth?: number,
    maxHeight?: number
  ): string {
    const encodedItemId = encodeURIComponent(itemId);
    if (mode === 'transcode') {
      // Server-side transcode to HLS (see emby-client for the auth note)
      const params = new URLSearchParams({
        MediaSourceId: mediaSourceId,
        api_key: this.accessToken || '',
        PlaySessionId: playSessionId || '',
        MaxStreamingBitrate: String(maxBitrate && maxBitrate > 0 ? Math.floor(maxBitrate) : 8000000),
        SegmentContainer: 'ts',
        VideoCodec: 'h264',
        AudioCodec: 'aac',
        ...(maxWidth && maxWidth > 0 ? { MaxWidth: String(Math.floor(maxWidth)) } : {}),
        ...(maxHeight && maxHeight > 0 ? { MaxHeight: String(Math.floor(maxHeight)) } : {}),
        ...(this.apiPrefix === '/emby' ? { TranscodingMaxAudioChannels: '2' } : {}),
      });
      return `${this.baseUrl}${this.apiPrefix}/Videos/${encodedItemId}/master.m3u8?${params.toString()}`;
    }
    // Direct play of the original file (Static=true) - client-side decode
    const params = new URLSearchParams({
      MediaSourceId: mediaSourceId,
      api_key: this.accessToken || '',
      Static: 'true',
    });
    return `${this.baseUrl}${this.apiPrefix}/Videos/${encodedItemId}/stream?${params.toString()}`;
  }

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
    await this.client.post(`${this.apiPrefix}/Sessions/Playing`, {
      ItemId: itemId,
      MediaSourceId: mediaSourceId,
      PlaySessionId: playSessionId,
      CanSeek: true,
      PlayMethod: playMethod,
    });
  }

  async markPlayed(itemId: string): Promise<void> {
    await this.client.post(`${this.apiPrefix}/Users/${this.userId}/PlayedItems/${encodeURIComponent(itemId)}`);
  }

  async markUnplayed(itemId: string): Promise<void> {
    await this.client.delete(`${this.apiPrefix}/Users/${this.userId}/PlayedItems/${encodeURIComponent(itemId)}`);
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
    const endpoint = isFinished
      ? `${this.apiPrefix}/Sessions/Playing/Stopped`
      : `${this.apiPrefix}/Sessions/Playing/Progress`;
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
