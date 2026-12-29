import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Star, Calendar, Clock, ChevronLeft, Film, Users, Clapperboard, Tv, Heart, Layers } from 'lucide-react';
import {
  normalizeVersionPreference,
  rankMediaVersions,
  type MediaSourceLike,
  type VersionPreference,
} from '../../../shared/media-version';
import { type QualityPresetId } from '../../../shared/quality-presets';
import { defaultHwdecForPlatform, resolveEffectiveHwdec } from '../../../shared/video-playback-prefs';
import { readSetting } from '../../utils/read-setting';
import ActorFilmographyDialog, { type ActorSummary } from './ActorFilmographyDialog';
import OnlineSubtitlePanel from './OnlineSubtitlePanel';
import BookmarkPanel from './BookmarkPanel';
import type { ResumeEpisodeInput, ResumeTarget } from '../../../shared/types/playback';
import { useAutoNextStore, type NextEpisodeChoice } from '../../stores/auto-next-store';
import { syncEpisodeNav } from '../../utils/play-episode';
import DetailSkeleton from '../../components/Skeleton/DetailSkeleton';
import MediaInfoPanel, { type ProbePhase } from './MediaInfoPanel';
import SkipOverrideDialog from './SkipOverrideDialog';
import ProgressSummary from './ProgressSummary';
import DetailLeftColumn from './DetailLeftColumn';
import DetailSeasonsSection, { type SeasonItem } from './DetailSeasonsSection';
import type { MediaProbeOutcome, ProbeItemInput } from '../../../shared/types/media-info';
import { makeFavoriteTargetId, type FavoriteInput } from '../../../shared/types';
import { useToastStore } from '../../stores/toast-store';
import { buildImageUrl, getServerMap, resolveItemPrimaryImage, type ServerEntry } from '../../utils/server-images';
import { useStartingPlaybackStore } from '../../stores/starting-playback-store';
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

type Season = SeasonItem;

export interface Episode {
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
  /** Server-side watch state (§12.1: server UserData preferred). */
  UserData?: { PlaybackPositionTicks?: number; Played?: boolean; LastPlayedDate?: string };
}

const RECENT_PROGRESS_TTL_MS = 60_000;

interface RecentEpisodeProgress {
  positionTicks: number;
  played: boolean;
  updatedAtMs: number;
}

function mergeEpisodeProgress(
  list: Episode[],
  recentMap: Map<string, RecentEpisodeProgress>
): Episode[] {
  const now = Date.now();
  for (const [k, v] of recentMap.entries()) {
    if (now - v.updatedAtMs > RECENT_PROGRESS_TTL_MS) {
      recentMap.delete(k);
    }
  }
  if (recentMap.size === 0 || list.length === 0) return list;
  let changed = false;
  const next = list.map((ep) => {
    const recent = recentMap.get(ep.Id);
    if (!recent) return ep;
    const serverUpdatedMs = ep.UserData?.LastPlayedDate ? Date.parse(ep.UserData.LastPlayedDate) || 0 : 0;
    const serverAlreadyReflects =
      ep.UserData?.Played === true && recent.played
        ? true
        : !recent.played &&
          typeof ep.UserData?.PlaybackPositionTicks === 'number' &&
          Math.abs(ep.UserData.PlaybackPositionTicks - recent.positionTicks) < 10_000_000 &&
          serverUpdatedMs >= recent.updatedAtMs;
    if (serverAlreadyReflects || (serverUpdatedMs > recent.updatedAtMs && ep.UserData?.Played === true)) {
      return ep;
    }
    changed = true;
    return {
      ...ep,
      UserData: {
        ...ep.UserData,
        PlaybackPositionTicks: recent.played ? (ep.RunTimeTicks ?? recent.positionTicks) : recent.positionTicks,
        Played: recent.played || ep.UserData?.Played === true,
        LastPlayedDate: new Date(recent.updatedAtMs).toISOString(),
      },
    };
  });
  return changed ? next : list;
}

