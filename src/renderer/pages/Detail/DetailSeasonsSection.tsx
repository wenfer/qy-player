import { ArrowUpDown, Download, Layers, LayoutGrid, List } from 'lucide-react';
import PosterCard from '../../components/PosterCard';
import { useToastStore } from '../../stores/toast-store';
import { resolveItemPrimaryImage } from '../../utils/server-images';
import EpisodeGrid from './EpisodeGrid';

export interface SeasonItem {
  Id: string;
  Name?: string;
  IndexNumber?: number;
  SeriesId?: string;
}

function formatSeasonLabel(season: SeasonItem): string {
  if (season.IndexNumber === 0) {
    return season.Name?.trim() || '特别篇';
  }
  if (typeof season.IndexNumber === 'number' && Number.isFinite(season.IndexNumber)) {
    return `第 ${season.IndexNumber} 季`;
  }
  return season.Name?.trim() || '分集';
}

export interface EpisodeItem {
  Id: string;
  Name: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  SeasonId?: string;
  Overview?: string;
  ImageTags?: { Primary?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
  RunTimeTicks?: number;
  MediaSources?: Array<{ Id: string }>;
  UserData?: { PlaybackPositionTicks?: number; Played?: boolean; LastPlayedDate?: string };
}

export interface RelatedCardItem {
  Id: string;
  Name?: string;
  Type: string;
  ProductionYear?: number;
  CommunityRating?: number;
  ImageTags?: { Primary?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
}

export interface DetailSeasonsSectionProps {
  seriesId: string;
  seriesName: string;
  itemType: string;
  seasons: SeasonItem[];
  episodes: EpisodeItem[];
  selectedSeasonId: string | null;
  selectedSeasonNumber?: number;
  episodesLoading?: boolean;
  episodeSortOrder: 'asc' | 'desc';
  onToggleSortOrder: () => void;
  episodeViewMode: 'grid' | 'list';
  onToggleViewMode: () => void;
  onSeasonChange: (seasonId: string, seasonNumber?: number) => void;
  serverType: string;
  serverId: number;
  getImageUrl: (itemId: string, imageType: string, tag?: string) => string | undefined;
  startingTargetId?: string;
  onPlayEpisode: (ep: EpisodeItem, startPosition?: number) => void;
  boxSetItems: RelatedCardItem[];
  similarItems: RelatedCardItem[];
  onNavigateItem: (targetId: string) => void;
}

export default function DetailSeasonsSection({
  seriesId,
  seriesName,
  itemType,
  seasons,
  episodes,
  selectedSeasonId,
  selectedSeasonNumber,
  episodesLoading = false,
  episodeSortOrder,
  onToggleSortOrder,
  episodeViewMode,
  onToggleViewMode,
  onSeasonChange,
  serverType,
  serverId,
  getImageUrl,
  startingTargetId,
  onPlayEpisode,
  boxSetItems,
  similarItems,
  onNavigateItem,
}: DetailSeasonsSectionProps) {
  const addToast = useToastStore((s) => s.addToast);
  const showSeasonsBlock =
    (itemType === 'Series' || seasons.length > 0 || episodes.length > 0) &&
    (seasons.length > 0 || episodes.length > 0 || Boolean(episodesLoading));

  return (
    <>
      {showSeasonsBlock && (
        <div className="mt-8">
          <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
            <h2 className="text-base font-semibold text-foreground">季与集</h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleSortOrder}
                aria-label={episodeSortOrder === 'asc' ? '切换为倒序' : '切换为正序'}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
              >
                <ArrowUpDown size={12} />
                {episodeSortOrder === 'asc' ? '正序' : '倒序'}
              </button>
              <button
                type="button"
                onClick={onToggleViewMode}
                aria-label={episodeViewMode === 'grid' ? '切换为紧凑列表' : '切换为缩略图网格'}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
              >
                {episodeViewMode === 'grid' ? <List size={12} /> : <LayoutGrid size={12} />}
                {episodeViewMode === 'grid' ? '列表' : '网格'}
              </button>
              {Number.isInteger(serverId) && episodes.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = (await window.electronAPI.enqueueDownloads?.(
                      episodes.map((ep) => ({
                        ref: {
                          provider: serverType === 'jellyfin' ? 'jellyfin' : 'emby',
                          serverId,
                          itemId: ep.Id,
                        },
                        title: ep.Name,
                        seriesId,
                        seriesName,
                        seasonNumber: ep.ParentIndexNumber ?? selectedSeasonNumber,
                        episodeNumber: ep.IndexNumber,
                      }))
                    )) as { ok?: boolean; data?: { enqueued?: unknown[]; skipped?: number }; error?: { message: string } };
                    if (res?.ok) {
                      addToast(
                        `已批量入队 ${res.data?.enqueued?.length ?? 0} 集${res.data?.skipped ? `（跳过 ${res.data.skipped} 集已存在任务）` : ''}`,
                        'success'
                      );
                    } else {
                      addToast(res?.error?.message ?? '整季批量缓存失败', 'error');
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
                >
                  <Download size={12} />
                  缓存本季
                </button>
              )}
            </div>
          </div>
          {seasons.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4">
              {seasons.map((season) => (
                <button
                  key={season.Id}
                  onClick={() => onSeasonChange(season.Id, season.IndexNumber)}
                  className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors focus-ring shadow-xs ${
                    selectedSeasonId === season.Id
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-card border border-border hover:border-primary/40 text-foreground/90 hover:text-foreground hover:bg-accent'
                  }`}
                >
                  {formatSeasonLabel(season)}
                </button>
              ))}
            </div>
          )}

          {episodesLoading && episodes.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4">加载分集中…</p>
          ) : episodes.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4">本季暂无分集</p>
          ) : (
            <EpisodeGrid
              episodes={episodeSortOrder === 'desc' ? [...episodes].reverse() : episodes}
              viewMode={episodeViewMode}
              getImageUrl={getImageUrl}
              startingId={startingTargetId}
              onPlay={(ep) => onPlayEpisode(ep)}
              onPlayFromStart={(ep) => onPlayEpisode(ep, 0)}
            />
          )}
        </div>
      )}

      {itemType === 'BoxSet' && (
        <div className="mt-8">
          <h2 className="text-base font-semibold mb-3 flex items-center gap-1.5 text-foreground">
            <Layers size={15} className="text-muted-foreground" />
            合集内容（{boxSetItems.length}）
          </h2>
          {boxSetItems.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4">合集内暂无关联影片</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3">
              {boxSetItems.map((child) => {
                const img = resolveItemPrimaryImage(child);
                const imgUrl = img ? getImageUrl(img.itemId, 'Primary', img.tag) : undefined;
                return (
                  <PosterCard
                    key={child.Id}
                    id={child.Id}
                    name={child.Name || '未命名'}
                    type={child.Type || 'Movie'}
                    year={child.ProductionYear}
                    rating={child.CommunityRating}
                    imageUrl={imgUrl}
                    onClick={() => onNavigateItem(child.Id)}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {(itemType === 'Movie' || itemType === 'Series') && similarItems.length > 0 && (
        <div className="mt-10">
          <h2 className="text-base font-semibold mb-3 text-foreground">相似推荐</h2>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-3">
            {similarItems.map((sim) => {
              const img = resolveItemPrimaryImage(sim);
              const imgUrl = img ? getImageUrl(img.itemId, 'Primary', img.tag) : undefined;
              return (
                <PosterCard
                  key={sim.Id}
                  id={sim.Id}
                  name={sim.Name || '未命名'}
                  type={sim.Type || 'Movie'}
                  year={sim.ProductionYear}
                  rating={sim.CommunityRating}
                  imageUrl={imgUrl}
                  onClick={() => onNavigateItem(sim.Id)}
                />
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
