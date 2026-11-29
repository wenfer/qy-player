import { memo, useEffect, useRef, useState } from 'react';
import { Check, MoreHorizontal, Play, Star } from 'lucide-react';
import { episodeCode } from '../../utils/media-card';

interface PosterCardProps {
  id: string;
  name: string;
  imageUrl?: string;
  backdropUrl?: string;
  layout?: 'poster' | 'backdrop';
  year?: number;
  rating?: number;
  type: string;
  progress?: number;
  resolution?: string;
  hdr?: string;
  showResolutionBadge?: boolean;
  showRatingBadge?: boolean;
  showYear?: boolean;
  sourceBadge?: string;
  selectable?: boolean;
  selected?: boolean;
  onSelectToggle?: (e: React.MouseEvent | React.KeyboardEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onOpenMenu?: (anchorEl: HTMLElement) => void;
  /** 剧集条目才有的三项：用来显示 SxxExx 与剧名。 */
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  onClick?: () => void;
  onPlay?: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  Movie: '电影',
  Series: '剧集',
  Episode: '剧集',
  Season: '季',
  Video: '视频',
  MusicVideo: 'MV',
  Trailer: '预告',
  Folder: '文件夹',
  BoxSet: '合集',
};

const PosterCard = memo(function PosterCard({
  name,
  imageUrl,
  backdropUrl,
  layout = 'poster',
  year,
  rating,
  type,
  progress,
  resolution,
  hdr,
  showResolutionBadge = true,
  showRatingBadge = true,
  showYear = true,
  sourceBadge,
  selectable = false,
  selected = false,
  onSelectToggle,
  onContextMenu,
  onOpenMenu,
  seriesName,
  seasonNumber,
  episodeNumber,
  onClick,
  onPlay,
}: PosterCardProps) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  const showProgress = progress !== undefined && progress > 0 && progress < 0.95;
  const code = episodeCode(seasonNumber, episodeNumber);
  // 剧名只在没把剧名当标题时才需要单独占一行
  const seriesLine = seriesName && seriesName !== name ? seriesName : undefined;
  const metaLine = [seriesLine, code].filter(Boolean).join(' · ');
  const activeImg = layout === 'backdrop' ? (backdropUrl || imageUrl) : imageUrl;
  const specLabel = [resolution, hdr].filter(Boolean).join(' · ');

  useEffect(() => {
    setError(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [activeImg]);

  return (
    <article
      className={`group relative rounded-lg overflow-hidden cursor-pointer bg-card border transition-colors duration-150 ${
        selected ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/40'
      }`}
      onClick={(e) => {
        if (selectable && onSelectToggle) {
          onSelectToggle(e);
          return;
        }
        onClick?.();
      }}
      onContextMenu={onContextMenu}
      tabIndex={0}
      role="button"
      aria-pressed={selectable ? selected : undefined}
      aria-label={`${name}, ${TYPE_LABELS[type] || type}${code ? `, ${code}` : ''}${year ? `, ${year}年` : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (selectable && onSelectToggle) {
            onSelectToggle(e);
          } else {
            onClick?.();
          }
        }
      }}
    >
      {/* Image container */}
      <div className={`${layout === 'backdrop' ? 'aspect-video' : 'aspect-[2/3]'} relative bg-muted`}>
        {activeImg && !error ? (
          <img
            ref={imgRef}
            src={activeImg}
            alt=""
            loading="lazy"
            decoding="async"
            className={`w-full h-full object-cover transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
            onLoad={() => setLoaded(true)}
            onError={() => setError(true)}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-muted-foreground">
            <span className="text-3xl font-bold text-muted-foreground/40 select-none">{name.charAt(0)}</span>
          </div>
        )}

        {/* 批量选择勾选框 */}
        {selectable && (
          <span
            aria-hidden="true"
            className={`absolute top-1.5 left-1.5 z-20 w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
              selected
                ? 'bg-primary border-primary text-primary-foreground'
                : 'bg-black/55 border-white/70 text-transparent'
            }`}
          >
            <Check size={12} strokeWidth={3} />
          </span>
        )}

        {/* 键盘/悬停可达的更多菜单按钮（放在播放按钮之前，保持播放按钮位于卡片末尾） */}
        {!selectable && onOpenMenu && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenMenu(e.currentTarget);
            }}
            aria-label={`更多操作 ${name}`}
            className="absolute bottom-1.5 right-1.5 z-20 p-1 rounded-md bg-black/75 text-white opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity focus-ring"
          >
            <MoreHorizontal size={13} />
          </button>
        )}

        {/* Hover overlay with play button */}
        {!selectable && onPlay && (
          <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex items-center justify-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onPlay();
              }}
              className="p-2 bg-white text-black rounded-full hover:bg-neutral-100 transition-colors duration-150 focus-ring"
              aria-label={`播放 ${name}`}
            >
              <Play size={14} fill="currentColor" />
            </button>
          </div>
        )}

        {/* Type badge: movies / TV */}
        {(type === 'Movie' || type === 'Series' || type === 'Episode') && (
          <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 bg-black/75 text-white text-[10px] font-medium rounded">
            {TYPE_LABELS[type]}
          </span>
        )}

        {/* Rating badge */}
        {showRatingBadge && rating !== undefined && rating > 0 && (
          <span className="absolute top-1.5 left-1.5 flex items-center gap-0.5 px-1.5 py-0.5 bg-black/70 text-yellow-400 text-[9px] font-medium rounded">
            <Star size={9} fill="currentColor" />
            {rating.toFixed(1)}
          </span>
        )}

        {/* Resolution / HDR badge */}
        {showResolutionBadge && specLabel && (
          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 bg-black/75 text-white text-[9px] font-medium rounded">
            {specLabel}
          </span>
        )}

        {/* Progress bar */}
        {showProgress && (
          <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-white/20">
            <div
              className="h-full bg-primary"
              style={{ width: `${progress * 100}%` }}
              aria-hidden="true"
            />
          </div>
        )}
      </div>

      {/* Info */}
      <div className="p-2">
        <h3 className="font-medium text-xs leading-snug line-clamp-1">{name}</h3>
        <div className="flex items-center justify-between gap-1 mt-0.5">
          {metaLine ? (
            <p className="text-[11px] text-muted-foreground truncate" title={metaLine}>
              {metaLine}
            </p>
          ) : (
            showYear && year ? <p className="text-[11px] text-muted-foreground">{year}</p> : <span />
          )}
          {sourceBadge && (
            <span className="px-1 py-0.5 rounded bg-secondary text-muted-foreground text-[9px] truncate max-w-[70px]" title={sourceBadge}>
              {sourceBadge}
            </span>
          )}
        </div>
      </div>
    </article>
  );
});

export default PosterCard;
