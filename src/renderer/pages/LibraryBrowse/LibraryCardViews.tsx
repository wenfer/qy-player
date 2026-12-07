import type { ReactNode } from 'react';
import { Check, Film, MoreHorizontal, Play, Star } from 'lucide-react';
import PosterCard from '../../components/PosterCard';
import type { MediaItem } from '../../components/HorizontalRow';
import type { CatalogItemSummary } from '../../../shared/types/catalog';
import { formatDuration } from '../../utils/format';
import type { LibraryGridDensity, LibraryViewMode } from '../../../shared/library-filter';

const formatTime = (seconds: number): string => formatDuration(seconds, { emptyText: '0:00' });

export function ProgressBadge({
  progress,
}: {
  progress: NonNullable<CatalogItemSummary['progress']>;
}): ReactNode {
  const pct =
    progress.duration > 0 ? Math.min(100, Math.round((progress.position / progress.duration) * 100)) : 0;
  if (progress.isFinished) {
    return <div className="mt-1 text-[10px] text-muted-foreground">已看完</div>;
  }
  if (pct <= 0) return null;
  return (
    <div className="mt-1">
      <div className="h-1 w-full bg-muted rounded-full overflow-hidden" role="progressbar" aria-valuenow={pct}>
        <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
      </div>
      <div className="text-[10px] text-muted-foreground mt-0.5">
        {formatTime(progress.position)} / {formatTime(progress.duration || 0)}
      </div>
    </div>
  );
}

const GRID_CLASSES: Record<'poster' | 'backdrop', Record<LibraryGridDensity, string>> = {
  poster: {
    compact: 'grid-cols-4 sm:grid-cols-6 md:grid-cols-7 lg:grid-cols-8 xl:grid-cols-10 gap-2.5',
    standard: 'grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-x-3 gap-y-4',
    comfortable: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4',
  },
  backdrop: {
    compact: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3',
    standard: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 gap-4',
    comfortable: 'grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 gap-5',
  },
};

export interface LibraryCardViewsProps {
  items: MediaItem[];
  viewMode: LibraryViewMode;
  gridDensity: LibraryGridDensity;
  batchMode: boolean;
  selectedIds: Set<string>;
  showYear: boolean;
  showRatingBadge: boolean;
  showResolutionBadge: boolean;
  onSelectToggle: (index: number, id: string, shiftKey: boolean) => void;
  onItemClick: (item: MediaItem) => void;
  onPlayClick: (item: MediaItem) => void;
  onOpenContextMenu: (item: MediaItem, x: number, y: number) => void;
}

export function LibraryCardViews({
  items,
  viewMode,
  gridDensity,
  batchMode,
  selectedIds,
  showYear,
  showRatingBadge,
  showResolutionBadge,
  onSelectToggle,
  onItemClick,
  onPlayClick,
  onOpenContextMenu,
}: LibraryCardViewsProps) {
  if (viewMode === 'list') {
    return (
      <div className="flex flex-col gap-2" data-testid="library-list-view">
        {items.map((item, idx) => {
          const specText = [item.resolution, item.hdr].filter(Boolean).join(' · ');
          const isSelected = selectedIds.has(item.id);
          return (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              onClick={(e) => {
                if (batchMode) {
                  onSelectToggle(idx, item.id, e.shiftKey);
                } else {
                  onItemClick(item);
                }
              }}
              onContextMenu={(e) => {
                if (batchMode) return;
                e.preventDefault();
                onOpenContextMenu(item, e.clientX, e.clientY);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (batchMode) {
                    onSelectToggle(idx, item.id, e.shiftKey);
                  } else {
                    onItemClick(item);
                  }
                }
              }}
              className={`flex items-center gap-3 p-2.5 bg-card border rounded-lg transition-colors cursor-pointer focus-ring ${
                batchMode && isSelected ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'
              }`}
              style={{ contentVisibility: 'auto', containIntrinsicSize: '0 68px' }}
            >
              {batchMode && (
                <span
                  aria-hidden="true"
                  className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${
                    isSelected
                      ? 'bg-primary border-primary text-primary-foreground'
                      : 'border-muted-foreground/50 bg-background'
                  }`}
                >
                  {isSelected && <Check size={12} />}
                </span>
              )}
              <div className="w-10 h-14 rounded overflow-hidden bg-muted flex-shrink-0 flex items-center justify-center">
                {item.imageUrl ? (
                  <img src={item.imageUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                ) : (
                  <Film size={16} className="text-muted-foreground/40" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium truncate">{item.name}</div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                  {showYear && item.year && <span>{item.year}</span>}
                  {showRatingBadge && item.rating !== undefined && item.rating > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-yellow-500">
                      <Star size={11} fill="currentColor" />
                      {item.rating.toFixed(1)}
                    </span>
                  )}
                  {showResolutionBadge && specText && (
                    <span className="px-1.5 py-0.5 bg-secondary text-foreground rounded text-[10px] font-medium">
                      {specText}
                    </span>
                  )}
                </div>
              </div>
              {!batchMode && (
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayClick(item);
                    }}
                    aria-label={`播放 ${item.name}`}
                    className="p-2 rounded-lg bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground transition-colors focus-ring"
                  >
                    <Play size={14} fill="currentColor" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      onOpenContextMenu(item, rect.left, rect.bottom + 4);
                    }}
                    aria-label={`更多操作 ${item.name}`}
                    className="p-2 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground transition-colors focus-ring"
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className={`grid ${GRID_CLASSES[viewMode][gridDensity]}`} data-testid={`library-${viewMode}-view`}>
      {items.map((item, idx) => (
        <div
          key={item.id}
          className="min-w-0"
          style={{
            contentVisibility: 'auto',
            containIntrinsicSize: viewMode === 'poster' ? '160px 260px' : '240px 180px',
          }}
        >
          <PosterCard
            id={item.id}
            name={item.name}
            imageUrl={item.imageUrl}
            backdropUrl={item.backdropUrl}
            layout={viewMode}
            year={item.year}
            rating={item.rating}
            type={item.type}
            resolution={item.resolution}
            hdr={item.hdr}
            showResolutionBadge={showResolutionBadge}
            showRatingBadge={showRatingBadge}
            showYear={showYear}
            selectable={batchMode}
            selected={selectedIds.has(item.id)}
            onSelectToggle={(e) => onSelectToggle(idx, item.id, e.shiftKey)}
            onContextMenu={(e) => {
              e.preventDefault();
              onOpenContextMenu(item, e.clientX, e.clientY);
            }}
            onOpenMenu={(anchor) => {
              const rect = anchor.getBoundingClientRect();
              onOpenContextMenu(item, rect.left, rect.bottom + 4);
            }}
            onClick={() => onItemClick(item)}
            onPlay={() => onPlayClick(item)}
          />
          {item.serverType === 'local' && item.catalogProgress && (
            <ProgressBadge progress={item.catalogProgress} />
          )}
        </div>
      ))}
    </div>
  );
}
