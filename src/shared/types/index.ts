// 服务器配置
export interface ServerConfig {
  id?: number;
  type: 'jellyfin' | 'emby';
  name?: string;
  baseUrl: string;
  // No apiKey on the shared contract (QYP2-015): tokens never cross the
  // renderer boundary. Main-side code keeps its own narrow config type.
  username?: string;
  password?: string;
  userId?: string;
  isActive?: boolean;
}

// 播放上下文（用于历史记录存储）
export interface MediaContext {
  mediaType: string;
  mediaId: string;
  title?: string;
  seriesId?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  mediaSourceId?: string;
  qualityPreset?: string;
  /** 解析来源服务器（Sessions/Playing 系列回传按此精确路由）。 */
  serverId?: number;
}

// ---- Phase 2 unified catalog & action contracts ----
export * from './catalog';
export * from './media-info';
export * from './subtitles';
export * from './metadata-editor';
export * from './safe-delete';
export * from './actions';

export * from './playback';
export * from './diagnostics';
export * from './favorites';
export * from './video-playlist';
export * from './discovery';
export * from '../license';
