import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ServerOff,
  RefreshCw,
  Film,
  AlertCircle,
  Tv,
  Music,
  FolderOpen,
  Clapperboard,
  LayoutGrid,
  Server,
  Search,
  X,
  Loader2,
  Heart,
  ListVideo,
} from 'lucide-react';
import VideoPlaylistsTab from './VideoPlaylistsTab';
import { openGlobalSearchModal } from '../../components/GlobalSearchModal';
import type { LucideIcon } from 'lucide-react';
import HorizontalRow from '../../components/HorizontalRow';
import PosterCard from '../../components/PosterCard';
import RowSkeleton from '../../components/Skeleton/RowSkeleton';
import PosterSkeleton from '../../components/Skeleton/PosterSkeleton';
import { useToastStore } from '../../stores/toast-store';
import { getServerMap, buildItemImageUrl, type ServerMediaItemLike } from '../../utils/server-images';
import { unifiedToMediaItem } from '../../utils/media-card';
import { usePlayItem } from '../../hooks/use-play-item';
import type { MediaItem } from '../../components/HorizontalRow';
import type { UnifiedCard } from '../../../main/modules/catalog/unified-query';
import type { MediaRef } from '../../../shared/types/catalog';
import type { FavoriteItem } from '../../../shared/types';
import {
  getCachedHomeData,
  setCachedHomeData,
  type CachedLibraryRow,
} from '../../utils/media-cache';

/**
 * QYP2-036: 统一卡片 → MediaItem 适配（实现在 utils/media-card.ts）。
 */
function navigateForRef(navigate: (path: string) => void, ref: MediaRef): void {
  if (ref.provider === 'catalog' || ref.provider === 'music') {
    navigate(`/browse/${ref.sourceId}/item/${ref.itemId}`);
  } else if (ref.provider === 'openlist' || ref.provider === 'webdav-tree' || ref.provider === '115') {
    const parts = ref.itemId.split('/');
    parts.pop();
    const dir = parts.join('/') || '/';
    navigate(`/remote/${ref.provider}/${ref.sourceId}?dir=${encodeURIComponent(dir)}`);
  } else if (ref.provider === 'jellyfin' || ref.provider === 'emby') {
    navigate(`/detail/${ref.provider}/${ref.serverId}/${ref.itemId}`);
  }
}

function favoriteToMediaItem(fav: FavoriteItem): MediaItem {
  const isCatalog = fav.provider === 'catalog' || fav.provider === 'local' || fav.provider === 'webdav';
  const serverId = Number(fav.serverId ?? 0);
  return {
    id: fav.itemId,
    name: fav.title,
    imageUrl: fav.imageUrl || undefined,
    year: fav.year || undefined,
    rating: fav.rating || undefined,
    type: fav.itemType || 'Movie',
    serverId,
    serverType: fav.provider,
    seriesName: fav.seriesName || undefined,
    seasonNumber: fav.seasonNumber || undefined,
    episodeNumber: fav.episodeNumber || undefined,
    catalogRef: isCatalog
      ? {
          provider: 'catalog',
          sourceId: serverId,
          itemId: String(fav.itemId),
        }
      : undefined,
  };
}

interface ServerInfo {
  id: number;
  name: string;
  type: string;
  base_url: string;
  is_active: number;
}

interface LibraryResult {
  serverId: number;
  serverName: string;
  serverType: string;
  baseUrl: string;
  views: Array<Record<string, unknown>>;
  error?: string;
}

type LibraryRow = CachedLibraryRow;

const HOME_SELECTED_SERVER_KEY = 'qy_home_selected_server';

const COLLECTION_ICONS: Record<string, LucideIcon> = {
  movies: Clapperboard,
  tvshows: Tv,
  music: Music,
};

