import { memo } from 'react';
import { Loader2, Play, RotateCcw } from 'lucide-react';
import { RESUME_FINISHED_RATIO } from '../../../shared/types/playback';
import { resolveItemPrimaryImage } from '../../utils/server-images';
import { formatRuntimeTicks } from '../../utils/format';
import type { Episode } from './index';

/**
 * Episode grid (QYP2-034, plan §12.2): per-episode progress from server
 * UserData + a per-episode 从头播放 affordance. No horizontal scrolling —
 * the grid wraps (AGENTS.md UI 约定).
 */

const EpisodeGrid = memo(function EpisodeGrid({
  episodes,
  getImageUrl,
  onPlay,
  onPlayFromStart,
  startingId,
  viewMode = 'grid',
}: {
  episodes: Episode[];
  getImageUrl: (itemId: string, imageType: string, tag?: string) => string | undefined;
  onPlay: (episode: Episode) => void;
  onPlayFromStart: (episode: Episode) => void;
  startingId?: string;
  viewMode?: 'grid' | 'list';
}) {
  if (episodes.length === 0) return null;
  if (viewMode === 'list') {
    return (
      <div className="flex flex-col gap-2">
        {episodes.map((ep) => {
          const epTarget = resolveItemPrimaryImage(ep);
          const epPosterUrl = epTarget ? getImageUrl(epTarget.itemId, 'Primary', epTarget.tag) : undefined;
          const duration = ep.RunTimeTicks ? ep.RunTimeTicks / 10000000 : 0;
          const position = ep.UserData?.PlaybackPositionTicks ? ep.UserData.PlaybackPositionTicks / 10000000 : 0;
          const finished = ep.UserData?.Played === true || (duration > 0 && position / duration > RESUME_FINISHED_RATIO);
          const pct = duration > 0 && !finished ? Math.min(100, Math.round((position / duration) * 100)) : 0;
          const isCurrentStarting = startingId === ep.Id;
          return (
            <div
              key={ep.Id}
              className="flex items-center gap-3 p-2 rounded-lg bg-card border border-border hover:border-primary/30 transition-colors"
            >
              <button
                type="button"
                disabled={Boolean(startingId)}
                onClick={() => onPlay(ep)}
                aria-label={`播放第 ${ep.IndexNumber ?? ''} 集 ${ep.Name ?? ''}`}
                className="relative flex-shrink-0 w-28 aspect-[16/10] rounded-md overflow-hidden bg-muted focus-ring disabled:cursor-not-allowed"
              >
                {epPosterUrl ? (
                  <img src={epPosterUrl} alt="" loading="lazy" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-sm font-bold text-muted-foreground/40">
                    {ep.IndexNumber}
                  </div>
                )}
                {pct > 0 && (
                  <div className="absolute bottom-0 left-0 right-0 h-1 bg-muted">
                    <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                  </div>
                )}
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(startingId)}
                    onClick={() => onPlay(ep)}
                    className="text-sm font-medium truncate hover:text-primary transition-colors text-left focus-ring rounded"
                  >
                    {ep.IndexNumber !== undefined ? `${ep.IndexNumber}. ` : ''}
                    {ep.Name}
                  </button>
                  {finished && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] flex-shrink-0">
                      已看完
                    </span>
                  )}
                </div>
                {ep.Overview && (
                  <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">{ep.Overview}</p>
                )}
                {ep.RunTimeTicks && (
                  <div className="text-[11px] text-muted-foreground mt-0.5">{formatRuntimeTicks(ep.RunTimeTicks)}</div>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {(pct > 0 || finished) && (
                  <button
                    type="button"
                    onClick={() => onPlayFromStart(ep)}
                    aria-label={`从头播放第 ${ep.IndexNumber ?? ''} 集`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-border text-[11px] text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-ring"
                  >
                    <RotateCcw size={11} />
                    从头播放
                  </button>
                )}
                <button
                  type="button"
                  disabled={Boolean(startingId)}
                  onClick={() => onPlay(ep)}
                  className="p-2 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 transition-colors focus-ring disabled:opacity-50"
                  aria-label={`立即播放第 ${ep.IndexNumber ?? ''} 集`}
                >
                  {isCurrentStarting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} fill="currentColor" />}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
      {episodes.map((ep) => {
        const epTarget = resolveItemPrimaryImage(ep);
        const epPosterUrl = epTarget ? getImageUrl(epTarget.itemId, 'Primary', epTarget.tag) : undefined;
        const duration = ep.RunTimeTicks ? ep.RunTimeTicks / 10000000 : 0;
        const position = ep.UserData?.PlaybackPositionTicks ? ep.UserData.PlaybackPositionTicks / 10000000 : 0;
        const finished = ep.UserData?.Played === true || (duration > 0 && position / duration > RESUME_FINISHED_RATIO);
        const pct = duration > 0 && !finished ? Math.min(100, Math.round((position / duration) * 100)) : 0;
        const isCurrentStarting = startingId === ep.Id;
        return (
          <div
            key={ep.Id}
            className="group relative rounded-lg overflow-hidden bg-card border border-border hover:border-primary/30 transition-colors text-left"
          >
            <button
              type="button"
              disabled={Boolean(startingId)}
              className="relative block w-full aspect-[16/10] focus-ring disabled:cursor-not-allowed"
              onClick={() => onPlay(ep)}
              aria-label={`播放第 ${ep.IndexNumber ?? ''} 集 ${ep.Name ?? ''}`}
            >
              {epPosterUrl ? (
                <img
                  src={epPosterUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 w-full h-full object-cover transition-opacity duration-200"
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center bg-muted">
                  <span className="text-3xl font-bold text-muted-foreground/20 select-none">{ep.IndexNumber}</span>
                </div>
              )}
              {epPosterUrl && (
                <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/80 via-black/45 to-transparent pointer-events-none" />
              )}
              {/* 进度条：已看完显示看完标记，未看完显示比例 */}
              {pct > 0 && (
                <div className="absolute bottom-0 left-0 right-0 h-1 bg-muted">
                  <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                </div>
              )}
              {finished && (
                <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-black/75 text-white/90 font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  已看完
                </span>
              )}
              <div className="absolute bottom-0 left-0 right-0 p-2">
                <div className={`text-xs font-medium line-clamp-2 leading-snug ${epPosterUrl ? 'text-white' : 'text-foreground'}`}>
                  {ep.IndexNumber !== undefined ? `${ep.IndexNumber}. ` : ''}
                  {ep.Name}
                </div>
                {ep.RunTimeTicks && (
                  <div className={`text-[10px] mt-0.5 ${epPosterUrl ? 'text-white/80' : 'text-muted-foreground'}`}>{formatRuntimeTicks(ep.RunTimeTicks)}</div>
                )}
              </div>
              <div
                className={`absolute inset-0 flex items-center justify-center transition-opacity ${
                  isCurrentStarting ? 'opacity-100 bg-black/40' : 'opacity-0 group-hover:opacity-100 bg-black/20'
                }`}
              >
                <div className="p-2 bg-primary text-primary-foreground rounded-full shadow-sm">
                  {isCurrentStarting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Play size={14} fill="currentColor" />
                  )}
                </div>
              </div>
            </button>
            {/* 从头播放：不从进度续播，也不清除历史（§12.1） */}
            {(pct > 0 || finished) && (
              <button
                type="button"
                onClick={() => onPlayFromStart(ep)}
                className="w-full flex items-center justify-center gap-1 py-1.5 text-[11px] text-muted-foreground hover:text-foreground border-t border-border hover:bg-accent transition-colors focus-ring"
                aria-label={`从头播放第 ${ep.IndexNumber ?? ''} 集`}
              >
                <RotateCcw size={11} />
                从头播放
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
});

export default EpisodeGrid;
