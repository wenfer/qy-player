import { JellyfinClient, JellyfinLyrics } from './jellyfin-client';

/** Emby shares Jellyfin's REST API surface under an `/emby` path prefix. */
export class EmbyClient extends JellyfinClient {
  protected override readonly apiPrefix = '/emby';

  /**
   * 歌词（QYP3-020）：Emby 无 /Audio/{id}/Lyrics 端点（服务端也不存歌词），
   * 静默降级为无词——不发请求，调用方按无词处理。
   */
  override async getLyrics(_itemId?: string): Promise<JellyfinLyrics | null> {
    return null;
  }
}
