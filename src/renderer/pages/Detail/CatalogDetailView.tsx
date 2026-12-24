import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  ChevronLeft,
  Clapperboard,
  Film,
  Heart,
  LayoutGrid,
  List,
  Loader2,
  Play,
  Star,
  Tv,
} from 'lucide-react';
import type { CatalogItemDetail, CatalogItemSummary, PlaybackResolution } from '../../../shared/types/catalog';
import { makeFavoriteTargetId } from '../../../shared/types';
import { useToastStore } from '../../stores/toast-store';
import { useAutoNextStore, type NextEpisodeChoice } from '../../stores/auto-next-store';
import { syncEpisodeNav } from '../../utils/play-episode';
import { formatDuration } from '../../utils/format';
import ExternalCastActions from '../../components/ExternalCastActions';
import EpisodeSwitchButtons from './EpisodeSwitchButtons';
import SubtitleManager from './SubtitleManager';
import BookmarkPanel from './BookmarkPanel';
import MetadataEditor from './MetadataEditor';
import MediaActions from './MediaActions';

interface ResolvedPlayback {
  ok: boolean;
  data?: PlaybackResolution;
  error?: { message: string };
}

const formatTime = (seconds: number): string => formatDuration(seconds, { emptyText: '0:00' });

function KindBadge({ kind }: { kind: CatalogItemSummary['kind'] }): React.ReactNode {
  const map: Record<string, { icon: React.ReactNode; label: string }> = {
    movie: { icon: <Clapperboard size={12} />, label: '电影' },
    series: { icon: <Tv size={12} />, label: '剧集' },
    video: { icon: <Film size={12} />, label: '视频' },
    season: { icon: <Tv size={12} />, label: '季' },
    episode: { icon: <Tv size={12} />, label: '单集' },
  };
  const badge = map[kind];
  if (!badge) return null;
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-muted rounded text-[10px] text-muted-foreground">
      {badge.icon}
      {badge.label}
    </span>
  );
}

function episodesOfFirstSeason(detail: CatalogItemDetail): CatalogItemSummary[] {
  const firstSeason = detail.children.find((c) => c.kind === 'season');
  if (!firstSeason) return detail.children;
  return detail.children.filter((c) => c.kind === 'episode' && c.seasonNumber === firstSeason.seasonNumber);
}

