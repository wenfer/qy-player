import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { useParams, useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, Loader2, Film, AlertCircle, Search, CheckSquare } from 'lucide-react';
import PosterSkeleton from '../../components/Skeleton/PosterSkeleton';
import CardContextMenu from '../../components/CardContextMenu';
import BatchBar from './BatchBar';
import { getServerMap, buildItemImageUrl } from '../../utils/server-images';
import { useToastStore } from '../../stores/toast-store';
import { usePlayItem } from '../../hooks/use-play-item';
import type { MediaItem } from '../../components/HorizontalRow';
import type { CatalogItemSummary, PlaybackResolution } from '../../../shared/types/catalog';
import { makeFavoriteTargetId } from '../../../shared/types';
import type { VideoPlaylistSummary, VideoPlaylistItemInput } from '../../../shared/types/video-playlist';
import { getCachedLibraryItems, setCachedLibraryItems } from '../../utils/media-cache';
import { readSetting } from '../../utils/read-setting';
import type { MediaSourceLike } from '../../../shared/media-version';
import {
  DEFAULT_LIBRARY_FILTERS,
  buildCatalogFilterParams,
  buildOnlineFilterParams,
  countActiveLibraryFilters,
  extractBadgeSpecsFromSources,
  filterOnlineItemsFallback,
  normalizeGridDensity,
  normalizeViewMode,
  type LibraryFilterState,
  type LibraryGridDensity,
  type LibraryViewMode,
} from '../../../shared/library-filter';
import LibraryToolbar from './LibraryToolbar';
import { LibraryCardViews } from './LibraryCardViews';
import CatalogDetailView from '../Detail/CatalogDetailView';

const PAGE_SIZE = 60;

interface RawItem {
  Id: string;
  Name?: string;
  Type: string;
  ProductionYear?: number;
  CommunityRating?: number;
  ImageTags?: { Primary?: string; Thumb?: string; Backdrop?: string };
  PrimaryImageItemId?: string;
  PrimaryImageTag?: string;
  BackdropImageTags?: string[];
  MediaSources?: MediaSourceLike[];
  UserData?: { Played?: boolean; PlaybackPositionTicks?: number };
}

interface ResolvedPlayback {
  ok: boolean;
  data?: PlaybackResolution;
  error?: { message: string };
}

function itemSourceIdOf(item: MediaItem): number | undefined {
  if (item.catalogRef && 'sourceId' in item.catalogRef) return item.catalogRef.sourceId;
  return item.serverId;
}