function LibraryCard({
  title,
  count,
  collectionType,
  imageUrl,
  thumbUrl,
  onClick,
}: {
  title: string;
  count?: number;
  collectionType: string;
  imageUrl?: string;
  thumbUrl?: string;
  onClick: () => void;
}) {
  const Icon = COLLECTION_ICONS[collectionType] || FolderOpen;
  const [thumbFailed, setThumbFailed] = useState(false);
  const [primaryFailed, setPrimaryFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [thumbUrl]);

  useEffect(() => {
    setPrimaryFailed(false);
  }, [imageUrl]);

  // Landscape thumb composes far better on a 16:9 card than a cropped poster;
  // fall back to Primary and then placeholder icon when an image fails to load.
  const activeSrc =
    thumbUrl && !thumbFailed
      ? thumbUrl
      : imageUrl && !primaryFailed
        ? imageUrl
        : undefined;

  return (
    <button
      onClick={onClick}
      className="group flex flex-col text-center focus-ring rounded-lg"
      aria-label={`打开媒体库 ${title}${count ? `，共 ${count} 部影片` : ''}`}
    >
      {/* 封面图片：通透无遮罩 */}
      <div className="relative aspect-[16/9] w-full rounded-lg overflow-hidden bg-card border border-border group-hover:border-primary/40 transition-colors duration-150">
        {activeSrc ? (
          <img
            src={activeSrc}
            alt=""
            onError={() => {
              if (thumbUrl && !thumbFailed && activeSrc === thumbUrl) {
                setThumbFailed(true);
              } else {
                setPrimaryFailed(true);
              }
            }}
            className="w-full h-full object-cover transition-transform duration-300 ease-out"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-secondary">
            <Icon size={24} className="text-muted-foreground/40" />
          </div>
        )}
      </div>

      {/* 媒体库名称：显示在封面外面正下方 */}
      <div className="mt-2 w-full px-0.5">
        <div className="font-semibold text-xs text-foreground/90 group-hover:text-primary transition-colors truncate">
          {title}
        </div>
        {count != null && count > 0 && (
          <div className="text-[11px] text-muted-foreground mt-0.5 truncate">
            {count} 部影片
          </div>
        )}
      </div>
    </button>
  );
}