export default function CatalogDetailView({
  sourceId,
  itemId,
  onBack,
}: {
  sourceId: number;
  itemId: number;
  onBack: () => void;
}): React.ReactNode {
  const addToast = useToastStore((s) => s.addToast);
  const [detail, setDetail] = useState<CatalogItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number | null>(null);
  const [catEpisodeOrder, setCatEpisodeOrder] = useState<'asc' | 'desc'>('asc');
  const [catEpisodeView, setCatEpisodeView] = useState<'grid' | 'list'>('grid');
  const [isFavorite, setIsFavorite] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const hasLaunchedPlaybackRef = useRef(false);
  const lastRefreshAtRef = useRef(0);

  const favTargetId = makeFavoriteTargetId('catalog', sourceId, itemId);

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const result = (await window.electronAPI.getCatalogItem(sourceId, itemId)) as {
        ok: boolean;
        data?: CatalogItemDetail;
        error?: { code: string; message: string };
      };
      if (!result.ok || !result.data) {
        if (!silent) {
          setError(result.error?.message ?? '条目不存在');
          setDetail(null);
        }
      } else {
        setDetail(result.data);
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : '未知错误');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [sourceId, itemId]);

  useEffect(() => {
    if (typeof window.electronAPI?.isFavorite !== 'function') return;
    void Promise.resolve(window.electronAPI.isFavorite(favTargetId))
      .then((res) => {
        if (res?.ok && res.data) setIsFavorite(res.data.isFavorite);
      })
      .catch(() => undefined);
  }, [favTargetId]);

  const handleToggleFavorite = useCallback(async () => {
    if (!detail || typeof window.electronAPI?.toggleFavorite !== 'function') return;
    const { item } = detail;
    const prev = isFavorite;
    setIsFavorite(!prev);
    try {
      const res = await window.electronAPI.toggleFavorite({
        targetId: favTargetId,
        provider: 'catalog',
        serverId: sourceId,
        itemId: String(item.ref.itemId),
        title: item.title,
        imageUrl: item.posterUrl,
        itemType: item.kind === 'series' ? 'Series' : item.kind === 'episode' ? 'Episode' : 'Movie',
        year: item.year,
        rating: item.rating,
      });
      if (!res.ok) throw new Error(res.error.message);
      setIsFavorite(res.data.isFavorite);
      addToast(res.data.isFavorite ? '已加入收藏' : '已取消收藏', 'success');
    } catch (err) {
      setIsFavorite(prev);
      addToast(`收藏失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  }, [detail, isFavorite, favTargetId, sourceId, addToast]);

  const handleDeleted = useCallback(
    (outcome: { status: string; itemId: number }) => {
      if (outcome.status === 'unknown') {
        void load();
        return;
      }
      onBack();
    },
    [load, onBack]
  );

  useEffect(() => {
    hasLaunchedPlaybackRef.current = false;
    void load();
  }, [load]);

  const setAutoNextProvider = useAutoNextStore((s) => s.setProvider);

  useEffect(() => {
    if (!detail || detail.item.kind !== 'series') {
      setAutoNextProvider(null);
      return;
    }
    const eps = detail.children.filter((c) => c.kind === 'episode' && c.availability !== 'missing');
    if (eps.length === 0) {
      setAutoNextProvider(null);
      return;
    }
    setAutoNextProvider(async ({ mediaId, seriesName, seasonNumber, episodeNumber }, direction) => {
      const belongs =
        seriesName === detail.item.title ||
        eps.some((ep) => String(ep.ref.itemId) === String(mediaId));
      if (!belongs) return null;
      try {
        const inputs = eps.map((ep) => ({
          itemId: ep.ref.itemId,
          seasonNumber: ep.seasonNumber ?? null,
          episodeNumber: ep.episodeNumber ?? null,
          title: ep.title,
          mediaSourceId: null,
        }));
        const res = (await window.electronAPI.pickNextEpisode({
          episodes: inputs,
          seasonNumber: seasonNumber ?? null,
          episodeNumber: episodeNumber ?? null,
          direction,
        })) as { ok: boolean; data?: NextEpisodeChoice | null };
        const picked = res.ok ? res.data ?? null : null;
        if (!picked) return null;
        return { ...picked, provider: 'catalog', sourceId };
      } catch {
        return null;
      }
    });
    return () => {
      setAutoNextProvider(null);
    };
  }, [detail, sourceId, setAutoNextProvider]);

  useEffect(() => {
    const triggerRefresh = () => {
      lastRefreshAtRef.current = Date.now();
      void load(true);
    };
    const unsubProgress = window.electronAPI?.onProgressUpdated?.((payload) => {
      if (
        payload.mediaType === 'local' ||
        payload.mediaType === 'webdav' ||
        payload.mediaType === 'catalog'
      ) {
        triggerRefresh();
      }
    });
    const onFocus = () => {
      if (!hasLaunchedPlaybackRef.current) return;
      if (Date.now() - lastRefreshAtRef.current < 400) return;
      triggerRefresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubProgress?.();
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  const playItem = useCallback(
    async (targetId: number, startPosition?: number) => {
      setPlaying(true);
      try {
        const result = (await window.electronAPI.resolvePlayback(
          { provider: 'catalog', sourceId, itemId: String(targetId) },
          {}
        )) as ResolvedPlayback;
        if (!result.ok || !result.data) {
          addToast(result.error?.message ?? '无法播放', 'error');
          return;
        }
        const resolved = result.data;
        if (!resolved.seekable) {
          addToast('该来源不支持进度拖动，播放与续播正常', 'warning');
        }
        const resume = startPosition ?? (resolved.startPosition > 30 ? resolved.startPosition : 0);
        await window.electronAPI.playerLoadFile(
          resolved.url,
          resume,
          undefined,
          resolved.mediaContext,
          resolved.streamSessionId
        );
        hasLaunchedPlaybackRef.current = true;
        if (resolved.mediaContext.seriesName || resolved.mediaContext.episodeNumber !== undefined) {
          void syncEpisodeNav({
            mediaType: resolved.mediaContext.mediaType,
            mediaId: resolved.mediaContext.mediaId,
            seriesName: resolved.mediaContext.seriesName ?? (detail?.item.kind === 'series' ? detail.item.title : null),
            seasonNumber: resolved.mediaContext.seasonNumber ?? null,
            episodeNumber: resolved.mediaContext.episodeNumber ?? null,
          });
        }
        addToast('开始播放', 'success');
      } catch (err) {
        addToast(`播放失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
      } finally {
        setPlaying(false);
      }
    },
    [sourceId, detail, addToast]
  );

  const resolveFirstChild = useCallback(
    async (children: CatalogItemSummary[], fallbackId: number): Promise<void> => {
      const target = children[0];
      await playItem(target ? Number(target.ref.itemId) : fallbackId);
    },
    [playItem]
  );

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20" role="status">
        <Loader2 size={28} className="animate-spin text-muted-foreground" />
        <p className="text-sm text-muted-foreground mt-3">加载详情中…</p>
      </div>
    );
  }
  if (error || !detail) {
    return (
      <div className="flex flex-col items-center justify-center py-20" role="alert">
        <AlertCircle size={36} className="text-muted-foreground mb-3" />
        <p className="text-sm text-muted-foreground mb-4">{error ?? '无法加载详情'}</p>
        <button onClick={() => void load()} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm focus-ring">
          重试
        </button>
      </div>
    );
  }

  const { item, metadata, children, progress } = detail;
  const seasons = children.filter((c) => c.kind === 'season');
  const episodes = children.filter((c) => c.kind === 'episode');
  const seriesItem = seasons.length > 0 ? detail : null;

  return (
    <div className="p-8 max-w-4xl">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors focus-ring rounded-md py-1 mb-6"
      >
        <ChevronLeft size={16} />
        返回
      </button>

      <div className="flex gap-6">
        <div className="flex-shrink-0 w-32 aspect-[2/3] rounded-xl bg-card border border-border overflow-hidden flex items-center justify-center">
          {item.posterUrl ? (
            <img src={item.posterUrl} alt={item.title} className="w-full h-full object-cover" />
          ) : (
            <Film size={36} className="text-muted-foreground/30" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-2">
            <KindBadge kind={item.kind} />
            {item.availability === 'missing' && (
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-destructive/10 text-destructive">已缺失</span>
            )}
          </div>
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-2xl font-bold tracking-tight break-words">{item.title}</h1>
            <button
              type="button"
              onClick={() => void handleToggleFavorite()}
              aria-pressed={isFavorite}
              aria-label={isFavorite ? '取消收藏' : '加入收藏'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition-colors flex-shrink-0 focus-ring ${
                isFavorite
                  ? 'bg-rose-500/10 border-rose-500/40 text-rose-500'
                  : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent'
              }`}
            >
              <Heart size={13} className={isFavorite ? 'fill-rose-500 text-rose-500' : ''} />
              {isFavorite ? '已收藏' : '收藏'}
            </button>
          </div>
          {metadata.originalTitle && metadata.originalTitle !== item.title && (
            <p className="text-sm text-muted-foreground mt-1">{metadata.originalTitle}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 text-sm text-muted-foreground">
            {item.year && <span>{item.year}</span>}
            {item.rating !== undefined && (
              <span className="inline-flex items-center gap-1 text-primary">
                <Star size={12} fill="currentColor" />
                {item.rating.toFixed(1)}
              </span>
            )}
            {metadata.runtime && <span>{metadata.runtime} 分钟</span>}
            {metadata.contentRating && <span className="px-1.5 border border-border rounded text-xs">{metadata.contentRating}</span>}
          </div>
          {metadata.tagline && <p className="text-sm text-muted-foreground italic mt-3">{metadata.tagline}</p>}
          {metadata.plot && <p className="text-sm text-muted-foreground leading-relaxed mt-3">{metadata.plot}</p>}
          {metadata.genres && metadata.genres.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-3">
              {metadata.genres.map((g) => (
                <span key={g} className="px-2 py-0.5 bg-muted rounded text-xs text-muted-foreground">{g}</span>
              ))}
            </div>
          )}
          {metadata.actors && metadata.actors.length > 0 && (
            <p className="text-xs text-muted-foreground mt-3">主演：{metadata.actors.slice(0, 5).map((a) => a.name).join('、')}</p>
          )}
          {metadata.directors && metadata.directors.length > 0 && (
            <p className="text-xs text-muted-foreground mt-1">导演：{metadata.directors.join('、')}</p>
          )}
        </div>
      </div>

      <button
        onClick={() =>
          seasons.length > 0
            ? resolveFirstChild(seasons[0].kind === 'season' ? episodesOfFirstSeason(detail) : seasons, item.ref.itemId ? Number(item.ref.itemId) : 0)
            : playItem(Number(item.ref.itemId), progress && !progress.isFinished ? progress.position : undefined)
        }
        disabled={playing || item.availability === 'missing'}
        className="mt-6 flex items-center justify-center gap-2 px-6 py-2.5 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring text-sm font-medium disabled:opacity-50"
      >
        {playing ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} fill="currentColor" />}
        {progress && !progress.isFinished && progress.position > 30 ? `续播 ${formatTime(progress.position)}` : '立即播放'}
      </button>
      {item.kind === 'series' && episodes.length > 0 && (
        <div className="max-w-[200px]">
          <EpisodeSwitchButtons />
        </div>
      )}
      <button
        ref={editButtonRef}
        type="button"
        onClick={() => setEditorOpen(true)}
        className="w-full mt-2 flex items-center justify-center px-3 py-2 border border-border rounded-lg hover:bg-accent transition-colors focus-ring text-xs text-muted-foreground hover:text-foreground"
      >
        编辑元数据
      </button>
      <MetadataEditor
        itemId={Number(item.ref.itemId)}
        open={editorOpen}
        onClose={() => {
          setEditorOpen(false);
          editButtonRef.current?.focus();
          void load();
        }}
      />

      {(item.kind === 'movie' || item.kind === 'series' || item.kind === 'video') && (
        <MediaActions
          sourceId={sourceId}
          itemId={Number(item.ref.itemId)}
          onDeleted={handleDeleted}
        />
      )}

      {(item.kind === 'movie' || item.kind === 'video' || item.kind === 'episode') && item.availability !== 'missing' && (
        <ExternalCastActions
          mediaRef={{ provider: 'catalog', sourceId, itemId: String(item.ref.itemId) }}
          title={item.title}
          startPosition={progress && !progress.isFinished && progress.position > 30 ? progress.position : undefined}
        />
      )}

      {(item.kind === 'movie' || item.kind === 'episode') && (
        <>
          <SubtitleManager itemId={Number(item.ref.itemId)} />
          <BookmarkPanel
            mediaType="catalog"
            mediaId={String(item.ref.itemId)}
            onPlayAt={(pos) => void playItem(Number(item.ref.itemId), pos)}
          />
        </>
      )}

      {seriesItem && seasons.length > 0 && (() => {
        const activeSeason =
          seasons.find((s) => s.seasonNumber === selectedSeasonNum) ?? seasons[0];
        const seasonEpisodes = episodes.filter((ep) => ep.seasonNumber === activeSeason?.seasonNumber);
        const sortedEpisodes =
          catEpisodeOrder === 'desc' ? [...seasonEpisodes].reverse() : seasonEpisodes;
        return (
          <div className="mt-8">
            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
              <h2 className="text-base font-semibold">季与集</h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCatEpisodeOrder((v) => (v === 'asc' ? 'desc' : 'asc'))}
                  aria-label={catEpisodeOrder === 'asc' ? '切换为倒序' : '切换为正序'}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
                >
                  <ArrowUpDown size={12} />
                  {catEpisodeOrder === 'asc' ? '正序' : '倒序'}
                </button>
                <button
                  type="button"
                  onClick={() => setCatEpisodeView((v) => (v === 'grid' ? 'list' : 'grid'))}
                  aria-label={catEpisodeView === 'grid' ? '切换为紧凑列表' : '切换为网格'}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
                >
                  {catEpisodeView === 'grid' ? <List size={12} /> : <LayoutGrid size={12} />}
                  {catEpisodeView === 'grid' ? '列表' : '网格'}
                </button>
              </div>
            </div>
            <div role="tablist" aria-label="本地分季列表" className="flex flex-wrap gap-2 mb-4">
              {seasons.map((season) => {
                const isActive = season.ref.itemId === activeSeason?.ref.itemId;
                return (
                  <button
                    key={season.ref.itemId}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setSelectedSeasonNum(season.seasonNumber ?? null)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors focus-ring ${
                      isActive
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-card border border-border text-muted-foreground hover:text-foreground hover:bg-accent'
                    }`}
                  >
                    {season.title}
                  </button>
                );
              })}
            </div>
            {activeSeason?.progress && !activeSeason.progress.isFinished && activeSeason.progress.position > 30 && (
              <div className="text-xs text-muted-foreground mb-2">
                当前季进度：看到 {formatTime(activeSeason.progress.position)}
              </div>
            )}
            {catEpisodeView === 'list' ? (
              <div className="flex flex-col gap-1.5">
                {sortedEpisodes.map((ep) => (
                  <button
                    key={ep.ref.itemId}
                    type="button"
                    onClick={() =>
                      playItem(
                        Number(ep.ref.itemId),
                        ep.progress && !ep.progress.isFinished ? ep.progress.position : undefined
                      )
                    }
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-card border border-border hover:border-primary/40 transition-colors text-left focus-ring"
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="text-xs font-mono font-bold text-muted-foreground w-8 flex-shrink-0">
                        E{String(ep.episodeNumber ?? 0).padStart(2, '0')}
                      </span>
                      <span className="text-xs font-medium truncate">{ep.title}</span>
                    </div>
                    {ep.progress && !ep.progress.isFinished && ep.progress.duration > 0 && (
                      <span className="text-[11px] text-primary flex-shrink-0">
                        {Math.min(100, Math.round((ep.progress.position / ep.progress.duration) * 100))}%
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-2">
                {sortedEpisodes.map((ep) => (
                  <button
                    key={ep.ref.itemId}
                    type="button"
                    onClick={() =>
                      playItem(
                        Number(ep.ref.itemId),
                        ep.progress && !ep.progress.isFinished ? ep.progress.position : undefined
                      )
                    }
                    className="relative aspect-[16/10] rounded-lg bg-card border border-border hover:border-primary/40 transition-colors p-2 text-left focus-ring"
                  >
                    <div className="text-lg font-bold text-muted-foreground/40">{ep.episodeNumber}</div>
                    <div className="text-[11px] line-clamp-2 leading-snug">{ep.title}</div>
                    {ep.progress && !ep.progress.isFinished && (
                      <div className="absolute bottom-0 left-0 right-0 h-1 bg-muted">
                        <div
                          className="h-full bg-primary"
                          style={{
                            width: `${ep.progress.duration > 0 ? Math.min(100, (ep.progress.position / ep.progress.duration) * 100) : 0}%`,
                          }}
                        />
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