export default function LibraryBrowse() {
  const { serverId, viewId, sourceId: sourceIdParam, itemId: itemParam } = useParams<{
    serverId: string;
    viewId: string;
    sourceId: string;
    itemId: string;
  }>();
  const location = useLocation();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const handleItemPlay = usePlayItem();

  const isCatalog = sourceIdParam !== undefined;
  const catalogSourceId = isCatalog ? Number(sourceIdParam) : 0;
  const catalogItemId = itemParam !== undefined ? Number(itemParam) : null;

  const libraryName = (location.state as { name?: string } | null)?.name || '媒体库';
  const sourceName = (location.state as { name?: string } | null)?.name;

  const cachedItems = !isCatalog && serverId && viewId ? getCachedLibraryItems(Number(serverId), viewId) : null;
  const [items, setItems] = useState<MediaItem[]>(cachedItems || []);
  const [initialLoading, setInitialLoading] = useState(!cachedItems?.length);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [searching, setSearching] = useState(false);

  const [viewMode, setViewMode] = useState<LibraryViewMode>('poster');
  const [gridDensity, setGridDensity] = useState<LibraryGridDensity>('standard');
  const [showResolutionBadge, setShowResolutionBadge] = useState(true);
  const [showRatingBadge, setShowRatingBadge] = useState(true);
  const [showYear, setShowYear] = useState(true);
  const [filters, setFilters] = useState<LibraryFilterState>(DEFAULT_LIBRARY_FILTERS);
  const [genres, setGenres] = useState<string[]>(['动作', '科幻', '剧情', '动画', '悬疑', '冒险', '喜剧', '惊悚', '奇幻']);
  const [playedMap, setPlayedMap] = useState<Record<string, boolean>>({});
  const [favSet, setFavSet] = useState<Set<string>>(new Set());
  const [playlists, setPlaylists] = useState<VideoPlaylistSummary[]>([]);
  const [contextMenu, setContextMenu] = useState<{ item: MediaItem; x: number; y: number } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const lastSelectedIndexRef = useRef<number | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const startIndexRef = useRef(0);
  const catalogPageRef = useRef(1);
  const loadSeqRef = useRef(0);
  const serverMapRef = useRef<Map<number, import('../../utils/server-images').ServerEntry>>(new Map());

  const collectionTypeRef = useRef<string | undefined>(
    (location.state as { collectionType?: string } | null)?.collectionType
  );

  useEffect(() => {
    collectionTypeRef.current = (location.state as { collectionType?: string } | null)?.collectionType;
  }, [serverId, viewId, location.state]);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const [vm, gd, resB, ratB, yrB] = await Promise.all([
          readSetting<unknown>('library.viewMode'),
          readSetting<unknown>('library.gridDensity'),
          readSetting<unknown>('library.showResolutionBadge'),
          readSetting<unknown>('library.showRatingBadge'),
          readSetting<unknown>('library.showYear'),
        ]);
        if (cancelled) return;
        setViewMode(normalizeViewMode(vm));
        setGridDensity(normalizeGridDensity(gd));
        if (typeof resB === 'boolean') setShowResolutionBadge(resB);
        if (typeof ratB === 'boolean') setShowRatingBadge(ratB);
        if (typeof yrB === 'boolean') setShowYear(yrB);
      } catch {
        // 保持默认显示偏好
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isCatalog || !viewId || !serverId || typeof window.electronAPI?.getGenres !== 'function') return;
    let cancelled = false;
    void window.electronAPI
      .getGenres(viewId, Number(serverId))
      .then((list) => {
        if (!cancelled && Array.isArray(list) && list.length > 0) {
          setGenres(list);
        }
      })
      .catch(() => {
        // 保留预设类型列表
      });
    return () => {
      cancelled = true;
    };
  }, [isCatalog, viewId, serverId]);

  const persistSetting = useCallback((key: string, value: unknown) => {
    if (typeof window.electronAPI?.setSettings === 'function') {
      void Promise.resolve(window.electronAPI.setSettings(key, value)).catch(() => {
        // ignore persistence error
      });
    }
  }, []);

  const handleViewModeChange = useCallback(
    (next: LibraryViewMode) => {
      setViewMode(next);
      persistSetting('library.viewMode', next);
    },
    [persistSetting]
  );

  const handleGridDensityChange = useCallback(
    (next: LibraryGridDensity) => {
      setGridDensity(next);
      persistSetting('library.gridDensity', next);
    },
    [persistSetting]
  );

  const handleToggleBadge = useCallback(
    (key: 'showResolutionBadge' | 'showRatingBadge' | 'showYear', current: boolean, setter: (v: boolean) => void) => {
      const next = !current;
      setter(next);
      persistSetting(`library.${key}`, next);
    },
    [persistSetting]
  );

  const activeFilterCount = useMemo(() => countActiveLibraryFilters(filters), [filters]);
  const isDefaultFilters =
    filters.sortBy === DEFAULT_LIBRARY_FILTERS.sortBy &&
    filters.sortOrder === DEFAULT_LIBRARY_FILTERS.sortOrder &&
    activeFilterCount === 0;

  useEffect(() => {
    if (typeof window.electronAPI?.listFavorites === 'function') {
      void window.electronAPI
        .listFavorites()
        .then((res) => {
          if (res?.ok) setFavSet(new Set(res.data.map((f) => f.targetId)));
        })
        .catch(() => {
          // ignore
        });
    }
    if (typeof window.electronAPI?.listVideoPlaylists === 'function') {
      void Promise.resolve(window.electronAPI.listVideoPlaylists())
        .then((res) => {
          const typed = res as { ok?: boolean; data?: VideoPlaylistSummary[] } | undefined;
          if (typed?.ok && Array.isArray(typed.data)) setPlaylists(typed.data);
        })
        .catch(() => {
          // ignore
        });
    }
  }, []);

  const toTargetId = useCallback(
    (item: MediaItem): string =>
      item.catalogRef
        ? makeFavoriteTargetId('catalog', itemSourceIdOf(item), item.catalogRef.itemId)
        : makeFavoriteTargetId(item.serverType || 'jellyfin', item.serverId ?? 0, item.id),
    []
  );

  const toPlaylistInput = useCallback(
    (item: MediaItem): VideoPlaylistItemInput => ({
      targetId: toTargetId(item),
      provider: item.catalogRef ? 'catalog' : item.serverType || 'jellyfin',
      serverId: itemSourceIdOf(item) ?? null,
      itemId: item.catalogRef ? String(item.catalogRef.itemId) : item.id,
      title: item.name,
      imageUrl: item.imageUrl ?? null,
      itemType: item.type,
      year: item.year ?? null,
      rating: item.rating ?? null,
      seriesName: item.seriesName ?? null,
      seasonNumber: item.seasonNumber ?? null,
      episodeNumber: item.episodeNumber ?? null,
    }),
    [toTargetId]
  );

  const handleTogglePlayed = useCallback(
    async (item: MediaItem, nextPlayed: boolean): Promise<void> => {
      const prevPlayed = playedMap[item.id] ?? false;
      setPlayedMap((m) => ({ ...m, [item.id]: nextPlayed }));
      try {
        const res = (nextPlayed
          ? await window.electronAPI.markItemPlayed({
              serverId: item.serverId,
              itemId: item.catalogRef ? String(item.catalogRef.itemId) : item.id,
              provider: item.catalogRef ? 'catalog' : item.serverType,
            })
          : await window.electronAPI.markItemUnplayed({
              serverId: item.serverId,
              itemId: item.catalogRef ? String(item.catalogRef.itemId) : item.id,
              provider: item.catalogRef ? 'catalog' : item.serverType,
            })) as { ok: boolean; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '操作失败');
        addToast(nextPlayed ? '已标记为已看' : '已标记为未看', 'success');
      } catch (e) {
        setPlayedMap((m) => ({ ...m, [item.id]: prevPlayed }));
        addToast(`操作失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [playedMap, addToast]
  );

  const handleToggleCardFavorite = useCallback(
    async (item: MediaItem): Promise<void> => {
      const tid = toTargetId(item);
      const wasFav = favSet.has(tid);
      const nextSet = new Set(favSet);
      if (wasFav) nextSet.delete(tid);
      else nextSet.add(tid);
      setFavSet(nextSet);
      try {
        const res = await window.electronAPI.toggleFavorite({
          targetId: tid,
          provider: item.catalogRef ? 'catalog' : item.serverType || 'jellyfin',
          serverId: itemSourceIdOf(item),
          itemId: item.catalogRef ? String(item.catalogRef.itemId) : item.id,
          title: item.name,
          imageUrl: item.imageUrl,
          itemType: item.type,
          year: item.year,
          rating: item.rating,
        });
        if (!res.ok) throw new Error(res.error.message);
        addToast(res.data.isFavorite ? '已加入收藏' : '已取消收藏', 'success');
      } catch (e) {
        setFavSet(favSet);
        addToast(`收藏失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [favSet, toTargetId, addToast]
  );

  const handleClearItemProgress = useCallback(
    async (item: MediaItem): Promise<void> => {
      try {
        const res = (await window.electronAPI.clearItemProgress({
          provider: item.catalogRef ? 'catalog' : item.serverType || 'jellyfin',
          itemId: item.catalogRef ? String(item.catalogRef.itemId) : item.id,
          sourceId: itemSourceIdOf(item),
        })) as { ok: boolean; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '清除失败');
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, progress: undefined, catalogProgress: undefined } : it))
        );
        setPlayedMap((m) => ({ ...m, [item.id]: false }));
        addToast('已清除播放进度', 'success');
      } catch (e) {
        addToast(`清除失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [addToast]
  );

  const handleAddItemsToPlaylist = useCallback(
    async (playlistId: number, targetItems: MediaItem[]): Promise<void> => {
      try {
        const res = (await window.electronAPI.addToVideoPlaylist(
          playlistId,
          targetItems.map(toPlaylistInput)
        )) as { ok: boolean; data?: { added: number }; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '加入片单失败');
        const added = res.data?.added ?? 0;
        setPlaylists((prev) =>
          prev.map((p) => (p.id === playlistId ? { ...p, itemCount: p.itemCount + added } : p))
        );
        addToast(added > 0 ? `已加入 ${added} 项到片单` : '片单中已包含所选内容', 'success');
      } catch (e) {
        addToast(`加入片单失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [toPlaylistInput, addToast]
  );

  const handleCreatePlaylistAndAdd = useCallback(
    async (name: string, targetItems: MediaItem[]): Promise<void> => {
      try {
        const created = (await window.electronAPI.createVideoPlaylist(name)) as {
          ok: boolean;
          data?: VideoPlaylistSummary;
          error?: { message: string };
        };
        if (!created.ok || !created.data) throw new Error(created.error?.message ?? '创建失败');
        setPlaylists((prev) => [created.data!, ...prev]);
        await handleAddItemsToPlaylist(created.data.id, targetItems);
      } catch (e) {
        addToast(`创建片单失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [handleAddItemsToPlaylist, addToast]
  );

  const handleSelectToggle = useCallback(
    (idx: number, id: string, shiftKey: boolean) => {
      const prevAnchor = lastSelectedIndexRef.current;
      lastSelectedIndexRef.current = idx;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && prevAnchor !== null) {
          const start = Math.min(prevAnchor, idx);
          const end = Math.max(prevAnchor, idx);
          for (let i = start; i <= end; i++) {
            if (items[i]) next.add(items[i].id);
          }
        } else if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [items]
  );

  const handleBatchMarkPlayed = useCallback(
    async (played: boolean) => {
      const selectedItems = items.filter((it) => selectedIds.has(it.id));
      if (selectedItems.length === 0) return;
      const prevMap = { ...playedMap };
      const optimistic: Record<string, boolean> = { ...playedMap };
      for (const it of selectedItems) optimistic[it.id] = played;
      setPlayedMap(optimistic);
      setBatchBusy(true);
      try {
        for (const it of selectedItems) {
          const res = (played
            ? await window.electronAPI.markItemPlayed({
                serverId: it.serverId,
                itemId: it.catalogRef ? String(it.catalogRef.itemId) : it.id,
                provider: it.catalogRef ? 'catalog' : it.serverType,
              })
            : await window.electronAPI.markItemUnplayed({
                serverId: it.serverId,
                itemId: it.catalogRef ? String(it.catalogRef.itemId) : it.id,
                provider: it.catalogRef ? 'catalog' : it.serverType,
              })) as { ok: boolean; error?: { message: string } };
          if (!res.ok) throw new Error(res.error?.message ?? '批量操作失败');
        }
        addToast(`已将 ${selectedItems.length} 项标记为${played ? '已看' : '未看'}`, 'success');
      } catch (e) {
        setPlayedMap(prevMap);
        addToast(`批量操作失败，已回滚: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      } finally {
        setBatchBusy(false);
      }
    },
    [items, selectedIds, playedMap, addToast]
  );

  const handleBatchFavorite = useCallback(async () => {
    const selectedItems = items.filter((it) => selectedIds.has(it.id));
    if (selectedItems.length === 0) return;
    const prevFavs = new Set(favSet);
    const nextFavs = new Set(favSet);
    const toAdd: MediaItem[] = [];
    for (const it of selectedItems) {
      const tid = toTargetId(it);
      if (!nextFavs.has(tid)) {
        nextFavs.add(tid);
        toAdd.push(it);
      }
    }
    setFavSet(nextFavs);
    setBatchBusy(true);
    try {
      for (const it of toAdd) {
        const res = await window.electronAPI.toggleFavorite({
          targetId: toTargetId(it),
          provider: it.catalogRef ? 'catalog' : it.serverType || 'jellyfin',
          serverId: it.catalogRef ? itemSourceIdOf(it) : it.serverId,
          itemId: it.catalogRef ? String(it.catalogRef.itemId) : it.id,
          title: it.name,
          imageUrl: it.imageUrl,
          itemType: it.type,
          year: it.year,
          rating: it.rating,
        });
        if (!res.ok) throw new Error(res.error.message);
      }
      addToast(`已收藏 ${selectedItems.length} 项`, 'success');
    } catch (e) {
      setFavSet(prevFavs);
      addToast(`批量收藏失败，已回滚: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
    } finally {
      setBatchBusy(false);
    }
  }, [items, selectedIds, favSet, toTargetId, addToast]);

  const mapItem = useCallback(
    (item: RawItem): MediaItem => {
      const server = serverMapRef.current.get(Number(serverId));
      const serverType = server?.type || 'jellyfin';
      const specs = extractBadgeSpecsFromSources(item.MediaSources);
      return {
        id: item.Id,
        name: item.Name || '未知',
        imageUrl: buildItemImageUrl(
          serverMapRef.current,
          Number(serverId),
          serverType,
          item,
          'Primary'
        ),
        backdropUrl: buildItemImageUrl(
          serverMapRef.current,
          Number(serverId),
          serverType,
          item,
          'Backdrop',
          500
        ),
        year: item.ProductionYear,
        rating: item.CommunityRating,
        type: item.Type,
        resolution: specs.resolution,
        hdr: specs.hdr,
        serverId: Number(serverId),
        serverType,
      };
    },
    [serverId]
  );

  const loadPage = useCallback(
    async (replace: boolean) => {
      if (!serverId || !viewId) return;
      const seq = ++loadSeqRef.current;
      if (replace) {
        if (!itemsRef.current.length) setInitialLoading(true);
        startIndexRef.current = 0;
      } else {
        setLoadingMore(true);
      }
      setError(null);
      try {
        serverMapRef.current = await getServerMap();
        if (seq !== loadSeqRef.current) return;
        if (!collectionTypeRef.current) {
          try {
            const libs = (await window.electronAPI.getLibraries()) as Array<{
              serverId: number;
              views: Array<{ Id: string; CollectionType?: string }>;
            }>;
            if (seq !== loadSeqRef.current) return;
            const targetView = libs
              .find((l) => l.serverId === Number(serverId))
              ?.views.find((v) => String(v.Id) === String(viewId));
            if (targetView?.CollectionType) {
              collectionTypeRef.current = targetView.CollectionType;
            }
          } catch {
            // ignore
          }
        }
        const colType = collectionTypeRef.current;
        const filterParams = buildOnlineFilterParams(filters);
        const data = (await window.electronAPI.getItems(
          viewId,
          {
            ...filterParams,
            limit: PAGE_SIZE,
            startIndex: startIndexRef.current,
            recursive: true,
            ...(colType === 'movies'
              ? { includeItemTypes: 'Movie' }
              : colType === 'tvshows'
              ? { includeItemTypes: 'Series' }
              : {}),
          },
          Number(serverId)
        )) as RawItem[];
        if (seq !== loadSeqRef.current) return;
        const filteredRaw = filterOnlineItemsFallback(data, filters);
        const page = filteredRaw.map(mapItem);
        setPlayedMap((prev) => {
          const next = replace ? {} : { ...prev };
          for (const raw of filteredRaw) {
            if (raw.UserData?.Played !== undefined) next[raw.Id] = raw.UserData.Played;
          }
          return next;
        });
        setItems((prev) => (replace ? page : [...prev, ...page]));
        setHasMore(data.length === PAGE_SIZE);
        startIndexRef.current += data.length;
        if (replace && page.length > 0 && isDefaultFilters) {
          setCachedLibraryItems(Number(serverId), viewId, page);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        const msg = err instanceof Error ? err.message : '未知错误';
        setError(msg);
        if (!replace) addToast(`加载失败: ${msg}`, 'error');
      } finally {
        if (seq === loadSeqRef.current) {
          setInitialLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [serverId, viewId, mapItem, addToast, filters, isDefaultFilters]
  );

  // Catalog browse: paged, parent-scoped listing with progress overlay.
  const loadCatalogPage = useCallback(
    async (replace: boolean, nextPage?: number) => {
      if (!isCatalog) return;
      const seq = ++loadSeqRef.current;
      const target = replace ? 1 : (nextPage ?? catalogPageRef.current + 1);
      if (replace) {
        setInitialLoading(true);
        catalogPageRef.current = 1;
      } else {
        setLoadingMore(true);
      }
      setError(null);
      try {
        const catParams = buildCatalogFilterParams(filters);
        const result = (await window.electronAPI.browseCatalog({
          sourceId: catalogSourceId,
          parentId: null,
          page: target,
          pageSize: PAGE_SIZE,
          ...catParams,
        })) as { ok: boolean; data?: { items: CatalogItemSummary[]; nextCursor?: string }; error?: { message: string } };
        if (seq !== loadSeqRef.current) return;
        if (!result.ok || !result.data) {
          throw new Error(result.error?.message ?? '加载失败');
        }
        const summaries = result.data.items;
        const mapped: MediaItem[] = summaries.map((s) => ({
          id: s.ref.itemId,
          name: s.title,
          imageUrl: s.posterUrl,
          year: s.year,
          rating: s.rating,
          type: s.kind === 'series' ? 'Series' : s.kind === 'movie' ? 'Movie' : 'Video',
          serverId: 0,
          serverType: 'local' as const,
          catalogRef: s.ref,
          catalogProgress: s.progress,
        }));
        setItems((prev) => (replace ? mapped : [...prev, ...mapped]));
        setHasMore(result.data.nextCursor !== undefined);
        if (replace || result.data.items.length > 0) catalogPageRef.current = target;
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        const msg = err instanceof Error ? err.message : '未知错误';
        setError(msg);
        if (!replace) addToast(`加载失败: ${msg}`, 'error');
      } finally {
        if (seq === loadSeqRef.current) {
          setInitialLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [isCatalog, catalogSourceId, addToast, filters]
  );

  const runCatalogSearch = useCallback(
    async (text: string) => {
      if (!isCatalog || !text.trim()) return;
      setSearching(true);
      setError(null);
      setInitialLoading(true);
      try {
        const result = (await window.electronAPI.searchCatalog({
          sourceId: catalogSourceId,
          query: text.trim(),
          pageSize: PAGE_SIZE,
        })) as { ok: boolean; data?: { items: CatalogItemSummary[] }; error?: { message: string } };
        if (!result.ok || !result.data) throw new Error(result.error?.message ?? '搜索失败');
        const summaries = result.data.items;
        setItems(
          summaries.map((s) => ({
            id: s.ref.itemId,
            name: s.title,
            imageUrl: s.posterUrl,
            year: s.year,
            rating: s.rating,
            type: s.kind === 'series' ? 'Series' : s.kind === 'movie' ? 'Movie' : 'Video',
            serverId: 0,
            serverType: 'local' as const,
            catalogRef: s.ref,
          }))
        );
        setHasMore(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : '未知错误');
      } finally {
        setSearching(false);
        setInitialLoading(false);
      }
    },
    [isCatalog, catalogSourceId]
  );

  useEffect(() => {
    if (isCatalog) {
      if (catalogItemId === null) loadCatalogPage(true);
    }
  }, [isCatalog, catalogItemId, loadCatalogPage]);

  useEffect(() => {
    if (!isCatalog) {
      loadPage(true);
    }
  }, [isCatalog, loadPage]);

  const handleCatalogItemClick = useCallback(
    (item: MediaItem) => {
      if (!item.catalogRef) return;
      navigate(`/browse/${sourceIdParam}/item/${item.catalogRef.itemId}`, {
        state: { name: item.name },
      });
    },
    [navigate, sourceIdParam]
  );

  const handleCatalogPlay = useCallback(
    async (item: MediaItem, overrideStartPosition?: number) => {
      if (!item.catalogRef) return;
      try {
        const result = (await window.electronAPI.resolvePlayback(item.catalogRef, {})) as ResolvedPlayback;
        if (!result.ok || !result.data) {
          addToast(result.error?.message ?? '无法播放', 'error');
          return;
        }
        if (!result.data.seekable) {
          addToast('该来源不支持进度拖动，播放与续播正常', 'warning');
        }
        const resume =
          overrideStartPosition !== undefined
            ? overrideStartPosition
            : result.data.startPosition > 30
              ? result.data.startPosition
              : 0;
        await window.electronAPI.playerLoadFile(
          result.data.url,
          resume,
          undefined,
          result.data.mediaContext,
          result.data.streamSessionId
        );
        addToast('开始播放', 'success');
      } catch (err) {
        addToast(`播放失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
      }
    },
    [addToast]
  );

  const handleItemClick = useCallback(
    (item: MediaItem) => {
      if (item.serverType === 'local') {
        handleCatalogItemClick(item);
      } else {
        navigate(`/detail/${item.serverType}/${item.serverId}/${item.id}`);
      }
    },
    [handleCatalogItemClick, navigate]
  );

  const handlePlayClick = useCallback(
    (item: MediaItem, startPosition?: number) => {
      if (item.serverType === 'local') {
        void handleCatalogPlay(item, startPosition);
      } else {
        void handleItemPlay(item, 'direct', startPosition);
      }
    },
    [handleCatalogPlay, handleItemPlay]
  );

  // Catalog detail view takes over the whole page.
  if (isCatalog && catalogItemId !== null) {
    return (
      <CatalogDetailView
        sourceId={catalogSourceId}
        itemId={catalogItemId}
        onBack={() => navigate(`/browse/${sourceIdParam}`)}
      />
    );
  }

  const heading = isCatalog ? (sourceName ?? '本地媒体库') : libraryName;

  return (
    <div className="p-8">
      <header className="flex items-center gap-4 mb-8">
        <button
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors focus-ring rounded-md py-1"
        >
          <ChevronLeft size={16} />
          返回
        </button>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight truncate">{heading}</h1>
          {items.length > 0 && (
            <p className="text-xs text-muted-foreground mt-0.5">已加载 {items.length} 项</p>
          )}
        </div>
        {items.length > 0 && (
          <button
            type="button"
            aria-pressed={batchMode}
            onClick={() => {
              setBatchMode((v) => !v);
              setSelectedIds(new Set());
              lastSelectedIndexRef.current = null;
            }}
            className={`ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors focus-ring ${
              batchMode
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-card text-foreground border-border hover:bg-accent'
            }`}
          >
            <CheckSquare size={13} />
            {batchMode ? '退出批量' : '批量管理'}
          </button>
        )}
        {isCatalog && (
          <form
            className={`${items.length > 0 ? '' : 'ml-auto '}flex items-center gap-2`}
            onSubmit={(e) => {
              e.preventDefault();
              if (searchText.trim()) runCatalogSearch(searchText);
            }}
          >
            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="在媒体库中搜索…"
              aria-label="在媒体库中搜索"
              className="w-48 px-3 py-1.5 bg-card border border-border rounded-lg text-sm focus-ring placeholder:text-muted-foreground"
            />
            <button
              type="submit"
              disabled={searching || !searchText.trim()}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg hover:bg-accent transition-colors text-sm focus-ring disabled:opacity-50"
              aria-label="搜索"
            >
              {searching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              搜索
            </button>
          </form>
        )}
      </header>

      <LibraryToolbar
        isCatalog={isCatalog}
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        gridDensity={gridDensity}
        onGridDensityChange={handleGridDensityChange}
        showResolutionBadge={showResolutionBadge}
        onToggleResolutionBadge={() =>
          handleToggleBadge('showResolutionBadge', showResolutionBadge, setShowResolutionBadge)
        }
        showRatingBadge={showRatingBadge}
        onToggleRatingBadge={() =>
          handleToggleBadge('showRatingBadge', showRatingBadge, setShowRatingBadge)
        }
        showYear={showYear}
        onToggleYear={() => handleToggleBadge('showYear', showYear, setShowYear)}
        filters={filters}
        onFiltersChange={setFilters}
        onResetFilters={() => setFilters(DEFAULT_LIBRARY_FILTERS)}
        activeFilterCount={activeFilterCount}
        genres={genres}
      />

      {error && (
        <div className="flex flex-col items-center justify-center py-20" role="alert">
          <AlertCircle size={40} className="text-muted-foreground mb-3" />
          <p className="text-sm text-muted-foreground mb-4">{error}</p>
          <button
            onClick={() => (isCatalog ? loadCatalogPage(true) : loadPage(true))}
            className="px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors text-sm focus-ring"
          >
            重试
          </button>
        </div>
      )}

      {initialLoading ? (
        <PosterSkeleton count={12} />
      ) : !error && items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20">
          <Film size={40} className="text-muted-foreground/40 mb-3" />
          <p className="text-sm text-muted-foreground">
            {activeFilterCount > 0
              ? '暂无符合筛选条件的内容'
              : isCatalog
                ? '该来源尚未扫描或暂无内容'
                : '该媒体库暂无内容'}
          </p>
        </div>
      ) : (
        <>
          <LibraryCardViews
            items={items}
            viewMode={viewMode}
            gridDensity={gridDensity}
            batchMode={batchMode}
            selectedIds={selectedIds}
            showYear={showYear}
            showRatingBadge={showRatingBadge}
            showResolutionBadge={showResolutionBadge}
            onSelectToggle={handleSelectToggle}
            onItemClick={handleItemClick}
            onPlayClick={(item) => handlePlayClick(item)}
            onOpenContextMenu={(item, x, y) => setContextMenu({ item, x, y })}
          />

          {contextMenu && (
            <CardContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              title={contextMenu.item.name}
              isPlayed={Boolean(playedMap[contextMenu.item.id] ?? contextMenu.item.catalogProgress?.isFinished)}
              isFavorite={favSet.has(toTargetId(contextMenu.item))}
              playlists={playlists}
              onClose={() => setContextMenu(null)}
              onPlayNow={() => handlePlayClick(contextMenu.item)}
              onPlayFromStart={() => handlePlayClick(contextMenu.item, 0)}
              onTogglePlayed={() => {
                const isPlayed = Boolean(playedMap[contextMenu.item.id] ?? contextMenu.item.catalogProgress?.isFinished);
                void handleTogglePlayed(contextMenu.item, !isPlayed);
              }}
              onToggleFavorite={() => void handleToggleCardFavorite(contextMenu.item)}
              onAddToPlaylist={(pid) => void handleAddItemsToPlaylist(pid, [contextMenu.item])}
              onCreatePlaylistAndAdd={(name) => void handleCreatePlaylistAndAdd(name, [contextMenu.item])}
              onClearProgress={() => void handleClearItemProgress(contextMenu.item)}
            />
          )}

          {batchMode && (
            <BatchBar
              selectedCount={selectedIds.size}
              totalCount={items.length}
              playlists={playlists}
              busy={batchBusy}
              onSelectAll={() => setSelectedIds(new Set(items.map((it) => it.id)))}
              onClearSelection={() => setSelectedIds(new Set())}
              onMarkPlayed={(played) => void handleBatchMarkPlayed(played)}
              onBatchFavorite={() => void handleBatchFavorite()}
              onAddToPlaylist={(pid) =>
                void handleAddItemsToPlaylist(
                  pid,
                  items.filter((it) => selectedIds.has(it.id))
                )
              }
              onCreatePlaylistAndAdd={(name) =>
                void handleCreatePlaylistAndAdd(
                  name,
                  items.filter((it) => selectedIds.has(it.id))
                )
              }
              onExit={() => {
                setBatchMode(false);
                setSelectedIds(new Set());
              }}
            />
          )}

          {hasMore && (
            <div className="flex justify-center mt-8">
              <button
                onClick={() => (isCatalog ? loadCatalogPage(false) : loadPage(false))}
                disabled={loadingMore}
                className="flex items-center gap-2 px-5 py-2.5 border border-border rounded-lg hover:bg-accent transition-colors text-sm focus-ring disabled:opacity-50"
              >
                {loadingMore && <Loader2 size={14} className="animate-spin" />}
                {loadingMore ? '加载中…' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
