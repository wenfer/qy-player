export interface FavoriteItem {
  id?: number;
  targetId: string;
  provider: 'jellyfin' | 'emby' | 'local' | 'webdav' | string;
  serverId?: number | null;
  itemId: string;
  title: string;
  imageUrl?: string | null;
  itemType?: string | null;
  year?: number | null;
  rating?: number | null;
  seriesName?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  createdAt?: number;
}

export interface FavoriteInput {
  targetId: string;
  provider: string;
  serverId?: number | null;
  itemId: string;
  title: string;
  imageUrl?: string | null;
  itemType?: string | null;
  year?: number | null;
  rating?: number | null;
  seriesName?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

/** 生成收藏项的唯一键 targetId */
export function makeFavoriteTargetId(
  provider: string,
  serverId: number | null | undefined,
  itemId: string | number
): string {
  return `${provider}:${serverId ?? 0}:${itemId}`;
}
