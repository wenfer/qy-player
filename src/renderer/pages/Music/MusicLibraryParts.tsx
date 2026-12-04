import type { ReactNode } from 'react';
import { AlertTriangle, Disc3, FolderPlus, Heart, ListPlus } from 'lucide-react';
import type { MusicAlbumRow, MusicTrackRow } from '../../../shared/types/music';
import { formatDuration } from '../../utils/format';

export const coverUrl = (trackId: number | null): string | null =>
  trackId ? `qy-file://covers/${trackId}.png` : null;

export const fmtDuration = (sec: number | null): string => formatDuration(sec, { forceMinutes: true });

export function TrackRow({
  track,
  showTrackNo,
  subtitle,
  onPlay,
  onEnqueueNext,
  onAddToPlaylist,
  onToggleFavorite,
}: {
  track: MusicTrackRow;
  showTrackNo?: boolean;
  subtitle?: string;
  onPlay: () => void;
  onEnqueueNext?: () => void;
  onAddToPlaylist?: () => void;
  onToggleFavorite: () => void;
}) {
  const favorite = track.favorite === 1;
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-accent transition-colors">
      {showTrackNo && (
        <span className="text-xs text-muted-foreground w-6 text-right">{track.track_no ?? '–'}</span>
      )}
      <button
        type="button"
        onClick={onPlay}
        className="flex items-center flex-1 min-w-0 text-left focus-ring"
      >
        <span className="flex-1 min-w-0">
          <span className="block text-xs leading-tight truncate">{track.title}</span>
          <span className="block text-[10px] leading-tight text-muted-foreground truncate">
            {subtitle ?? ([track.artist, track.album].filter(Boolean).join(' · ') || '未知歌手')}
          </span>
        </span>
      </button>
      <span className="text-[10px] text-muted-foreground flex-shrink-0">{fmtDuration(track.duration)}</span>
      {track.has_lyrics ? <span className="text-[10px] text-muted-foreground flex-shrink-0">词</span> : null}
      {onEnqueueNext && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEnqueueNext();
          }}
          aria-label={`下一首播放 ${track.title}`}
          title="下一首播放"
          className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
        >
          <ListPlus size={13} />
        </button>
      )}
      {onAddToPlaylist && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAddToPlaylist();
          }}
          aria-label={`加入歌单 ${track.title}`}
          title="加入歌单"
          className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
        >
          <FolderPlus size={13} />
        </button>
      )}
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? '取消收藏' : '收藏此曲'}
        aria-pressed={favorite}
        className="p-1 rounded-lg hover:bg-accent focus-ring flex-shrink-0"
      >
        <Heart size={13} className={favorite ? 'text-primary fill-primary' : 'text-muted-foreground'} />
      </button>
    </div>
  );
}

export function AlbumGrid({
  albums,
  onOpen,
}: {
  albums: MusicAlbumRow[];
  onOpen: (albumartist: string, album: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2.5">
      {albums.map((album, i) => (
        <button
          key={`${album.albumartist}-${album.album}-${i}`}
          type="button"
          onClick={() => onOpen(album.albumartist ?? '', album.album ?? '')}
          className="w-28 sm:w-32 text-left group focus-ring"
        >
          <div className="aspect-square rounded-lg bg-muted border border-border overflow-hidden mb-2 flex items-center justify-center">
            {album.cover_track_id ? (
              <img
                src={coverUrl(album.cover_track_id) ?? ''}
                alt=""
                className="w-full h-full object-cover"
                loading="lazy"
              />
            ) : (
              <Disc3 size={28} className="text-muted-foreground opacity-40" />
            )}
          </div>
          <p className="text-xs truncate group-hover:text-foreground">{album.album || '未知专辑'}</p>
          <p className="text-[10px] text-muted-foreground truncate">
            {album.albumartist || '未知歌手'} · {album.track_count} 首
          </p>
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
      {icon}
      <p className="text-xs mt-3">{title}</p>
      {hint && <p className="text-[11px] mt-1">{hint}</p>}
    </div>
  );
}

/**
 * 加载失败显式呈现：此前失败只弹 Toast，页面拿 `?? []` 渲染出空网格。
 */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center py-20 text-center">
      <AlertTriangle size={32} className="text-destructive mb-3 opacity-80" />
      <p className="text-sm mb-1">没能加载音乐库</p>
      <p className="text-[11px] text-muted-foreground mb-4">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
      >
        重试
      </button>
    </div>
  );
}

/** 曲目列表骨架。 */
export function TrackListSkeleton() {
  return (
    <div className="flex flex-col gap-1" aria-busy="true" aria-label="加载曲目">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-2">
          <div className="w-8 h-8 rounded bg-muted animate-pulse flex-shrink-0" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3 bg-muted rounded animate-pulse w-1/3" />
            <div className="h-2.5 bg-muted rounded animate-pulse w-1/5" />
          </div>
        </div>
      ))}
    </div>
  );
}