const DERIVED_SEASON_PREFIX = '__derived_season__:';

function sortSeasons(list: Season[]): Season[] {
  return [...list].sort((a, b) => {
    const ai = typeof a.IndexNumber === 'number' ? a.IndexNumber : Number.MAX_SAFE_INTEGER;
    const bi = typeof b.IndexNumber === 'number' ? b.IndexNumber : Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    return (a.Name ?? '').localeCompare(b.Name ?? '', 'zh-Hans-CN');
  });
}

function sortEpisodesAsc(list: Episode[]): Episode[] {
  return [...list].sort((a, b) => {
    const as = typeof a.ParentIndexNumber === 'number' ? a.ParentIndexNumber : 0;
    const bs = typeof b.ParentIndexNumber === 'number' ? b.ParentIndexNumber : 0;
    if (as !== bs) return as - bs;
    const ae = typeof a.IndexNumber === 'number' ? a.IndexNumber : Number.MAX_SAFE_INTEGER;
    const be = typeof b.IndexNumber === 'number' ? b.IndexNumber : Number.MAX_SAFE_INTEGER;
    if (ae !== be) return ae - be;
    return (a.Name ?? '').localeCompare(b.Name ?? '', 'zh-Hans-CN');
  });
}

function pickInitialSeason(seasonList: Season[], item: ItemDetails): Season | undefined {
  if (seasonList.length === 0) return undefined;
  if (item.Type === 'Episode' && item.ParentIndexNumber !== undefined) {
    const matched = seasonList.find((s) => s.IndexNumber === item.ParentIndexNumber);
    if (matched) return matched;
  }
  if (item.Type === 'Season') {
    const matched = seasonList.find((s) => s.Id === item.Id);
    if (matched) return matched;
  }
  return seasonList[0];
}

function deriveSeasonsFromEpisodes(seriesId: string, allEpisodes: Episode[]): Season[] {
  const nums = new Set<number>();
  for (const ep of allEpisodes) {
    if (typeof ep.ParentIndexNumber === 'number' && Number.isFinite(ep.ParentIndexNumber)) {
      nums.add(ep.ParentIndexNumber);
    }
  }
  if (nums.size === 0) return [];
  return Array.from(nums)
    .sort((a, b) => a - b)
    .map((num) => ({
      Id: `${DERIVED_SEASON_PREFIX}${num}`,
      Name: num === 0 ? '特别篇' : `第 ${num} 季`,
      IndexNumber: num,
      SeriesId: seriesId,
    }));
}

