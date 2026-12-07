import PosterCard from '../PosterCard';

export interface MediaItem {
  id: string;
  name: string;
  imageUrl?: string;
  backdropUrl?: string;
  year?: number;
  rating?: number;
  type: string;
  progress?: number;
  resolution?: string;
  hdr?: string;
  sourceBadge?: string;
  serverId?: number;
  serverType?: string;
  /** Raw ISO date from the server, used for cross-library "recently added" sorting. */
  dateCreated?: string;
  /** Catalog identity for local sources (QYP2-011). */
  catalogRef?: import('../../../shared/types').MediaRef;
  /** Persisted progress from catalog_user_state. */
  catalogProgress?: { position: number; duration: number; isFinished: boolean };
  /** 剧集条目（继续观看/搜索会返回单集）的剧名与季集编号。 */
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

interface HorizontalRowProps {
  title: string;
  items: MediaItem[];
  onItemClick?: (item: MediaItem) => void;
  onItemPlay?: (item: MediaItem) => void;
  onItemContextMenu?: (item: MediaItem, e: React.MouseEvent) => void;
}

/**
 * Poster row that wraps instead of scrolling horizontally.
 * On narrow windows the cards flow onto a second line, which matches
 * desktop conventions better than a hidden scroll strip with arrows.
 */
export default function HorizontalRow({
  title,
  items,
  onItemClick,
  onItemPlay,
  onItemContextMenu,
}: HorizontalRowProps) {
  if (items.length === 0) return null;

  return (
    <section className="mb-6" aria-label={title}>
      <h2 className="text-lg font-semibold tracking-tight mb-3 text-foreground">{title}</h2>
      <div className="flex flex-wrap gap-3" role="list">
        {items.map((item) => (
          <div
            key={`${item.serverType ?? ''}-${item.serverId ?? 0}-${item.id}`}
            className="w-[110px] sm:w-[120px] md:w-[130px]"
            role="listitem"
          >
            <PosterCard
              id={item.id}
              name={item.name}
              imageUrl={item.imageUrl}
              year={item.year}
              rating={item.rating}
              type={item.type}
              progress={item.progress}
              sourceBadge={item.sourceBadge}
              seriesName={item.seriesName}
              seasonNumber={item.seasonNumber}
              episodeNumber={item.episodeNumber}
              onClick={() => onItemClick?.(item)}
              onPlay={() => onItemPlay?.(item)}
              onContextMenu={onItemContextMenu ? (e) => onItemContextMenu(item, e) : undefined}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
