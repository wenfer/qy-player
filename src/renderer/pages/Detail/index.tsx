import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Play, Star, Calendar, Clock, ChevronLeft, Film, Users, Clapperboard, Tv, Heart, Loader2, ArrowUpDown, LayoutGrid, List, Layers, Download } from 'lucide-react';
import {
  normalizeVersionPreference,
  rankMediaVersions,
  type MediaSourceLike,
  type VersionPreference,
} from '../../../shared/media-version';
import { QUALITY_PRESETS, type QualityPresetId } from '../../../shared/quality-presets';
import { readSetting } from '../../utils/read-setting';
import SeriesResumeButton from './SeriesResumeButton';
import EpisodeSwitchButtons from './EpisodeSwitchButtons';
import EpisodeGrid from './EpisodeGrid';
import ActorFilmographyDialog, { type ActorSummary } from './ActorFilmographyDialog';
import OnlineSubtitlePanel from './OnlineSubtitlePanel';
import BookmarkPanel from './BookmarkPanel';
import PosterCard from '../../components/PosterCard';
import type { ResumeEpisodeInput, ResumeTarget } from '../../../shared/types/playback';
import { useAutoNextStore, type NextEpisodeChoice } from '../../stores/auto-next-store';
import { syncEpisodeNav } from '../../utils/play-episode';
import DetailSkeleton from '../../components/Skeleton/DetailSkeleton';
import MediaInfoPanel, { type ProbePhase } from './MediaInfoPanel';
import SkipOverrideDialog, { SkipOverrideTrigger } from './SkipOverrideDialog';
import ProgressSummary from './ProgressSummary';
import type { MediaProbeOutcome, ProbeItemInput } from '../../../shared/types/media-info';
import { makeFavoriteTargetId, type FavoriteInput } from '../../../shared/types';
import { useToastStore } from '../../stores/toast-store';
import { buildImageUrl, getServerMap, resolveItemPrimaryImage, type ServerEntry } from '../../utils/server-images';
import { usePlayerStore } from '../../stores/player-store';
import { useStartingPlaybackStore } from '../../stores/starting-playback-store';
import ExternalCastActions from '../../components/ExternalCastActions';
import DoubanInsightBadge from './DoubanInsightBadge';