function filterEpisodesForSeason(
  allEpisodes: Episode[],
  seasonId: string,
  seasonNumber?: number
): Episode[] {
  if (seasonId.startsWith(DERIVED_SEASON_PREFIX)) {
    return seasonNumber === undefined
      ? allEpisodes
      : allEpisodes.filter((ep) => ep.ParentIndexNumber === seasonNumber);
  }
  return allEpisodes.filter(
    (ep) =>
      (ep.SeasonId && ep.SeasonId === seasonId) ||
      (seasonNumber !== undefined && ep.ParentIndexNumber === seasonNumber)
  );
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
  const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(null);
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [progressRefreshTick, setProgressRefreshTick] = useState(0);
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'asc' | 'desc'>('desc');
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
  const [hwdec, setHwdec] = useState<string>(() =>
    defaultHwdecForPlatform(typeof window !== 'undefined' ? window.electronAPI?.platform : undefined)
  );
  const [selectedMediaSourceId, setSelectedMediaSourceId] = useState<string | undefined>(undefined);
  const [qualityPreset, setQualityPreset] = useState<QualityPresetId>('direct');
  // Latest request for staleness checks: an old probe resolving after the
  // item changed must never paint its outcome on the new item.
  const probeRequestRef = useRef<ProbeItemInput | null>(null);
  const detailReqIdRef = useRef(0);
  const episodesReqIdRef = useRef(0);
  const seriesEpisodesCacheRef = useRef<{ key: string; promise: Promise<Episode[]> } | null>(null);
  const recentProgressRef = useRef<Map<string, RecentEpisodeProgress>>(new Map());
  const hasLaunchedPlaybackRef = useRef(false);
  const lastProgressRefreshAtRef = useRef(0);
  const resumeResolvedOnceRef = useRef(false);
  const seasonsRef = useRef<Season[]>([]);
  const selectedSeasonIdRef = useRef<string | null>(null);
  seasonsRef.current = seasons;
  selectedSeasonIdRef.current = selectedSeasonId;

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
        setHwdec(resolveEffectiveHwdec(hw, window.electronAPI?.platform));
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

  const serverType = type || 'jellyfin';
  const serverId = Number(serverIdParam);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [serverEntry, setServerEntry] = useState<ServerEntry | null>(null);

  const fetchSeriesEpisodes = useCallback(
    (seriesId: string, force = false): Promise<Episode[]> => {
      const cacheKey = `${serverId}:${seriesId}`;
      const existing = seriesEpisodesCacheRef.current;
      if (!force && existing && existing.key === cacheKey) {
        return existing.promise;
      }
      const promise = (
        window.electronAPI.getItems(
          seriesId,
          {
            includeItemTypes: 'Episode',
            recursive: true,
            seriesId,
          },
          Number.isInteger(serverId) ? serverId : undefined
        ) as Promise<Episode[]>
      )
        .then((items) => (Array.isArray(items) ? items : []))
        .catch((err) => {
          if (seriesEpisodesCacheRef.current?.key === cacheKey) {
            seriesEpisodesCacheRef.current = null;
          }
          throw err;
        });
      seriesEpisodesCacheRef.current = { key: cacheKey, promise };
      return promise;
    },
    [serverId]
  );

  const loadEpisodes = useCallback(
    async (
      seasonId: string,
      ownerSeriesId?: string,
      seasonNumber?: number,
      seasonCount = 1,
      options?: { silent?: boolean }
    ) => {
      const epReqId = ++episodesReqIdRef.current;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setEpisodesLoading(true);
      }
      try {
        let list: Episode[] = [];
        if (seasonId.startsWith(DERIVED_SEASON_PREFIX) && ownerSeriesId) {
          const all = await fetchSeriesEpisodes(ownerSeriesId, silent);
          list = filterEpisodesForSeason(all, seasonId, seasonNumber);
        } else {
          const items = await window.electronAPI.getItems(
            seasonId,
            {
              includeItemTypes: 'Episode',
              recursive: true,
              ...(ownerSeriesId ? { seriesId: ownerSeriesId, seasonId } : {}),
              ...(seasonNumber !== undefined ? { seasonNumber } : {}),
            },
            Number.isInteger(serverId) ? serverId : undefined
          );
          list = Array.isArray(items) ? (items as Episode[]) : [];
          if (list.length === 0 && ownerSeriesId) {
            const all = await fetchSeriesEpisodes(ownerSeriesId, silent);
            const filtered = filterEpisodesForSeason(all, seasonId, seasonNumber);
            list = filtered.length > 0 ? filtered : seasonCount === 1 ? all : [];
          }
        }
        if (epReqId !== episodesReqIdRef.current) return;
        setEpisodes(mergeEpisodeProgress(sortEpisodesAsc(list), recentProgressRef.current));
      } catch {
        if (epReqId === episodesReqIdRef.current && !silent) setEpisodes([]);
      } finally {
        if (epReqId === episodesReqIdRef.current && !silent) setEpisodesLoading(false);
      }
    },
    [serverId, fetchSeriesEpisodes]
  );

  const loadDetails = useCallback(async () => {
    const reqId = ++detailReqIdRef.current;
    episodesReqIdRef.current += 1;
    seriesEpisodesCacheRef.current = null;
    hasLaunchedPlaybackRef.current = false;
    resumeResolvedOnceRef.current = false;
    if (!id) {
      setDetails(null);
      setSeasons([]);
      setEpisodes([]);
      setSelectedSeasonId(null);
      setEpisodesLoading(false);
      setError('缺少媒体标识，无法加载详情');
      setLoading(false);
      return;
    }
    setSeasons([]);
    setEpisodes([]);
    setSelectedSeasonId(null);
    setEpisodesLoading(false);
    setLoading(true);
    setError(null);
    try {
      // Resolve the owning server's baseUrl by exact serverId first (single-server fallback)
      const serverMap = await getServerMap();
      if (reqId !== detailReqIdRef.current) return;
      const exactServerMissing =
        Number.isInteger(serverId) && serverId > 0 && serverMap.size > 0 && !serverMap.has(serverId);
      const server =
        (Number.isInteger(serverId) ? serverMap.get(serverId) : undefined) ??
        Array.from(serverMap.values()).find((s) => s.type === serverType);
      setBaseUrl(server?.base_url ?? null);
      setServerEntry(server ?? null);

      const data = await window.electronAPI.getItemDetails(id, Number.isInteger(serverId) ? serverId : undefined);
      if (reqId !== detailReqIdRef.current) return;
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
          if (reqId !== detailReqIdRef.current) return;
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
          if (reqId !== detailReqIdRef.current) return;
          setBoxSetItems(Array.isArray(children) ? children : []);
        } catch {
          if (reqId === detailReqIdRef.current) setBoxSetItems([]);
        }
      } else if (seriesId) {
        const items = await window.electronAPI.getItems(seriesId, {
          includeItemTypes: 'Season',
          recursive: true,
        }, Number.isInteger(serverId) ? serverId : undefined);
        if (reqId !== detailReqIdRef.current) return;
        const seasonList = sortSeasons(Array.isArray(items) ? (items as Season[]) : []);
        if (seasonList.length > 0) {
          setSeasons(seasonList);
          const targetSeason = pickInitialSeason(seasonList, item) ?? seasonList[0];
          setSelectedSeasonId(targetSeason.Id);
          void loadEpisodes(targetSeason.Id, seriesId, targetSeason.IndexNumber, seasonList.length);
        } else {
          setEpisodesLoading(true);
          try {
            const all = sortEpisodesAsc(await fetchSeriesEpisodes(seriesId));
            if (reqId !== detailReqIdRef.current) return;
            if (all.length > 0) {
              const derived = deriveSeasonsFromEpisodes(seriesId, all);
              if (derived.length > 0) {
                setSeasons(derived);
                const targetSeason = pickInitialSeason(derived, item) ?? derived[0];
                setSelectedSeasonId(targetSeason.Id);
                setEpisodes(filterEpisodesForSeason(all, targetSeason.Id, targetSeason.IndexNumber));
              } else {
                setSeasons([]);
                setSelectedSeasonId(null);
                setEpisodes(all);
              }
            } else {
              setSeasons([]);
              setSelectedSeasonId(null);
              setEpisodes([]);
            }
          } catch {
            if (reqId === detailReqIdRef.current) {
              setSeasons([]);
              setSelectedSeasonId(null);
              setEpisodes([]);
            }
          } finally {
            if (reqId === detailReqIdRef.current) setEpisodesLoading(false);
          }
        }
      }

      if (
        (displayItem.Type === 'Movie' || displayItem.Type === 'Series') &&
        typeof window.electronAPI?.getSimilarItems === 'function'
      ) {
        window.electronAPI
          .getSimilarItems(displayItem.Id, Number.isInteger(serverId) ? serverId : undefined, 12)
          .then((sim) => {
            if (reqId !== detailReqIdRef.current) return;
            setSimilarItems(Array.isArray(sim) ? (sim as RelatedCardItem[]) : []);
          })
          .catch(() => {
            if (reqId === detailReqIdRef.current) setSimilarItems([]);
          });
      }
    } catch (err) {
      if (reqId !== detailReqIdRef.current) return;
      const msg = err instanceof Error ? err.message : '未知错误';
      setError(msg);
      addToast(`加载详情失败: ${msg}`, 'error');
    } finally {
      if (reqId === detailReqIdRef.current) setLoading(false);
    }
  }, [id, serverId, serverType, addToast, loadEpisodes, fetchSeriesEpisodes]);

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
      hasLaunchedPlaybackRef.current = true;
      void syncEpisodeNav({
        mediaType: resolved.mediaContext.mediaType,
        mediaId: resolved.mediaContext.mediaId,
        seriesName: resolved.mediaContext.seriesName ?? (details?.Type === 'Series' ? details.Name : null),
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

  const handleSeasonChange = useCallback(
    (seasonId: string, seasonNumber?: number) => {
      setSelectedSeasonId(seasonId);
      const ownerSeriesId = details?.Type === 'Series' ? details.Id : details?.SeriesId;
      void loadEpisodes(seasonId, ownerSeriesId, seasonNumber, seasons.length);
    },
    [details?.Id, details?.SeriesId, details?.Type, loadEpisodes, seasons.length]
  );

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
        const all = await fetchSeriesEpisodes(details.Id);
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

    // 挂载后若播放器正在播放本剧集，立即探测并同步上一集/下一集可用状态（避免跨剧误覆写）
    void (async () => {
      try {
        const res = (await window.electronAPI.getMediaContext?.()) as
          | {
              ok?: boolean;
              data?: {
                mediaType?: string;
                mediaId?: string;
                seriesName?: string | null;
                seasonNumber?: number | null;
                episodeNumber?: number | null;
              } | null;
            }
          | undefined;
        const snap = res?.data;
        if (
          snap?.mediaId &&
          details.Name &&
          snap.seriesName === details.Name &&
          (snap.mediaType === 'episode' || snap.episodeNumber != null || Boolean(snap.seriesName))
        ) {
          void syncEpisodeNav({
            mediaType: snap.mediaType ?? 'episode',
            mediaId: snap.mediaId,
            seriesName: snap.seriesName ?? null,
            seasonNumber: snap.seasonNumber ?? null,
            episodeNumber: snap.episodeNumber ?? null,
          });
        }
      } catch {
        // Best-effort sync; UI updates when next episode starts
      }
    })();

    return () => {
      setAutoNextProvider(null);
    };
  }, [details, serverId, serverType, setAutoNextProvider, fetchSeriesEpisodes]);

  const refreshDetailProgress = useCallback(
    (payload?: {
      mediaType: string;
      mediaId: string;
      position: number;
      duration?: number;
      isFinished: boolean;
      serverId?: number;
    }) => {
      if (payload) {
        if (payload.mediaType !== serverType) return;
        if (payload.serverId !== undefined && Number.isInteger(serverId) && payload.serverId !== serverId) {
          return;
        }
        recentProgressRef.current.set(payload.mediaId, {
          positionTicks: Math.max(0, Math.floor(payload.position * 10_000_000)),
          played: Boolean(payload.isFinished),
          updatedAtMs: Date.now(),
        });
        setEpisodes((prev) => mergeEpisodeProgress(prev, recentProgressRef.current));
      }

      seriesEpisodesCacheRef.current = null;
      lastProgressRefreshAtRef.current = Date.now();
      setProgressRefreshTick((n) => n + 1);

      const ownerSeriesId = details?.Type === 'Series' ? details.Id : details?.SeriesId;
      if (!ownerSeriesId) return;

      const curSeasonId = selectedSeasonIdRef.current;
      const curSeasons = seasonsRef.current;
      if (curSeasons.length > 0 && curSeasonId) {
        const curSeason = curSeasons.find((s) => s.Id === curSeasonId);
        void loadEpisodes(curSeasonId, ownerSeriesId, curSeason?.IndexNumber, curSeasons.length, {
          silent: true,
        });
      } else {
        void fetchSeriesEpisodes(ownerSeriesId, true)
          .then((all) => {
            setEpisodes(mergeEpisodeProgress(sortEpisodesAsc(all), recentProgressRef.current));
          })
          .catch(() => undefined);
      }
    },
    [details?.Id, details?.SeriesId, details?.Type, fetchSeriesEpisodes, loadEpisodes, serverId, serverType]
  );

  useEffect(() => {
    const unsubProgress = window.electronAPI?.onProgressUpdated?.((payload) => {
      refreshDetailProgress(payload);
    });
    const onFocus = () => {
      seriesEpisodesCacheRef.current = null;
      if (!hasLaunchedPlaybackRef.current) return;
      if (Date.now() - lastProgressRefreshAtRef.current < 400) return;
      refreshDetailProgress();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubProgress?.();
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshDetailProgress]);

  // QYP2-034: series primary-button target. The episode snapshots come
  // from the server (UserData preferred, §12.1); the DECISION runs
  // main-side via the pure resolver — the renderer never copies the
  // algorithm. Re-resolution happens on window focus / progress update.
  const [skipDialogOpen, setSkipDialogOpen] = useState(false);
  const skipTriggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    resumeResolvedOnceRef.current = false;
  }, [details?.Id]);
  const resolveResumeTarget = useCallback(async (): Promise<ResumeTarget | null> => {
    if (!details || details.Type !== 'Series' || !Number.isInteger(serverId)) return null;
    try {
      const force = resumeResolvedOnceRef.current;
      resumeResolvedOnceRef.current = true;
      const all = mergeEpisodeProgress(
        await fetchSeriesEpisodes(details.Id, force),
        recentProgressRef.current
      );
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
  }, [details, fetchSeriesEpisodes, serverId, serverType]);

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
          <DetailLeftColumn
            itemId={details.Id}
            title={details.Name}
            itemType={details.Type}
            seriesId={details.SeriesId}
            seriesName={details.SeriesName}
            seasonNumber={details.ParentIndexNumber}
            episodeNumber={details.IndexNumber}
            posterUrl={posterUrl}
            typeBadge={typeBadge}
            versionRanking={versionRanking}
            selectedMediaSourceId={selectedMediaSourceId}
            onSelectMediaSourceId={setSelectedMediaSourceId}
            qualityPreset={qualityPreset}
            onChangeQualityPreset={setQualityPreset}
            serverType={serverType}
            serverId={serverId}
            isStarting={isStarting}
            startingMode={startingMode}
            resolveResumeTarget={resolveResumeTarget}
            resumeRefreshTrigger={progressRefreshTick}
            onPlay={handlePlay}
            onOpenSkipDialog={() => setSkipDialogOpen(true)}
            skipTriggerRef={skipTriggerRef}
          />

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
                refreshTrigger={progressRefreshTick}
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

            <DetailSeasonsSection
              seriesId={details.Id}
              seriesName={details.Name}
              itemType={details.Type}
              seasons={seasons}
              episodes={episodes}
              selectedSeasonId={selectedSeasonId}
              selectedSeasonNumber={seasons.find((s) => s.Id === selectedSeasonId)?.IndexNumber}
              episodesLoading={episodesLoading}
              episodeSortOrder={episodeSortOrder}
              onToggleSortOrder={() => setEpisodeSortOrder((v) => (v === 'asc' ? 'desc' : 'asc'))}
              episodeViewMode={episodeViewMode}
              onToggleViewMode={() => setEpisodeViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
              onSeasonChange={handleSeasonChange}
              serverType={serverType}
              serverId={serverId}
              getImageUrl={getImageUrl}
              startingTargetId={isStarting ? startingTargetId : undefined}
              onPlayEpisode={(ep, pos) =>
                void handlePlay(ep.Id, undefined, pos === 0 ? 'direct' : undefined, pos)
              }
              boxSetItems={boxSetItems}
              similarItems={similarItems}
              onNavigateItem={(targetId) => navigate(`/detail/${serverType}/${serverId}/${targetId}`)}
            />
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
