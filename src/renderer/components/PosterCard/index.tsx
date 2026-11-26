import { memo, useState } from 'react';
import { Play, Star } from 'lucide-react';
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
  seriesName,
  seasonNumber,
  episodeNumber,
  onClick,
  onPlay,
}: PosterCardProps) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  const showProgress = progress !== undefined && progress > 0 && progress < 0.95;
  const code = episodeCode(seasonNumber, episodeNumber);
  // 剧名只在没把剧名当标题时才需要单独占一行
  const seriesLine = seriesName && seriesName !== name ? seriesName : undefined;
  const metaLine = [seriesLine, code].filter(Boolean).join(' · ');
  const activeImg = layout === 'backdrop' ? (backdropUrl || imageUrl) : imageUrl;
  const specLabel = [resolution, hdr].filter(Boolean).join(' · ');

  return (
    <article
      className="group relative rounded-lg overflow-hidden cursor-pointer bg-card border border-border hover:border-primary/40 transition-colors duration-150"
      onClick={onClick}
      tabIndex={0}
      role="button"
      aria-label={`${name}, ${TYPE_LABELS[type] || type}${code ? `, ${code}` : ''}${year ? `, ${year}年` : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
    >
      {/* Image container */}
      <div className={`${layout === 'backdrop' ? 'aspect-video' : 'aspect-[2/3]'} relative bg-muted`}>
        {activeImg && !error ? (
          <img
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

        {/* Hover overlay with play button */}
        {onPlay && (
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
        {metaLine ? (
          <p className="mt-0.5 text-[11px] text-muted-foreground truncate" title={metaLine}>
            {metaLine}
          </p>
        ) : (
          showYear && year && <p className="mt-0.5 text-[11px] text-muted-foreground">{year}</p>
        )}
      </div>
    </article>
  );
});

export default PosterCard;