export default function Home() {
  const cached = useRef(getCachedHomeData()).current;
  const [continueWatching, setContinueWatching] = useState<MediaItem[]>(
    () => cached?.continueWatching || []
  );
  const [libraryRows, setLibraryRows] = useState<LibraryRow[]>(
    () => cached?.libraryRows || []
  );
  const [recentlyAdded, setRecentlyAdded] = useState<MediaItem[]>(
    () => cached?.recentAdditions || []
  );
  const [nextUp, setNextUp] = useState<MediaItem[]>([]);
  const [boxSets, setBoxSets] = useState<MediaItem[]>([]);
  const hasCache = !!(cached?.libraryRows?.length || cached?.continueWatching?.length);
  const [loading, setLoading] = useState(!hasCache);
  const [error, setError] = useState<string | null>(null);
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [libraryErrors, setLibraryErrors] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // 服务端切换状态（记住上次选中的服务器）
  const [selectedServerId, setSelectedServerId] = useState<string>(() => {
    try {
      return localStorage.getItem(HOME_SELECTED_SERVER_KEY) || 'all';
    } catch {
      return 'all';
    }
  });

  const [activeTab, setActiveTab] = useState<'home' | 'favorites' | 'playlists'>('home');
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [favLoading, setFavLoading] = useState(false);

  const loadFavorites = useCallback(async () => {
    if (!window.electronAPI?.listFavorites) return;
    setFavLoading(true);
    try {
      const res = await window.electronAPI.listFavorites();
      if (res?.ok) {
        setFavorites(res.data);
      }
    } catch (e) {
      console.error('加载收藏失败', e);
    } finally {
      setFavLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFavorites();
  }, [loadFavorites]);

  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  // Re-entrancy guard: focus/eof/manual refresh can overlap otherwise,
  // causing interleaved setState and duplicated backend requests.
  const loadingRef = useRef(false);

  // 保持对动态 state 的 ref 引用，避免成为 useCallback 不稳定依赖
  const libraryRowsRef = useRef(libraryRows);
  libraryRowsRef.current = libraryRows;
  const continueWatchingRef = useRef(continueWatching);
  continueWatchingRef.current = continueWatching;
  const selectedServerIdRef = useRef(selectedServerId);
  selectedServerIdRef.current = selectedServerId;

  const loadData = useCallback(async (opts?: { silent?: boolean; serverId?: string }) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (opts?.silent) {
      setRefreshing(true); // background refresh: keep existing content visible
    } else if (!hasCache) {
      setLoading(true);
    }
    setError(null);
    setLibraryErrors([]);
    try {
      const serverList = await window.electronAPI.getServers();
      const activeServers = (serverList as ServerInfo[]).filter((s) => s.is_active);
      setServers(activeServers);
      const serverMap = await getServerMap();

      if (activeServers.length === 0) {
        setLoading(false);
        return;
      }

      // 确定当前请求的目标服务器（若选定的 ID 不在激活列表中，回退到 'all'）
      const currentSelected = opts?.serverId ?? selectedServerIdRef.current;
      let effectiveServerId = currentSelected;
      if (currentSelected !== 'all') {
        const numId = Number(currentSelected);
        if (!activeServers.some((s) => s.id === numId)) {
          effectiveServerId = 'all';
          setSelectedServerId('all');
          try {
            localStorage.setItem(HOME_SELECTED_SERVER_KEY, 'all');
          } catch {
            // ignore
          }
        }
      }

      // 统一继续观看（QYP2-036）：目录 + 在线合并、MediaRef 去重、
      // 来源局部失败不阻塞（隔离在 main 侧 isolateSource）。
      let cwItems: MediaItem[] = [];
      let nextUpItems: MediaItem[] = [];
      let boxSetItems: MediaItem[] = [];
      let recentItems: MediaItem[] = [];
      try {
        const cw = (await window.electronAPI.unifiedContinueWatching(40)) as {
          ok: boolean;
          data?: UnifiedCard[];
        };
        cwItems = cw.ok ? (cw.data ?? []).map((card) => unifiedToMediaItem(card, serverMap, { includeProgress: true })) : [];
      } catch {
        // 继续观看可选，失败不阻塞首页
      }
      if (typeof window.electronAPI?.unifiedNextUp === 'function') {
        try {
          const nu = (await window.electronAPI.unifiedNextUp(20)) as {
            ok: boolean;
            data?: UnifiedCard[];
          };
          const cwKeys = new Set(cwItems.map((it) => `${it.serverType}:${it.serverId ?? 0}:${it.id}`));
          nextUpItems = nu.ok
            ? (nu.data ?? [])
                .map((card) => unifiedToMediaItem(card, serverMap, { includeProgress: false }))
                .filter((it) => !cwKeys.has(`${it.serverType}:${it.serverId ?? 0}:${it.id}`))
            : [];
        } catch {
          // Next Up 可选
        }
      }
      if (typeof window.electronAPI?.unifiedBoxSets === 'function') {
        try {
          const bs = (await window.electronAPI.unifiedBoxSets(20)) as {
            ok: boolean;
            data?: UnifiedCard[];
          };
          boxSetItems = bs.ok
            ? (bs.data ?? []).map((card) => unifiedToMediaItem(card, serverMap, { includeProgress: false }))
            : [];
        } catch {
          // 合集可选
        }
      }
      try {
        const recent = (await window.electronAPI.unifiedRecent(24)) as {
          ok: boolean;
          data?: UnifiedCard[];
        };
        recentItems = recent.ok ? (recent.data ?? []).map((card) => unifiedToMediaItem(card, serverMap, { includeProgress: true })) : [];
      } catch {
        // 最近添加可选
      }

      // 媒体库：若指定目标服务器，仅请求目标服务器的视图，避免并发全量拉取或被故障服务器阻塞
      const targetServerNum = effectiveServerId !== 'all' ? Number(effectiveServerId) : undefined;
      const rows: LibraryRow[] = [];
      const libs = (await window.electronAPI.getLibraries(targetServerNum)) as LibraryResult[];
      const errors: string[] = [];
      for (const lib of libs) {
        if (lib.error) {
          errors.push(`${lib.serverName}: ${lib.error}`);
          continue;
        }
        const libServerMap = new Map(
          activeServers.filter((s) => s.id === lib.serverId).map((s) => [s.id, s])
        );
        for (const view of lib.views) {
          const viewImageUrl = buildItemImageUrl(
            libServerMap,
            lib.serverId,
            lib.serverType,
            view as ServerMediaItemLike,
            'Primary',
            500
          );
          const viewThumbUrl = buildItemImageUrl(
            libServerMap,
            lib.serverId,
            lib.serverType,
            view as ServerMediaItemLike,
            'Thumb',
            800
          );
          rows.push({
            viewId: `${lib.serverId}-${view.Id}`,
            rawViewId: view.Id as string,
            serverId: lib.serverId,
            title: (view.Name as string) || lib.serverName || '未命名媒体库',
            collectionType: (view.CollectionType as string) || '',
            viewImageUrl,
            viewThumbUrl,
            items: [],
          });
        }
      }
      if (errors.length > 0) {
        setLibraryErrors(errors);
      }

      const keepExistingRows = Boolean(
        opts?.silent && rows.length === 0 && errors.length > 0 && libraryRowsRef.current.length > 0
      );
      // Replace state in one pass (never append - fixes duplicate keys)
      setContinueWatching(cwItems);
      setNextUp(nextUpItems);
      setBoxSets(boxSetItems);
      if (!keepExistingRows) {
        setLibraryRows(rows);
      }
      setRecentlyAdded(recentItems);

      // 仅在全部服务器模式下持久化 SWR 缓存
      if (effectiveServerId === 'all') {
        setCachedHomeData({
          continueWatching: cwItems,
          recentAdditions: recentItems,
          ...(keepExistingRows ? {} : { libraryRows: rows }),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      if (!libraryRowsRef.current.length && !continueWatchingRef.current.length) {
        setError(msg);
        addToast(`加载数据失败: ${msg}`, 'error');
      }
    } finally {
      loadingRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, [addToast, hasCache]);

  const handleSelectServer = useCallback(
    (idStr: string) => {
      setSelectedServerId(idStr);
      try {
        localStorage.setItem(HOME_SELECTED_SERVER_KEY, idStr);
      } catch {
        // ignore
      }
      void loadData({ serverId: idStr, silent: true });
    },
    [loadData]
  );

  useEffect(() => {
    loadData();

    // Background refresh when window regains focus (user returns from MPV).
    // Silent: keeps current content visible instead of flashing skeletons.
    const onFocus = () => {
      loadData({ silent: true });
      void loadFavorites();
    };
    window.addEventListener('focus', onFocus);

    // Refresh when playback ends
    let unsubscribe: (() => void) | undefined;
    if (window.electronAPI) {
      unsubscribe = window.electronAPI.onPlayerStateChange((state: unknown) => {
        const s = state as Record<string, unknown>;
        if (s.eof === true) {
          loadData({ silent: true });
        }
      });
    }

    return () => {
      window.removeEventListener('focus', onFocus);
      unsubscribe?.();
    };
  }, [loadData, loadFavorites]);

  const handleItemClick = useCallback(
    (item: MediaItem) => {
      if (item.catalogRef) {
        navigateForRef(navigate, item.catalogRef);
      } else {
        navigate(`/detail/${item.serverType}/${item.serverId}/${item.id}`);
      }
    },
    [navigate]
  );

  const handleItemPlay = usePlayItem();

  // 根据当前选中的服务器过滤展示
  const displayedLibraryRows = useMemo(() => {
    if (selectedServerId === 'all') return libraryRows;
    const srvId = Number(selectedServerId);
    return libraryRows.filter((r) => r.serverId === srvId);
  }, [libraryRows, selectedServerId]);

  const displayedContinueWatching = useMemo(() => {
    if (selectedServerId === 'all') return continueWatching;
    const srvId = Number(selectedServerId);
    return continueWatching.filter((it) => it.serverId === srvId);
  }, [continueWatching, selectedServerId]);

  const displayedNextUp = useMemo(() => {
    if (selectedServerId === 'all') return nextUp;
    const srvId = Number(selectedServerId);
    return nextUp.filter((it) => it.serverId === srvId);
  }, [nextUp, selectedServerId]);

  const displayedBoxSets = useMemo(() => {
    if (selectedServerId === 'all') return boxSets;
    const srvId = Number(selectedServerId);
    return boxSets.filter((it) => it.serverId === srvId);
  }, [boxSets, selectedServerId]);

  const displayedRecentlyAdded = useMemo(() => {
    if (selectedServerId === 'all') return recentlyAdded;
    const srvId = Number(selectedServerId);
    return recentlyAdded.filter((it) => it.serverId === srvId);
  }, [recentlyAdded, selectedServerId]);

  // 首页搜索集成：仅支持对指定媒体源进行搜索
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<MediaItem[]>([]);
  const [searchServerId, setSearchServerId] = useState<string>('');

  const activeSearchServerId = useMemo(() => {
    if (selectedServerId !== 'all') return selectedServerId;
    if (searchServerId) return searchServerId;
    return servers[0] ? String(servers[0].id) : '';
  }, [selectedServerId, searchServerId, servers]);

  const activeSearchServer = useMemo(() => {
    return servers.find((s) => String(s.id) === activeSearchServerId);
  }, [servers, activeSearchServerId]);

  const handleSearch = useCallback(async () => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;

    const srvId = Number(activeSearchServerId);
    if (!srvId || isNaN(srvId)) {
      addToast('请先选择一个指定媒体源进行搜索', 'warning');
      return;
    }

    setSearchLoading(true);
    setIsSearching(true);

    try {
      const serverMap = await getServerMap();
      const raw = (await window.electronAPI.getItems(
        '',
        {
          searchTerm: trimmed,
          includeItemTypes: 'Movie,Series',
          recursive: true,
          limit: 60,
        },
        srvId
      )) as Array<Record<string, unknown>>;

      const targetServer = servers.find((s) => s.id === srvId);
      const serverType = targetServer?.type || 'jellyfin';

      const mapped: MediaItem[] = (raw || []).map((item) => {
        const id = String(item.Id ?? '');
        const name = (item.Name as string) || '未知';
        const imageUrl = buildItemImageUrl(
          serverMap,
          srvId,
          serverType,
          item as ServerMediaItemLike,
          'Primary'
        );
        return {
          id,
          name,
          imageUrl,
          year: typeof item.ProductionYear === 'number' ? item.ProductionYear : undefined,
          rating: typeof item.CommunityRating === 'number' ? item.CommunityRating : undefined,
          type: (item.Type as string) || 'Movie',
          serverId: srvId,
          serverType,
          seriesName: typeof item.SeriesName === 'string' ? item.SeriesName : undefined,
          seasonNumber: typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : undefined,
          episodeNumber: typeof item.IndexNumber === 'number' ? item.IndexNumber : undefined,
        };
      });

      setSearchResults(mapped);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '搜索失败';
      addToast(`搜索失败: ${msg}`, 'error');
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
    }
  }, [searchQuery, activeSearchServerId, servers, addToast]);

  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
    setIsSearching(false);
    setSearchResults([]);
  }, []);

  // Loading state with skeletons
  if (loading) {
    return (
      <div className="p-8 max-w-6xl">
        <div className="h-8 bg-muted rounded animate-pulse w-48 mb-8" />
        <RowSkeleton count={6} />
        <RowSkeleton count={6} />
        <RowSkeleton count={6} />
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] px-8" role="alert">
        <ServerOff size={48} className="text-muted-foreground mb-4" />
        <h2 className="text-lg font-semibold mb-2">加载失败</h2>
        <p className="text-muted-foreground text-sm mb-6 text-center max-w-md">{error}</p>
        <button
          onClick={() => loadData()}
          className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring"
        >
          <RefreshCw size={16} />
          重试
        </button>
      </div>
    );
  }

  // Empty state - no servers configured
  if (servers.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] px-8">
        <Film size={48} className="text-muted-foreground mb-4" />
        <h2 className="text-lg font-semibold mb-2">尚未配置媒体服务器</h2>
        <p className="text-muted-foreground text-sm mb-6 text-center max-w-sm">
          添加 Jellyfin 或 Emby 服务器以浏览您的媒体库
        </p>
        <button
          onClick={() => navigate('/media-sources')}
          className="px-5 py-2.5 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring font-medium"
        >
          前往媒体库
        </button>
      </div>
    );
  }

  // Content state
  const hasContent =
    displayedContinueWatching.length > 0 ||
    displayedNextUp.length > 0 ||
    displayedBoxSets.length > 0 ||
    displayedLibraryRows.length > 0 ||
    displayedRecentlyAdded.length > 0;

  return (
    <div className="px-6 py-5 max-w-none">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 relative">
        <div className="z-10">
          <h1 className="text-xl font-bold tracking-tight">
            {activeTab === 'home' ? '首页' : activeTab === 'favorites' ? '我的收藏' : '影视片单'}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {activeTab === 'home'
              ? (servers.length > 0 && `已连接 ${servers.length} 个服务器`)
              : activeTab === 'favorites'
                ? `共 ${favorites.length} 个收藏项目`
                : '自定义影视待看片单'}
          </p>
        </div>

        {/* 顶部居中：Tab 切换 首页、收藏与片单 */}
        <div className="flex items-center justify-center sm:absolute sm:left-1/2 sm:-translate-x-1/2 z-20 my-1 sm:my-0">
          <div className="flex items-center p-0.5 bg-muted/60 border border-border rounded-lg">
            <button
              type="button"
              data-testid="tab-home"
              aria-label="首页"
              onClick={() => setActiveTab('home')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors duration-150 ${
                activeTab === 'home'
                  ? 'bg-card text-foreground shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <LayoutGrid size={13} />
              <span>首页</span>
            </button>
            <button
              type="button"
              data-testid="tab-favorites"
              aria-label="收藏"
              onClick={() => {
                setActiveTab('favorites');
                void loadFavorites();
              }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors duration-150 ${
                activeTab === 'favorites'
                  ? 'bg-card text-foreground shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Heart
                size={13}
                className={activeTab === 'favorites' ? 'fill-rose-500 text-rose-500' : 'text-muted-foreground'}
              />
              <span>收藏</span>
              {favorites.length > 0 && (
                <span
                  className={`ml-0.5 px-1.5 py-0.5 text-[10px] rounded leading-none ${
                    activeTab === 'favorites'
                      ? 'bg-rose-500/10 text-rose-600 font-semibold'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {favorites.length}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="tab-playlists"
              aria-label="片单"
              onClick={() => setActiveTab('playlists')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors duration-150 ${
                activeTab === 'playlists'
                  ? 'bg-card text-foreground shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <ListVideo size={13} />
              <span>片单</span>
            </button>
          </div>
        </div>

        {/* 顶部右侧：集成搜索栏 + Ctrl+K 跨源搜索入口 + 刷新 */}
        <div className="flex items-center gap-2 z-10">
          <button
            type="button"
            onClick={openGlobalSearchModal}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-secondary/70 border border-border rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors focus-ring"
            title="全局跨源搜索 (Ctrl+K)"
            aria-label="全局跨源搜索"
          >
            <Search size={12} />
            <span className="hidden sm:inline">跨源搜索</span>
            <kbd className="px-1 py-0.5 text-[10px] bg-card border border-border rounded">Ctrl+K</kbd>
          </button>
          {servers.length > 0 && (
            <div className="relative flex items-center bg-secondary/70 border border-border rounded-lg px-2.5 py-1 focus-within:bg-card focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/20 transition-colors duration-150">
              <Search size={13} className="text-muted-foreground mr-1.5 flex-shrink-0" />
              {/* 若处于全部模式且有多台服务器，提供指定媒体源下拉选择 */}
              {selectedServerId === 'all' && servers.length > 1 && (
                <select
                  value={activeSearchServerId}
                  onChange={(e) => setSearchServerId(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-foreground/80 outline-none cursor-pointer pr-1 border-r border-border mr-1.5"
                  title="选择搜索目标媒体源"
                  aria-label="选择搜索目标媒体源"
                >
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSearch();
                  if (e.key === 'Escape') handleClearSearch();
                }}
                placeholder={
                  activeSearchServer
                    ? `在「${activeSearchServer.name}」中搜索…`
                    : '搜索指定媒体源…'
                }
                className="bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 outline-none w-36 sm:w-44 md:w-52"
                aria-label="搜索指定媒体源"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="p-0.5 text-muted-foreground hover:text-foreground rounded-full mr-1"
                  title="清空"
                >
                  <X size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleSearch()}
                disabled={searchLoading || !searchQuery.trim()}
                className="px-2 py-0.5 bg-primary text-primary-foreground text-[11px] font-medium rounded hover:bg-primary/90 disabled:opacity-40 transition-opacity"
              >
                {searchLoading ? <Loader2 size={11} className="animate-spin" /> : '搜索'}
              </button>
            </div>
          )}

          <button
            onClick={() => {
              void loadData({ silent: servers.length > 0 });
              void loadFavorites();
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-card border border-border rounded-lg text-foreground hover:bg-muted transition-colors duration-150 focus-ring"
            aria-label="刷新"
          >
            <RefreshCw size={13} className={refreshing || favLoading ? 'animate-spin text-primary' : 'text-muted-foreground'} />
            {refreshing || favLoading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </header>

      {activeTab === 'playlists' ? (
        <VideoPlaylistsTab />
      ) : activeTab === 'favorites' ? (
        <section aria-label="我的收藏" className="py-2">
          {favLoading && favorites.length === 0 ? (
            <PosterSkeleton count={8} />
          ) : favorites.length === 0 ? (
            <div className="flex flex-col items-center justify-center min-h-[46vh] text-center px-4">
              <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground mb-3">
                <Heart size={24} />
              </div>
              <h3 className="text-sm font-semibold text-foreground mb-1">暂无收藏影片</h3>
              <p className="text-xs text-muted-foreground max-w-sm mb-5 leading-relaxed">
                在影片或剧集详情页点击「收藏」按钮，即可将喜爱的影视内容收藏至此处，方便随时重温。
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('home')}
                className="px-3.5 py-1.5 bg-primary text-primary-foreground text-xs font-medium rounded-lg hover:bg-primary/90 transition-colors focus-ring"
              >
                浏览首页内容
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-3">
              {favorites.map((fav) => {
                const item = favoriteToMediaItem(fav);
                return (
                  <div key={fav.targetId} className="min-w-0">
                    <PosterCard
                      id={item.id}
                      name={item.name}
                      imageUrl={item.imageUrl}
                      year={item.year}
                      rating={item.rating}
                      type={item.type}
                      seriesName={item.seriesName}
                      seasonNumber={item.seasonNumber}
                      episodeNumber={item.episodeNumber}
                      onClick={() => handleItemClick(item)}
                      onPlay={() => handleItemPlay(item)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <>
          {libraryErrors.length > 0 && (
            <div className="mb-6 space-y-2" role="alert">
              {libraryErrors.map((e, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2.5 p-3 bg-card border border-border text-foreground rounded-lg text-sm"
                >
                  <AlertCircle size={16} className="text-destructive flex-shrink-0" />
                  <span className="flex-1">{e}</span>
                  <button
                    onClick={() => navigate('/media-sources')}
                    className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 hover:no-underline flex-shrink-0 transition-colors"
                  >
                    前往媒体库
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* 服务端切换分段控制器：多于 1 个服务器时展示 */}
          {servers.length > 1 && (
            <nav className="inline-flex flex-wrap items-center gap-1 mb-8 p-1 rounded-lg bg-muted/60 border border-border" role="tablist" aria-label="服务端切换">
              <button
                type="button"
                role="tab"
                aria-selected={selectedServerId === 'all'}
                onClick={() => handleSelectServer('all')}
                className={`flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors duration-150 focus-ring ${
                  selectedServerId === 'all'
                    ? 'bg-card text-foreground font-semibold shadow-xs border border-border/80'
                    : 'text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent'
                }`}
              >
                <LayoutGrid size={13} />
                全部
              </button>
              {servers.map((srv) => {
                const isSelected = selectedServerId === String(srv.id);
                return (
                  <button
                    key={srv.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelectServer(String(srv.id))}
                    className={`flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors duration-150 focus-ring ${
                      isSelected
                        ? 'bg-card text-foreground font-semibold shadow-xs border border-border/80'
                        : 'text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent'
                    }`}
                  >
                    <Server size={13} />
                    {srv.name}
                  </button>
                );
              })}
            </nav>
          )}

          {isSearching ? (
            <section className="mb-8" aria-label="搜索结果">
              <div className="flex items-center justify-between mb-4 pb-2 border-b border-border">
                <div className="flex items-center gap-2 flex-wrap">
                  <Search size={15} className="text-primary" />
                  <h2 className="text-base font-semibold">
                    搜索结果：<span className="text-primary">"{searchQuery}"</span>
                  </h2>
                  <span className="text-xs text-muted-foreground ml-2">
                    来自媒体源「{activeSearchServer?.name || '指定媒体源'}」· 共 {searchResults.length} 部影片
                  </span>
                </div>
                <button
                  onClick={handleClearSearch}
                  className="flex items-center gap-1 px-2.5 py-1 text-xs bg-card border border-border rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors focus-ring"
                >
                  <X size={12} />
                  退出搜索
                </button>
              </div>

              {searchLoading ? (
                <PosterSkeleton count={8} />
              ) : searchResults.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                  <Film size={36} className="opacity-30 mb-2" />
                  <p className="text-sm">在「{activeSearchServer?.name || '指定媒体源'}」中未找到包含 "{searchQuery}" 的影片</p>
                  <button onClick={handleClearSearch} className="mt-3 text-xs text-primary hover:underline">
                    返回首页内容
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-3">
                  {searchResults.map((item) => (
                    <div key={item.id} className="min-w-0">
                      <PosterCard
                        id={item.id}
                        name={item.name}
                        imageUrl={item.imageUrl}
                        year={item.year}
                        rating={item.rating}
                        type={item.type}
                        seriesName={item.seriesName}
                        seasonNumber={item.seasonNumber}
                        episodeNumber={item.episodeNumber}
                        onClick={() => handleItemClick(item)}
                        onPlay={() => handleItemPlay(item)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : hasContent ? (
            <>
              {/* 媒体库分类入口卡片 */}
              {displayedLibraryRows.length > 0 && (
                <section className="mb-6" aria-label="媒体库分类">
                  <h2 className="text-base font-semibold text-foreground/90 mb-2.5">
                    媒体库
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 [grid-template-columns:repeat(auto-fill,minmax(165px,1fr))]">
                    {displayedLibraryRows.map((row) => (
                      <LibraryCard
                        key={row.viewId}
                        title={row.title}
                        collectionType={row.collectionType}
                        imageUrl={row.viewImageUrl}
                        thumbUrl={row.viewThumbUrl}
                        onClick={() =>
                          navigate(`/library/${row.serverId}/${encodeURIComponent(row.rawViewId)}`, {
                            state: { name: row.title, collectionType: row.collectionType },
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              )}

              {displayedContinueWatching.length > 0 && (
                <HorizontalRow
                  title="继续观看"
                  items={displayedContinueWatching}
                  onItemClick={handleItemClick}
                  onItemPlay={handleItemPlay}
                />
              )}
              {displayedNextUp.length > 0 && (
                <HorizontalRow
                  title="接下来播放"
                  items={displayedNextUp}
                  onItemClick={handleItemClick}
                  onItemPlay={handleItemPlay}
                />
              )}
              {displayedBoxSets.length > 0 && (
                <HorizontalRow
                  title="精选合集"
                  items={displayedBoxSets}
                  onItemClick={handleItemClick}
                  onItemPlay={handleItemPlay}
                />
              )}
              {displayedRecentlyAdded.length > 0 && (
                <HorizontalRow
                  title="最近添加"
                  items={displayedRecentlyAdded}
                  onItemClick={handleItemClick}
                  onItemPlay={handleItemPlay}
                />
              )}
            </>
          ) : (
            <div className="flex flex-col items-center justify-center py-20">
              <p className="text-muted-foreground">暂无媒体数据，服务器可能为空</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
