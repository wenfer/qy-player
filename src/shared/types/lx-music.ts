/**
 * 洛雪音乐源与在线音乐类型定义。
 */

export type LXQuality = '128k' | '320k' | 'flac' | 'flac24bit';

export type LXMusicSourceType = 'wy' | 'tx' | 'kw' | 'kg' | 'mg';

export interface OnlineMusicItem {
  id: string;
  songmid?: string;
  strMediaMid?: string;
  hash?: string;
  source: LXMusicSourceType;
  name: string;
  singer: string;
  album: string;
  albumName?: string;
  interval?: string;
  duration: number; // 秒
  pic?: string;
}

export interface LXSourcePlatformInfo {
  name: string;
  type: string;
  actions: string[];
  qualitys: string[];
}

export interface LXSourceMetadata {
  name: string;
  description: string;
  version: string;
  author: string;
  homepage?: string;
}

export interface LXSourceStatus {
  enabled: boolean;
  inited: boolean;
  url?: string;
  metadata?: LXSourceMetadata;
  sources?: Record<string, LXSourcePlatformInfo>;
  error?: string;
}

export type DownloadStatus = 'pending' | 'downloading' | 'completed' | 'failed' | 'cancelled';

export interface DownloadTask {
  id: string;
  track: OnlineMusicItem;
  quality: LXQuality;
  status: DownloadStatus;
  progress: number; // 0 - 100
  speed: string;
  downloadedBytes: number;
  totalBytes: number;
  filePath?: string;
  error?: string;
  createdAt: number;
  completedAt?: number;
}