interface ItemDetails {
  Id: string;
  Name: string;
  OriginalTitle?: string;
  Overview?: string;
  ProductionYear?: number;
  OfficialRating?: string;
  CommunityRating?: number;
  RunTimeTicks?: number;
  Type: string;
  SeriesId?: string;
  SeriesName?: string;
  SeasonId?: string;
  SeasonName?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  ImageTags?: { Primary?: string; Backdrop?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
  BackdropImageTags?: string[];
  MediaSources?: MediaSourceLike[];
  People?: Array<{ Id?: string; Name: string; Type: string; Role?: string; PrimaryImageTag?: string }>;
}

interface Season {
  Id: string;
  Name: string;
  IndexNumber: number;
  SeriesId: string;
}

export interface Episode {
  Id: string;
  Name: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  Overview?: string;
  ImageTags?: { Primary?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
  RunTimeTicks?: number;
  MediaSources?: Array<{ Id: string }>;
  /** Server-side watch state (§12.1: server UserData preferred). */
  UserData?: { PlaybackPositionTicks?: number; Played?: boolean; LastPlayedDate?: string };
}

function formatRuntime(ticks?: number): string {
  if (!ticks) return '';
  const minutes = Math.floor(ticks / 10000000 / 60);
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours > 0) return `${hours}小时${mins}分钟`;
  return `${mins}分钟`;
}

const TYPE_BADGE: Record<string, { icon: React.ReactNode; label: string }> = {
  Movie: { icon: <Clapperboard size={12} />, label: '电影' },
  Series: { icon: <Tv size={12} />, label: '剧集' },
  Episode: { icon: <Tv size={12} />, label: '单集' },
  Season: { icon: <Tv size={12} />, label: '季' },
  BoxSet: { icon: <Layers size={12} />, label: '合集' },
};

interface RelatedCardItem {
  Id: string;
  Name?: string;
  Type: string;
  ProductionYear?: number;
  CommunityRating?: number;
  ImageTags?: { Primary?: string; Thumb?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
}

export default function Detail() {
  // serverId is part of the route (QYP2-015 exact routing): playback and
  // details are always bound to one server, never try-every-server.
  const { type, serverId: serverIdParam, id } = useParams<{ type: string; serverId: string; id: string }>();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const isStarting = useStartingPlaybackStore((s) => s.isStarting);
  const startingTargetId = useStartingPlaybackStore((s) => s.targetId);
  const startingMode = useStartingPlaybackStore((s) => s.mode);
  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [episodeViewMode, setEpisodeViewMode] = useState<'grid' | 'list'>('grid');
  const [selectedActor, setSelectedActor] = useState<ActorSummary | null>(null);
  const [boxSetItems, setBoxSetItems] = useState<RelatedCardItem[]>([]);
  const [similarItems, setSimilarItems] = useState<RelatedCardItem[]>([]);
  const [brokenAvatarIds, setBrokenAvatarIds] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // QYP2-019: technical-info probe state (non-blocking; never gates playback)
  const [probeRequest, setProbeRequest] = useState<ProbeItemInput | null>(null);
  const [probePhase, setProbePhase] = useState<ProbePhase>('idle');
  const [probeOutcome, setProbeOutcome] = useState<MediaProbeOutcome | null>(null);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favLoading, setFavLoading] = useState(false);
  const [versionPref, setVersionPref] = useState<VersionPreference>('auto');
  const [hwdec, setHwdec] = useState<string>('no');
  const [selectedMediaSourceId, setSelectedMediaSourceId] = useState<string | undefined>(undefined);
  const [qualityPreset, setQualityPreset] = useState<QualityPresetId>('direct');
  // Latest request for staleness checks: an old probe resolving after the
  // item changed must never paint its outcome on the new item.
  const probeRequestRef = useRef<ProbeItemInput | null>(null);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const [pref, hw] = await Promise.all([
          readSetting<unknown>('playback.versionPreference'),
          readSetting<unknown>('playback.hwdec'),
        ]);
        if (cancelled) return;
        setVersionPref(normalizeVersionPreference(pref));
        setHwdec(typeof hw === 'string' ? hw : 'no');
      } catch {
        // 保持默认策略
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const versionRanking = useMemo(() => {
    const sources = details?.MediaSources ?? [];
    if (sources.length <= 1) return null;
    return rankMediaVersions(sources, { preference: versionPref, hwdec });
  }, [details?.MediaSources, versionPref, hwdec]);

  useEffect(() => {
    if (!versionRanking) {
      setSelectedMediaSourceId(undefined);
      return;
    }
    setSelectedMediaSourceId((prev) =>
      prev && versionRanking.ranked.some((r) => r.spec.id === prev)
        ? prev
        : versionRanking.recommendedId
    );
  }, [details?.Id, versionRanking]);

  const selectedVersion = useMemo(
    () =>
      versionRanking?.ranked.find((r) => r.spec.id === selectedMediaSourceId) ??
      versionRanking?.ranked[0] ??
      null,
    [versionRanking, selectedMediaSourceId]
  );

  const serverType = type || 'jellyfin';
  const serverId = Number(serverIdParam);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [serverEntry, setServerEntry] = useState<ServerEntry | null>(null);

  const loadEpisodes = useCallback(async (seasonId: string) => {
    try {
      const items = await window.electronAPI.getItems(seasonId, { includeItemTypes: 'Episode' }, Number.isInteger(serverId) ? serverId : undefined);
      setEpisodes(items as Episode[]);
    } catch {
      setEpisodes([]);
    }
  }, [serverId]);

  const loadDetails = useCallback(async () => {
    if (!id) {
      setDetails(null);
      setError('缺少媒体标识，无法加载详情');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // Resolve the owning server's baseUrl by exact serverId first (single-server fallback)
      const serverMap = await getServerMap();
      const exactServerMissing =
        Number.isInteger(serverId) && serverId > 0 && serverMap.size > 0 && !serverMap.has(serverId);
      const server =
        (Number.isInteger(serverId) ? serverMap.get(serverId) : undefined) ??
        Array.from(serverMap.values()).find((s) => s.type === serverType);
      setBaseUrl(server?.base_url ?? null);
      setServerEntry(server ?? null);

      const data = await window.electronAPI.getItemDetails(id, Number.isInteger(serverId) ? serverId : undefined);
      if (!data || typeof data !== 'object' || typeof (data as Partial<ItemDetails>).Type !== 'string') {
        setDetails(null);
        const msg = exactServerMissing
          ? '该媒体所属服务器已禁用或已被移除，无法加载详情'
          : '未找到该媒体详情（可能已被服务器删除、媒体 ID 已更新，或当前服务器暂不可用）';
        setError(msg);
        addToast(msg, 'error');
        return;
      }
      const item = data as ItemDetails;

      let displayItem = item;
      let seriesId = item.Type === 'Series' ? item.Id : item.SeriesId;

      // 如果当前进入的是单集（Episode）或某季（Season），获取其所属电视剧（Series）详情
      if ((item.Type === 'Episode' || item.Type === 'Season') && item.SeriesId) {
        try {
          const seriesData = (await window.electronAPI.getItemDetails(
            item.SeriesId,
            Number.isInteger(serverId) ? serverId : undefined
          )) as ItemDetails;
          if (seriesData && seriesData.Type === 'Series') {
            displayItem = seriesData;
            seriesId = seriesData.Id;
          }
        } catch (e) {
          console.warn('[Detail] 获取所属剧集失败，保留单集信息:', e);
        }
      }

      setDetails(displayItem);
      setBoxSetItems([]);
      setSimilarItems([]);

      if (displayItem.Type === 'BoxSet') {
        try {
          const children = (await window.electronAPI.getItems(
            displayItem.Id,
            { recursive: false, sortBy: 'SortName', sortOrder: 'Ascending', limit: 200 },
            Number.isInteger(serverId) ? serverId : undefined
          )) as RelatedCardItem[];
          setBoxSetItems(Array.isArray(children) ? children : []);
        } catch {
          setBoxSetItems([]);
        }
      } else if (seriesId) {
        const items = await window.electronAPI.getItems(seriesId, {
          includeItemTypes: 'Season',
          recursive: true,
        }, Number.isInteger(serverId) ? serverId : undefined);
        const seasonList = ((items as Season[]) || []).sort((a, b) => a.IndexNumber - b.IndexNumber);
        setSeasons(seasonList);
        if (seasonList.length > 0) {
          // 若为单集进入，优先自动定位到该单集所在的季；否则默认选中第一季
          const targetSeasonIndex =
            item.Type === 'Episode' && item.ParentIndexNumber !== undefined
              ? item.ParentIndexNumber
              : seasonList[0].IndexNumber;
          const targetSeason = seasonList.find((s) => s.IndexNumber === targetSeasonIndex) || seasonList[0];
          setSelectedSeason(targetSeason.IndexNumber);
          loadEpisodes(targetSeason.Id);
        }
      }

      if (
        (displayItem.Type === 'Movie' || displayItem.Type === 'Series') &&
        typeof window.electronAPI?.getSimilarItems === 'function'
      ) {
        window.electronAPI
          .getSimilarItems(displayItem.Id, Number.isInteger(serverId) ? serverId : undefined, 12)
          .then((sim) => {
            setSimilarItems(Array.isArray(sim) ? (sim as RelatedCardItem[]) : []);
          })
          .catch(() => {
            setSimilarItems([]);
          });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      setError(msg);
      addToast(`加载详情失败: ${msg}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [id, serverId, serverType, addToast, loadEpisodes]);

  useEffect(() => {
    loadDetails();
  }, [loadDetails]);

  // Probe lifecycle: distinct terminal states (QYP2-018 contract); failures
  // are rendered, never thrown, and never gate the play buttons.
  const runProbe = useCallback(async () => {
    const request = probeRequestRef.current;
    if (!request) return;
    setProbePhase('probing');
    setProbeOutcome(null);
    try {
      const result = (await window.electronAPI.probeItem(request)) as {
        ok: boolean;
        data?: MediaProbeOutcome;
        error?: { code?: string };
      };
      // Stale response: the item changed while this probe was in flight.
      if (probeRequestRef.current !== request) return;
      if (!result.ok || !result.data) {
        setProbePhase(result.error?.code === 'AUTH_REQUIRED' ? 'auth' : 'offline');
        return;
      }
      const outcome = result.data;
      setProbeOutcome(outcome.status === 'cancelled' ? null : outcome);
      setProbePhase(
        outcome.status === 'cancelled'
          ? 'idle'
          : outcome.status === 'offline'
            ? 'offline'
            : outcome.status === 'timeout'
              ? 'timeout'
              : outcome.status === 'no-mpv'
                ? 'no-mpv'
                : outcome.status
      );
    } catch {
      if (probeRequestRef.current === request) setProbePhase('offline');
    }
  }, []);

  // Only playable types carry technical info + progress.
  useEffect(() => {
    if (!details || (details.Type !== 'Movie' && details.Type !== 'Episode')) {
      setProbeRequest(null);
      setProbePhase('idle');
      setProbeOutcome(null);
      return;
    }
    const size = details.MediaSources?.[0]?.Size;
    // Item changed: previous outcome must never leak into the new item.
    setProbePhase('idle');
    setProbeOutcome(null);
    const request: ProbeItemInput = {
      ref: { provider: serverType, serverId: Number.isInteger(serverId) ? serverId : undefined, itemId: details.Id },
      mode: 'direct',
      fingerprint: `${details.RunTimeTicks ?? 0}:${size ?? 0}`,
    };
    probeRequestRef.current = request;
    setProbeRequest(request);
  }, [details, serverType, serverId]);

  // Playback goes through the unified resolver (QYP2-015): one MediaRef
  // in, one ready-to-load payload out. Series/Season containers resolve to
  // their first playable episode main-side.
  const handlePlay = useCallback(async (
    itemId?: string,
    mediaSourceId?: string,
    mode?: 'direct' | 'transcode',
    startPosition?: number,
    presetOverride?: QualityPresetId
  ) => {
    const targetId = itemId || id;
    const activePreset =
      presetOverride ??
      (mode === 'transcode' ? (qualityPreset === 'direct' ? '1080p-6m' : qualityPreset) : qualityPreset);
    const playMode = mode ?? (activePreset === 'direct' ? 'direct' : 'transcode');
    if (!targetId || !Number.isInteger(serverId)) {
      addToast('无法确定媒体来源的服务器', 'error');
      return;
    }
    const currentName = details?.Name;
    useStartingPlaybackStore.getState().start({ targetId, title: currentName, mode: playMode });
    try {
      const result = (await window.electronAPI.resolvePlayback(
        { provider: serverType, serverId, itemId: targetId },
        {
          mode: playMode,
          ...(activePreset !== 'direct' ? { qualityPreset: activePreset } : {}),
          ...(mediaSourceId ? { mediaSourceId } : {}),
        }
      )) as {
        ok: boolean;
        data?: {
          url: string;
          streamSessionId?: string;
          startPosition: number;
          mediaContext: {
            mediaType: string;
            mediaId: string;
            title?: string;
            seriesName?: string;
            seasonNumber?: number;
            episodeNumber?: number;
            mediaSourceId?: string;
          };
        };
        error?: { message: string };
      };
      if (!result.ok || !result.data) {
        addToast(result.error?.message ?? '无法获取播放地址，请稍后重试', 'error');
        return;
      }
      const resolved = result.data;
      const position =
        startPosition !== undefined
          ? startPosition
          : resolved.startPosition > 0
            ? Math.floor(resolved.startPosition)
            : undefined;
      const enrichedContext = {
        ...resolved.mediaContext,
        qualityPreset: activePreset,
        ...(details?.Type === 'Series'
          ? { seriesId: details.Id }
          : details?.SeriesId
            ? { seriesId: details.SeriesId }
            : {}),
      };
      await window.electronAPI.playerLoadFile(
        resolved.url,
        position,
        undefined,
        enrichedContext,
        resolved.streamSessionId
      );
      void syncEpisodeNav({
        mediaType: resolved.mediaContext.mediaType,
        mediaId: resolved.mediaContext.mediaId,
        seasonNumber: resolved.mediaContext.seasonNumber ?? null,
        episodeNumber: resolved.mediaContext.episodeNumber ?? null,
      });
      addToast(
        playMode === 'transcode'
          ? '开始播放（服务端转码）'
          : '已发起播放，正在连接服务器缓冲...',
        'success'
      );
      // 静默重解析交给 focus 事件：播放刚启动时服务器 UserData 尚未
      // 更新，立即重解析必然拿到旧目标。
    } catch (err) {
      addToast(`播放失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
    } finally {
      useStartingPlaybackStore.getState().finish();
    }
  }, [id, serverId, serverType, details?.Name, details?.Type, details?.Id, details?.SeriesId, qualityPreset, addToast]);

  const handleSeasonChange = useCallback((seasonIndex: number, seasonId: string) => {
    setSelectedSeason(seasonIndex);
    loadEpisodes(seasonId);
  }, [loadEpisodes]);

  // QYP2-035 / QYP3-068q: register the next-episode provider for the
  // auto-next countdown AND the manual prev/next controls. The provider
  // answers "given the current episode (season/episode from main's
  // snapshot), what plays next/previous?" using the series' full episode
  // list + the main-side pure picker (direction-aware).
  const setAutoNextProvider = useAutoNextStore((s) => s.setProvider);
  useEffect(() => {
    if (!details || details.Type !== 'Series' || !Number.isInteger(serverId)) {
      setAutoNextProvider(null);
      return;
    }
    setAutoNextProvider(async ({ mediaId, seasonNumber, episodeNumber }, direction) => {
      try {
        const all = await window.electronAPI.getItems(details.Id, {
          includeItemTypes: 'Episode',
          recursive: true,
        }, serverId) as Episode[];
        // EOF（或手动切集）的 media 必须属于本剧：A 剧详情页停留而 B 剧的集
        // 播完时，这里返回 null → 取消倒计时（绝不跨剧误播）。
        if (!all.some((ep) => ep.Id === mediaId)) return null;
        const inputs = all.map((ep) => ({
          itemId: ep.Id,
          seasonNumber: ep.ParentIndexNumber ?? null,
          episodeNumber: ep.IndexNumber ?? null,
          title: ep.Name,
          mediaSourceId: null,
        }));
        const res = (await window.electronAPI.pickNextEpisode({
          episodes: inputs,
          seasonNumber: seasonNumber ?? null,
          episodeNumber: episodeNumber ?? null,
          direction,
        })) as {
          ok: boolean;
          data?: NextEpisodeChoice | null;
        };
        const next = res.ok ? res.data ?? null : null;
        if (!next) return null;
        return { ...next, provider: serverType, serverId };
      } catch {
        return null;
      }
    });

    // 挂载后若播放器正在播放本剧集，立即探测并同步上一集/下一集可用状态（防止从最近播放进入时按钮置灰）
    void (async () => {
      try {
        const res = (await window.electronAPI.getMediaContext?.()) as
          | { ok?: boolean; data?: { mediaId?: string; seasonNumber?: number | null; episodeNumber?: number | null } | null }
          | undefined;
        if (res?.data?.mediaId) {
          void syncEpisodeNav({
            mediaType: 'episode',
            mediaId: res.data.mediaId,
            seasonNumber: res.data.seasonNumber ?? null,
            episodeNumber: res.data.episodeNumber ?? null,
          });
        }
      } catch {
        // Best-effort sync; UI updates when next episode starts
      }
    })();

    return () => {
      setAutoNextProvider(null);
      void window.electronAPI.setEpisodeNav?.({ isEpisode: false });
    };
  }, [details, serverId, serverType, setAutoNextProvider]);

  // QYP2-034: series primary-button target. The episode snapshots come
  // from the server (UserData preferred, §12.1); the DECISION runs
  // main-side via the pure resolver — the renderer never copies the
  // algorithm. Re-resolution happens on window focus (play-back/eof).
  const [skipDialogOpen, setSkipDialogOpen] = useState(false);
  const skipTriggerRef = useRef<HTMLButtonElement | null>(null);
  const resolveResumeTarget = useCallback(async (): Promise<ResumeTarget | null> => {
    if (!details || details.Type !== 'Series' || !Number.isInteger(serverId)) return null;
    try {
      const all = await window.electronAPI.getItems(details.Id, {
        includeItemTypes: 'Episode',
        recursive: true,
      }, serverId) as Episode[];
      const inputs: ResumeEpisodeInput[] = all.map((ep) => ({
        itemId: ep.Id,
        seasonNumber: ep.ParentIndexNumber ?? null,
        episodeNumber: ep.IndexNumber ?? null,
        title: ep.Name,
        progress: {
          position: ep.UserData?.PlaybackPositionTicks ? ep.UserData.PlaybackPositionTicks / 10000000 : 0,
          duration: ep.RunTimeTicks ? ep.RunTimeTicks / 10000000 : 0,
          isFinished: ep.UserData?.Played === true,
          updatedAt: ep.UserData?.LastPlayedDate ? Date.parse(ep.UserData.LastPlayedDate) || 0 : 0,
        },
      }));
      // 传媒体类型：main 侧把本地历史合并进服务器快照（防御同步失败）
      const res = (await window.electronAPI.resolveSeriesResumeOfType(inputs, serverType === 'emby' ? 'emby' : 'jellyfin')) as {
        ok: boolean;
        data?: ResumeTarget | null;
      };
      return res.ok ? res.data ?? null : null;
    } catch {
      return null;
    }
  }, [details, serverId]);

  const getImageUrl = useCallback(
    (itemId: string, imageType: string, tag?: string) => {
      if (serverEntry) {
        const singleMap = new Map<number, ServerEntry>([[serverEntry.id, serverEntry]]);
        return buildImageUrl(singleMap, serverEntry.id, serverType, itemId, imageType, tag, 800, true);
      }
      if (!baseUrl) return undefined;
      const prefix = serverType === 'emby' ? '/emby' : '';
      const tagParam = tag ? `&tag=${tag}` : '';
      return `${baseUrl.replace(/\/+$/, '')}${prefix}/Items/${itemId}/Images/${imageType}?maxHeight=800&quality=90${tagParam}`;
    },
    [serverEntry, serverType, baseUrl]
  );

  useEffect(() => {
    if (!details?.Id || !window.electronAPI?.isFavorite) return;
    let cancelled = false;
    const targetId = makeFavoriteTargetId(serverType, serverId, details.Id);
    window.electronAPI
      .isFavorite(targetId)
      .then((res) => {
        if (!cancelled && res?.ok) {
          setIsFavorite(res.data.isFavorite);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [details?.Id, serverType, serverId]);

  const handleToggleFavorite = useCallback(async () => {
    if (!details || !window.electronAPI || favLoading) return;
    setFavLoading(true);
    try {
      const targetId = makeFavoriteTargetId(serverType, serverId, details.Id);
      const primary = resolveItemPrimaryImage(details);
      const imgUrl = primary ? getImageUrl(primary.itemId, 'Primary', primary.tag) : undefined;
      const favInput: FavoriteInput = {
        targetId,
        provider: serverType,
        serverId: Number.isInteger(serverId) ? serverId : undefined,
        itemId: details.Id,
        title: details.Name,
        imageUrl: imgUrl,
        itemType: details.Type,
        year: details.ProductionYear,
        rating: details.CommunityRating,
        seriesName: details.SeriesName,
        seasonNumber: details.ParentIndexNumber,
        episodeNumber: details.IndexNumber,
      };
      const res = await window.electronAPI.toggleFavorite(favInput);
      if (res.ok) {
        setIsFavorite(res.data.isFavorite);
        addToast(res.data.isFavorite ? '已加入收藏' : '已取消收藏', 'info');
      } else {
        addToast(`收藏操作失败: ${res.error.message}`, 'error');
      }
    } catch (e) {
      addToast(`收藏操作失败: ${(e as Error).message}`, 'error');
    } finally {
      setFavLoading(false);
    }
  }, [details, serverType, serverId, favLoading, getImageUrl, addToast]);

  if (loading) {
    return (
      <div>
        <div className="p-8 pb-0">
          <button
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors focus-ring rounded-md py-1"
          >
            <ChevronLeft size={16} />
            返回
          </button>
        </div>
        <DetailSkeleton />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen px-6 pt-5 pb-10">
        <button
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-xs font-medium bg-card text-foreground border border-border shadow-xs hover:bg-accent hover:border-border/80 px-2.5 py-1.5 mb-4 transition-colors focus-ring rounded-lg"
        >
          <ChevronLeft size={14} />
          返回
        </button>
        <div className="flex flex-col items-center justify-center min-h-[55vh] px-4 text-center" role="alert">
          <Film size={48} className="text-muted-foreground mb-4" />
          <h2 className="text-lg font-semibold mb-2">加载失败</h2>
          <p className="text-muted-foreground text-sm mb-6 max-w-md">{error}</p>
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate(-1)}
              className="px-4 py-2 bg-card border border-border text-foreground rounded-lg hover:bg-accent transition-colors focus-ring"
            >
              返回上一页
            </button>
            <button
              onClick={loadDetails}
              className="px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring"
            >
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!details) {
    return (
      <div className="p-8">
        <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-muted-foreground hover:text-foreground mb-4 focus-ring rounded">
          <ChevronLeft size={18} /> 返回
        </button>
        <p>无法加载详情</p>
      </div>
    );
  }

  const primaryTarget = resolveItemPrimaryImage(details);
  const posterUrl = primaryTarget
    ? getImageUrl(primaryTarget.itemId, 'Primary', primaryTarget.tag)
    : undefined;

  const typeBadge = TYPE_BADGE[details.Type];

  return (
    <div className="min-h-screen px-6 pt-5 pb-10">
      {/* Back button */}
      <button
        onClick={() => navigate(-1)}
        className="inline-flex items-center gap-1.5 text-xs font-medium bg-card text-foreground border border-border shadow-xs hover:bg-accent hover:border-border/80 px-2.5 py-1.5 mb-4 transition-colors focus-ring rounded-lg"
      >
        <ChevronLeft size={14} />
        返回
      </button>

      <div className="flex gap-6">
          {/* Poster */}
          <div className="flex-shrink-0 w-[170px] md:w-[200px]">
            <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-card border border-border">
              {typeBadge && (
                <div className="absolute top-2 left-2 z-10 flex items-center gap-1 px-2 py-1 bg-black/80 text-white text-[10px] font-medium rounded-md">
                  {typeBadge.icon}
                  {typeBadge.label}
                </div>
              )}
              {posterUrl ? (
                <img src={posterUrl} alt={details.Name} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <Film size={48} className="text-muted-foreground/30" />
                </div>
              )}
            </div>

            {details.Type !== 'Series' && versionRanking && versionRanking.ranked.length > 1 && (
              <div className="mt-4 bg-card border border-border rounded-lg p-2.5" data-testid="version-selector">
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <label htmlFor="detail-version-select" className="text-[11px] font-medium text-muted-foreground">
                    片源版本 ({versionRanking.ranked.length})
                  </label>
                  {selectedVersion?.badgeLabel && (
                    <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-medium">
                      {selectedVersion.badgeLabel}
                    </span>
                  )}
                </div>
                <select
                  id="detail-version-select"
                  aria-label="选择片源版本"
                  value={selectedVersion?.spec.id ?? ''}
                  onChange={(e) => setSelectedMediaSourceId(e.target.value)}
                  className="w-full bg-secondary text-foreground text-xs rounded-md px-2 py-1.5 border border-border focus-ring cursor-pointer"
                >
                  {versionRanking.ranked.map((v) => (
                    <option key={v.spec.id} value={v.spec.id}>
                      {v.isRecommended ? '[推荐] ' : ''}
                      {v.spec.name}
                    </option>
                  ))}
                </select>
                {selectedVersion && (
                  <p className="text-[10px] text-muted-foreground mt-1.5 leading-relaxed break-words">
                    {selectedVersion.spec.summary}
                  </p>
                )}
              </div>
            )}

            {details.Type !== 'BoxSet' && (
              <div className="mt-3 bg-card border border-border rounded-lg p-2.5">
                <label htmlFor="detail-quality-select" className="block text-[11px] font-medium text-muted-foreground mb-1.5">
                  清晰度 / 转码档位
                </label>
                <select
                  id="detail-quality-select"
                  aria-label="清晰度档位"
                  value={qualityPreset}
                  onChange={(e) => {
                    const next = e.target.value as QualityPresetId;
                    setQualityPreset(next);
                    if (
                      typeof window.electronAPI?.getMediaContext === 'function' &&
                      typeof window.electronAPI?.setPlaybackQuality === 'function'
                    ) {
                      void (async () => {
                        try {
                          const snap = await window.electronAPI.getMediaContext();
                          const sameMedia =
                            snap &&
                            (snap.mediaId === id ||
                              (details.Type === 'Series' && snap.seriesName === details.Name));
                          if (!sameMedia) return;
                          const res = await window.electronAPI.setPlaybackQuality(next);
                          if (res && !res.ok) {
                            addToast(res.error?.message || '切换清晰度失败', 'error');
                          } else {
                            addToast('正在切换播放清晰度...', 'info');
                          }
                        } catch {
                          // ignore
                        }
                      })();
                    }
                  }}
                  className="w-full bg-secondary text-foreground text-xs rounded-md px-2 py-1.5 border border-border focus-ring cursor-pointer"
                >
                  {QUALITY_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {details.Type === 'Series' ? (
              <div className="mt-4">
                <SeriesResumeButton
                  resolve={resolveResumeTarget}
                  isStarting={isStarting && startingMode === 'direct'}
                  onPlay={(target) =>
                    void handlePlay(
                      String(target.itemId),
                      undefined,
                      'direct',
                      // 明确传 0：start/next/replay 不吃该集旧位置（§12.2）
                      target.position > 0 ? Math.floor(target.position) : 0
                    )
                  }
                />
                {/* 手动切集（QYP3-068q）：自动连播只在整集播完时触发，这里随时可切 */}
                <EpisodeSwitchButtons />
              </div>
            ) : (
              <button
                onClick={() => handlePlay(undefined, selectedMediaSourceId)}
                disabled={isStarting}
                className="w-full mt-4 flex items-center justify-center gap-2 px-5 py-3 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring font-medium text-sm shadow-xs disabled:opacity-85 disabled:pointer-events-none"
              >
                {isStarting && startingMode === 'direct' ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    正在启动播放…
                  </>
                ) : (
                  <>
                    <Play size={16} fill="currentColor" />
                    立即播放
                  </>
                )}
              </button>
            )}
            <button
              onClick={() => {
                const s = usePlayerStore.getState();
                handlePlay(undefined, selectedMediaSourceId, 'transcode', s.isPlaying && s.currentTime > 5 ? Math.floor(s.currentTime) : undefined);
              }}
              disabled={isStarting}
              className="w-full mt-2 flex items-center justify-center gap-1.5 px-3 py-2 bg-card text-foreground font-medium border border-border shadow-xs rounded-lg hover:bg-accent hover:border-border/80 transition-colors text-xs focus-ring disabled:opacity-75 disabled:pointer-events-none"
              title="服务端解码转码，客户端压力小（8Mbps h264）"
            >
              {isStarting && startingMode === 'transcode' ? (
                <>
                  <Loader2 size={13} className="animate-spin text-primary" />
                  正在准备转码…
                </>
              ) : (
                '服务端转码播放'
              )}
            </button>
            <p className="text-[10px] text-foreground/80 mt-1.5 leading-relaxed font-medium">
              默认客户端直连解码，画质无损；如遇卡顿可选择服务端转码。
            </p>
            {/* 剧集自定义片头/片尾：弹窗配置，不占详情页版面 */}
            {details.Type === 'Series' && Number.isInteger(serverId) && (
              <SkipOverrideTrigger onClick={() => setSkipDialogOpen(true)} returnFocusRef={skipTriggerRef} />
            )}
            {Number.isInteger(serverId) && (
              <ExternalCastActions
                mediaRef={{
                  provider: serverType === 'jellyfin' ? 'jellyfin' : 'emby',
                  serverId,
                  itemId: details.Id,
                }}
                title={details.Name}
                mediaSourceId={selectedMediaSourceId}
              />
            )}
            {Number.isInteger(serverId) && details.Type !== 'Series' && (
              <button
                type="button"
                onClick={async () => {
                  const res = (await window.electronAPI.enqueueDownloads?.([
                    {
                      ref: {
                        provider: serverType === 'jellyfin' ? 'jellyfin' : 'emby',
                        serverId,
                        itemId: details.Id,
                      },
                      title: details.Name,
                      seriesId: details.SeriesId,
                      seriesName: details.SeriesName,
                      seasonNumber: details.ParentIndexNumber,
                      episodeNumber: details.IndexNumber,
                      mediaSourceId: selectedMediaSourceId,
                    },
                  ])) as { ok?: boolean; data?: { enqueued?: unknown[] }; error?: { message: string } };
                  if (res?.ok) {
                    addToast(
                      (res.data?.enqueued?.length ?? 0) > 0
                        ? `已加入离线下载队列：${details.Name}`
                        : `${details.Name} 已在缓存队列或已缓存`,
                      'success'
                    );
                  } else {
                    addToast(res?.error?.message ?? '加入离线队列失败', 'error');
                  }
                }}
                className="w-full mt-2 flex items-center justify-center gap-1.5 px-3 py-2 bg-card text-foreground font-medium border border-border shadow-xs rounded-lg hover:bg-accent text-xs focus-ring"
              >
                <Download size={13} />
                离线缓存
              </button>
            )}
          </div>

          {/* Info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="text-3xl font-bold tracking-tight">{details.Name}</h1>
                {details.OriginalTitle && details.OriginalTitle !== details.Name && (
                  <p className="text-muted-foreground mt-1">{details.OriginalTitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleToggleFavorite()}
                disabled={favLoading}
                className={`flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors duration-150 shadow-xs focus-ring ${
                  isFavorite
                    ? 'bg-rose-50 text-rose-600 border-rose-200 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-900'
                    : 'bg-card text-foreground border-border hover:bg-accent hover:text-foreground'
                }`}
                title={isFavorite ? '取消收藏' : '加入收藏'}
                aria-label={isFavorite ? '取消收藏' : '加入收藏'}
              >
                <Heart
                  size={14}
                  className={isFavorite ? 'fill-rose-500 text-rose-500' : 'text-muted-foreground'}
                />
                <span>{isFavorite ? '已收藏' : '收藏'}</span>
              </button>
            </div>

            {/* Meta */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 text-sm">
              {details.ProductionYear && (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <Calendar size={14} /> {details.ProductionYear}
                </span>
              )}
              {details.OfficialRating && (
                <span className="px-1.5 py-0.5 border border-border rounded text-xs text-muted-foreground">
                  {details.OfficialRating}
                </span>
              )}
              {details.CommunityRating !== undefined && (
                <span className="flex items-center gap-1 text-yellow-500">
                  <Star size={14} fill="currentColor" /> {details.CommunityRating.toFixed(1)}
                </span>
              )}
              {details.RunTimeTicks && (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <Clock size={14} /> {formatRuntime(details.RunTimeTicks)}
                </span>
              )}
            </div>

            {/* Overview */}
            <DoubanInsightBadge title={details.Name} year={details.ProductionYear} />
            {details.Overview && (
              <p className="text-muted-foreground leading-relaxed mt-6 text-sm max-w-2xl">{details.Overview}</p>
            )}

            {/* Last position: honest resume wording; finished ≠ 继续播放 */}
            {(details.Type === 'Movie' || details.Type === 'Episode') && (
              <ProgressSummary
                mediaType={serverType}
                mediaId={details.Id}
                durationHint={details.RunTimeTicks ? details.RunTimeTicks / 10000000 : undefined}
              />
            )}

            {/* Technical info: probe 中/失败/离线独立状态，永不阻塞播放。
                Rendered only when the request matches the shown item, so a
                stale request can never mount (and never double-probe). */}
            {(details.Type === 'Movie' || details.Type === 'Episode') &&
              probeRequest?.ref.itemId === details.Id && (
                <MediaInfoPanel
                  key={details.Id}
                  request={probeRequest}
                  onProbe={runProbe}
                  outcome={probeOutcome}
                  phase={probePhase}
                />
              )}

            {(details.Type === 'Movie' || details.Type === 'Episode') && (
              <>
                <OnlineSubtitlePanel
                  serverType={serverType}
                  serverId={serverId}
                  itemId={details.Id}
                />
                <BookmarkPanel
                  mediaType={serverType}
                  mediaId={details.Id}
                  serverId={serverId}
                  onPlayAt={(pos) => void handlePlay(details.Id, selectedMediaSourceId, undefined, pos)}
                />
              </>
            )}

            {/* Cast */}
            {details.People && details.People.length > 0 && (
              <div className="mt-8">
                <h2 className="text-base font-semibold mb-3 flex items-center gap-1.5 text-foreground">
                  <Users size={14} className="text-muted-foreground" />
                  演职员
                </h2>
                <div className="flex flex-wrap gap-3">
                  {details.People.slice(0, 12).map((person) => {
                    const avatarUrl =
                      person.Id && !brokenAvatarIds[person.Id]
                        ? getImageUrl(person.Id, 'Primary', person.PrimaryImageTag)
                        : undefined;
                    const key = person.Id ? `${person.Id}:${person.Name}` : person.Name;
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={!person.Id}
                        onClick={() => {
                          if (person.Id) setSelectedActor(person);
                        }}
                        className="flex-shrink-0 text-center w-16 rounded-lg p-1 hover:bg-accent/70 transition-colors focus-ring disabled:cursor-default disabled:hover:bg-transparent"
                        aria-label={person.Id ? `查看 ${person.Name} 的参演作品` : person.Name}
                      >
                        <div className="w-12 h-12 rounded-full bg-muted mx-auto mb-1.5 overflow-hidden flex items-center justify-center text-xs font-bold text-muted-foreground border border-border/60">
                          {avatarUrl ? (
                            <img
                              src={avatarUrl}
                              alt={person.Name}
                              loading="lazy"
                              onError={() => {
                                if (person.Id) {
                                  setBrokenAvatarIds((prev) => ({ ...prev, [person.Id!]: true }));
                                }
                              }}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            person.Name.charAt(0)
                          )}
                        </div>
                        <p className="text-[11px] leading-tight truncate">{person.Name}</p>
                        <p className="text-[10px] text-muted-foreground truncate">{person.Role || person.Type}</p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Seasons */}
            {details.Type === 'Series' && seasons.length > 0 && (
              <div className="mt-8">
                <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                  <h2 className="text-base font-semibold text-foreground">季与集</h2>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEpisodeSortOrder((v) => (v === 'asc' ? 'desc' : 'asc'))}
                      aria-label={episodeSortOrder === 'asc' ? '切换为倒序' : '切换为正序'}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
                    >
                      <ArrowUpDown size={12} />
                      {episodeSortOrder === 'asc' ? '正序' : '倒序'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEpisodeViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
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
                              seriesId: details.Id,
                              seriesName: details.Name,
                              seasonNumber: ep.ParentIndexNumber ?? selectedSeason,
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
                <div className="flex flex-wrap gap-2 mb-4">
                  {seasons.map((season) => (
                    <button
                      key={season.Id}
                      onClick={() => handleSeasonChange(season.IndexNumber, season.Id)}
                      className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors focus-ring shadow-xs ${
                        selectedSeason === season.IndexNumber
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-card border border-border hover:border-primary/40 text-foreground/90 hover:text-foreground hover:bg-accent'
                      }`}
                    >
                      第 {season.IndexNumber} 季
                    </button>
                  ))}
                </div>

                <EpisodeGrid
                  episodes={episodeSortOrder === 'desc' ? [...episodes].reverse() : episodes}
                  viewMode={episodeViewMode}
                  getImageUrl={getImageUrl}
                  startingId={isStarting ? startingTargetId : undefined}
                  onPlay={(ep) => {
                    handlePlay(ep.Id);
                  }}
                  onPlayFromStart={(ep) => {
                    // 从头播放：显式 0 起播，不清除历史（§12.1）
                    handlePlay(ep.Id, undefined, 'direct', 0);
                  }}
                />
              </div>
            )}

            {/* BoxSet children */}
            {details.Type === 'BoxSet' && (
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
                          onClick={() => navigate(`/detail/${serverType}/${serverId}/${child.Id}`)}
                          onPlay={() => navigate(`/detail/${serverType}/${serverId}/${child.Id}`)}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Similar items */}
            {(details.Type === 'Movie' || details.Type === 'Series') && similarItems.length > 0 && (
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
                        onClick={() => navigate(`/detail/${serverType}/${serverId}/${sim.Id}`)}
                        onPlay={() => navigate(`/detail/${serverType}/${serverId}/${sim.Id}`)}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

      <ActorFilmographyDialog
        open={selectedActor !== null}
        actor={selectedActor}
        serverType={serverType}
        serverId={serverId}
        getImageUrl={getImageUrl}
        onClose={() => setSelectedActor(null)}
      />

      {/* 剧集自定义片头/片尾弹窗 */}
      {details.Type === 'Series' && Number.isInteger(serverId) && (
        <SkipOverrideDialog
          open={skipDialogOpen}
          onClose={() => setSkipDialogOpen(false)}
          serverType={serverType}
          serverId={serverId}
          itemId={details.Id}
          seriesName={details.Name}
          returnFocusRef={skipTriggerRef}
        />
      )}
    </div>
  );
}
