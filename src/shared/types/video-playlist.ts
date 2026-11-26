export interface VideoPlaylistSummary {
  id: number;
  name: string;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface VideoPlaylistItem {
  id: number;
  playlistId: number;
  position: number;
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
  addedAt?: number;
}

export interface VideoPlaylistItemInput {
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
