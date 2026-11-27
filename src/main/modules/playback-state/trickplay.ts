import type { ResourcePressure } from '../../../shared/resource-pressure';

export interface JellyfinTrickplayTrack {
  Width?: number;
  Height?: number;
  TileWidth?: number;
  TileHeight?: number;
  ThumbnailCount?: number;
  Interval?: number;
  Bandwidth?: number;
}

export interface TrickplayInfo {
  mediaSourceId: string;
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  thumbnailCount: number;
  intervalMs: number;
}

export function extractBestTrickplayInfo(
  item: {
    Id?: string;
    Trickplay?: Record<string, Record<string, JellyfinTrickplayTrack>>;
  } | null | undefined,
  preferredMediaSourceId?: string
): TrickplayInfo | null {
  if (!item?.Trickplay || typeof item.Trickplay !== 'object') return null;
  const sourceKeys = Object.keys(item.Trickplay);
  if (sourceKeys.length === 0) return null;
  const sourceKey =
    (preferredMediaSourceId && item.Trickplay[preferredMediaSourceId] ? preferredMediaSourceId : undefined) ??
    (item.Id && item.Trickplay[item.Id] ? item.Id : undefined) ??
    sourceKeys[0];
  const byRes = item.Trickplay[sourceKey];
  if (!byRes || typeof byRes !== 'object') return null;

  let best: TrickplayInfo | null = null;
  for (const [resKey, track] of Object.entries(byRes)) {
    const width = track.Width ?? Number.parseInt(resKey, 10);
    if (!Number.isFinite(width) || width <= 0) continue;
    const candidate: TrickplayInfo = {
      mediaSourceId: sourceKey,
      width,
      height: track.Height ?? Math.round((width * 9) / 16),
      tileWidth: Math.max(1, track.TileWidth ?? 10),
      tileHeight: Math.max(1, track.TileHeight ?? 10),
      thumbnailCount: Math.max(0, track.ThumbnailCount ?? 0),
      intervalMs: Math.max(100, track.Interval ?? 10_000),
    };
    if (!best || candidate.width > best.width) {
      best = candidate;
    }
  }
  return best;
}

export function buildTrickplayTileUrl(opts: {
  baseUrl: string;
  apiPrefix?: string;
  itemId: string;
  info: TrickplayInfo;
  positionSec: number;
  apiKey?: string;
}): { url: string; tileIndex: number; col: number; row: number } {
  const frameIndex = Math.max(
    0,
    Math.min(
      Math.max(0, opts.info.thumbnailCount - 1),
      Math.floor((Math.max(0, opts.positionSec) * 1000) / opts.info.intervalMs)
    )
  );
  const tilesPerSheet = opts.info.tileWidth * opts.info.tileHeight;
  const tileIndex = Math.floor(frameIndex / tilesPerSheet);
  const inTile = frameIndex % tilesPerSheet;
  const row = Math.floor(inTile / opts.info.tileWidth);
  const col = inTile % opts.info.tileWidth;
  const base = opts.baseUrl.replace(/\/+$/, '');
  const prefix = opts.apiPrefix ? `/${opts.apiPrefix.replace(/^\/+|\/+$/g, '')}` : '';
  const query = new URLSearchParams({ mediaSourceId: opts.info.mediaSourceId });
  if (opts.apiKey) query.set('api_key', opts.apiKey);
  return {
    url: `${base}${prefix}/Videos/${encodeURIComponent(opts.itemId)}/Trickplay/${opts.info.width}/${tileIndex}.jpg?${query.toString()}`,
    tileIndex,
    col,
    row,
  };
}

/**
 * 资源压力高（busy / critical）时自动抑制远程 4K 流的本地 thumbfast 重解码，
 * 优先使用服务端 Trickplay 或暂停本地抽帧，保证软解播放流畅。
 */
export function shouldThrottleThumbfast(opts: {
  pressure: ResourcePressure;
  isRemote: boolean;
  streamHeight?: number;
  hasTrickplay?: boolean;
  trickplayRendererActive?: boolean;
}): boolean {
  if (opts.hasTrickplay && opts.trickplayRendererActive && opts.isRemote) return true;
  if (!opts.isRemote) return false;
  const isHighRes = (opts.streamHeight ?? 0) >= 1800;
  return isHighRes && (opts.pressure === 'busy' || opts.pressure === 'critical');
}
