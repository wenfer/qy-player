import {
  JellyfinClient,
  JellyfinServerInfo,
  JellyfinLibrary,
  JellyfinItem,
  JellyfinLyrics,
} from './jellyfin-client';

export class EmbyClient extends JellyfinClient {
  async discover(): Promise<JellyfinServerInfo> {
    const response = await this.client.get('/emby/system/info/public');
    return response.data;
  }

  async authenticate(username: string, password: string): Promise<{ accessToken: string; userId: string }> {
    const response = await this.client.post('/emby/Users/AuthenticateByName', {
      Username: username,
      Pw: password,
    });
    this.accessToken = response.data.AccessToken;
    this.userId = response.data.User.Id;
    this.updateClientHeaders();
    return { accessToken: this.accessToken!, userId: this.userId! };
  }

  async getViews(): Promise<JellyfinLibrary[]> {
    const response = await this.client.get(`/emby/Users/${this.userId}/Views`);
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
      Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,DateCreated,ProductionYear,CommunityRating,Overview',
      ImageTypeLimit: 1,
      EnableImageTypes: 'Primary,Backdrop,Thumb',
      ...options,
    };
    if (parentId) {
      params.ParentId = parentId;
    }
    const response = await this.client.get(`/emby/Users/${this.userId}/Items`, { params });
    return response.data.Items || [];
  }

  async getItemDetails(itemId: string): Promise<JellyfinItem> {
    const cached = this.detailsCache.get(itemId);
    const now = Date.now();
    if (cached && now - cached.time < 15000) {
      return cached.data;
    }
    const response = await this.client.get(`/emby/Users/${this.userId}/Items/${itemId}`, {
      params: {
        // MediaStreams：音频条目要靠 Codec 判定能否走内置引擎（QYP3-037）
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,MediaSources,MediaStreams,DateCreated,ProductionYear,CommunityRating,Overview,Genres,People',
      },
    });
    this.detailsCache.set(itemId, { time: now, data: response.data });
    if (this.detailsCache.size > 100) {
      const oldest = this.detailsCache.keys().next().value;
      if (oldest) this.detailsCache.delete(oldest);
    }
    return response.data;
  }

  /** Emby 同端点，路径多一层 `/emby` 前缀（P2 服务器歌单）。 */
  async getPlaylistItems(playlistId: string): Promise<JellyfinItem[]> {
    const response = await this.client.get(`/emby/Playlists/${playlistId}/Items`, {
      params: { UserId: this.userId },
    });
    return response.data.Items || [];
  }

  async getContinueWatching(): Promise<JellyfinItem[]> {
    const response = await this.client.get(`/emby/Users/${this.userId}/Items/Resume`, {
      params: {
        Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,DateCreated',
        ImageTypeLimit: 1,
        EnableImageTypes: 'Primary,Backdrop,Thumb',
        MediaTypes: 'Video',
      },
    });
    return response.data.Items || [];
  }

  getImageUrl(itemId: string, imageType = 'Primary', maxHeight = 500): string {
    return `${this.baseUrl}/emby/Items/${itemId}/Images/${imageType}?maxHeight=${maxHeight}&quality=90`;
  }

  getBackdropUrl(itemId: string, index = 0): string {
    return `${this.baseUrl}/emby/Items/${itemId}/Images/Backdrop/${index}?maxHeight=1080&quality=90`;
  }

  getStreamingUrl(
    itemId: string,
    mediaSourceId: string,
    mode: 'direct' | 'transcode' = 'direct',
    playSessionId?: string
  ): string {
    if (mode === 'transcode') {
      // Server-side transcode to HLS. The client decodes the transcoded
      // stream (h264/aac, low CPU); the server does the heavy decoding.
      // NOTE: segment requests carry no api_key - pass the token via
      // stream-lavf-o headers (see PlayerCore.loadFile).
      const params = new URLSearchParams({
        MediaSourceId: mediaSourceId,
        api_key: this.accessToken || '',
        PlaySessionId: playSessionId || '',
        MaxStreamingBitrate: '8000000',
        SegmentContainer: 'ts',
        VideoCodec: 'h264',
        AudioCodec: 'aac',
        TranscodingMaxAudioChannels: '2',
      });
      return `${this.baseUrl}/emby/Videos/${itemId}/master.m3u8?${params.toString()}`;
    }
    // Direct play of the original file (Static=true): client-side decode,
    // lossless quality, best when the client can decode the codec.
    const params = new URLSearchParams({
      MediaSourceId: mediaSourceId,
      api_key: this.accessToken || '',
      Static: 'true',
    });
    return `${this.baseUrl}/emby/Videos/${itemId}/stream?${params.toString()}`;
  }

  /**
   * 歌词（QYP3-020）：Emby 无 /Audio/{id}/Lyrics 端点（服务端也不存歌词），
   * 静默降级为无词——不发请求，调用方按无词处理。
   */
  async getLyrics(_itemId?: string): Promise<JellyfinLyrics | null> {
    return null;
  }

  async reportPlayingStart(
    itemId: string,
    mediaSourceId: string,
    playSessionId: string,
    playMethod: 'DirectPlay' | 'Transcode' | 'DirectStream' = 'DirectPlay'
  ): Promise<void> {
    await this.client.post('/emby/Sessions/Playing', {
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
    const endpoint = isFinished ? '/emby/Sessions/Playing/Stopped' : '/emby/Sessions/Playing/Progress';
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
