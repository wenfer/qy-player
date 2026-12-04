import { useCallback, useRef, useState } from 'react';
import type { MediaItem } from '../components/HorizontalRow';
import type { CardContextMenuProps } from '../components/CardContextMenu';
import type { VideoPlaylistSummary, VideoPlaylistItemInput } from '../../shared/types/video-playlist';
import { makeFavoriteTargetId } from '../../shared/types';
import { useToastStore } from '../stores/toast-store';
import { usePlayItem } from './use-play-item';

export interface UseCardContextMenuOptions {
  onFavoriteChanged?: (item: MediaItem, isFavorite: boolean) => void;
  onProgressCleared?: (item: MediaItem) => void;
  onPlayedChanged?: (item: MediaItem, played: boolean) => void;
}

function resolveRefParts(item: MediaItem): {
  provider: string;
  serverId: number | undefined;
  itemId: string;
  targetId: string;
  supportsProgressMutation: boolean;
} {
  if (item.catalogRef) {
    const p = item.catalogRef.provider;
    if (p === 'openlist' || p === 'webdav-tree' || p === '115') {
      return {
        provider: p,
        serverId: item.catalogRef.sourceId,
        itemId: String(item.catalogRef.itemId),
        targetId: makeFavoriteTargetId(p, item.catalogRef.sourceId, item.catalogRef.itemId),
        supportsProgressMutation: false,
      };
    }
    const sourceId = 'sourceId' in item.catalogRef ? item.catalogRef.sourceId : item.serverId;
    return {
      provider: 'catalog',
      serverId: sourceId,
      itemId: String(item.catalogRef.itemId),
      targetId: makeFavoriteTargetId('catalog', sourceId, item.catalogRef.itemId),
      supportsProgressMutation: true,
    };
  }
  const provider = item.serverType || 'jellyfin';
  const isOnlineServer = provider === 'jellyfin' || provider === 'emby';
  return {
    provider,
    serverId: item.serverId,
    itemId: item.id,
    targetId: makeFavoriteTargetId(provider, item.serverId ?? 0, item.id),
    supportsProgressMutation: isOnlineServer && typeof item.serverId === 'number' && item.serverId > 0,
  };
}

function toPlaylistInput(item: MediaItem): VideoPlaylistItemInput {
  const ref = resolveRefParts(item);
  return {
    targetId: ref.targetId,
    provider: ref.provider,
    serverId: ref.serverId ?? null,
    itemId: ref.itemId,
    title: item.name,
    imageUrl: item.imageUrl ?? null,
    itemType: item.type,
    year: item.year ?? null,
    rating: item.rating ?? null,
    seriesName: item.seriesName ?? null,
    seasonNumber: item.seasonNumber ?? null,
    episodeNumber: item.episodeNumber ?? null,
  };
}

export function useCardContextMenu(opts: UseCardContextMenuOptions = {}) {
  const addToast = useToastStore((s) => s.addToast);
  const playItem = usePlayItem();

  const [menuState, setMenuState] = useState<{ item: MediaItem; x: number; y: number } | null>(null);
  const [playlists, setPlaylists] = useState<VideoPlaylistSummary[]>([]);
  const [favSet, setFavSet] = useState<Set<string>>(() => new Set());
  const [playedMap, setPlayedMap] = useState<Record<string, boolean>>({});
  const loadedRef = useRef(false);

  const ensureLoaded = useCallback(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;

    if (typeof window.electronAPI?.listFavorites === 'function') {
      void Promise.resolve(window.electronAPI.listFavorites())
        .then((res) => {
          if (res?.ok && Array.isArray(res.data)) {
            setFavSet(new Set(res.data.map((f) => f.targetId)));
          }
        })
        .catch(() => undefined);
    }

    if (typeof window.electronAPI?.listVideoPlaylists === 'function') {
      void Promise.resolve(window.electronAPI.listVideoPlaylists())
        .then((res) => {
          const typed = res as { ok?: boolean; data?: VideoPlaylistSummary[] } | undefined;
          if (typed?.ok && Array.isArray(typed.data)) {
            setPlaylists(typed.data);
          }
        })
        .catch(() => undefined);
    }
  }, []);

  const openContextMenu = useCallback(
    (item: MediaItem, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      ensureLoaded();
      setMenuState({ item, x: e.clientX, y: e.clientY });
    },
    [ensureLoaded]
  );

  const openContextMenuAtAnchor = useCallback(
    (item: MediaItem, anchorEl: HTMLElement) => {
      ensureLoaded();
      const rect = anchorEl.getBoundingClientRect();
      setMenuState({ item, x: rect.left, y: rect.bottom + 4 });
    },
    [ensureLoaded]
  );

  const handleTogglePlayed = useCallback(
    async (item: MediaItem, nextPlayed: boolean) => {
      const ref = resolveRefParts(item);
      if (!ref.supportsProgressMutation) {
        addToast('该来源暂不支持标记观看状态', 'info');
        return;
      }
      const prevPlayed = playedMap[item.id] ?? false;
      setPlayedMap((m) => ({ ...m, [item.id]: nextPlayed }));
      try {
        const res = (nextPlayed
          ? await window.electronAPI.markItemPlayed({
              serverId: ref.serverId,
              itemId: ref.itemId,
              provider: ref.provider,
            })
          : await window.electronAPI.markItemUnplayed({
              serverId: ref.serverId,
              itemId: ref.itemId,
              provider: ref.provider,
            })) as { ok: boolean; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '操作失败');
        opts.onPlayedChanged?.(item, nextPlayed);
        addToast(nextPlayed ? '已标记为已看' : '已标记为未看', 'success');
      } catch (e) {
        setPlayedMap((m) => ({ ...m, [item.id]: prevPlayed }));
        addToast(`操作失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [playedMap, addToast, opts]
  );

  const handleToggleFavorite = useCallback(
    async (item: MediaItem) => {
      if (typeof window.electronAPI?.toggleFavorite !== 'function') return;
      const ref = resolveRefParts(item);
      const wasFav = favSet.has(ref.targetId);
      const prevSet = new Set(favSet);
      const nextSet = new Set(favSet);
      if (wasFav) nextSet.delete(ref.targetId);
      else nextSet.add(ref.targetId);
      setFavSet(nextSet);
      try {
        const res = await window.electronAPI.toggleFavorite({
          targetId: ref.targetId,
          provider: ref.provider,
          serverId: ref.serverId,
          itemId: ref.itemId,
          title: item.name,
          imageUrl: item.imageUrl,
          itemType: item.type,
          year: item.year,
          rating: item.rating,
          seriesName: item.seriesName,
          seasonNumber: item.seasonNumber,
          episodeNumber: item.episodeNumber,
        });
        if (!res.ok) throw new Error(res.error.message);
        opts.onFavoriteChanged?.(item, res.data.isFavorite);
        addToast(res.data.isFavorite ? '已加入收藏' : '已取消收藏', 'success');
      } catch (e) {
        setFavSet(prevSet);
        addToast(`收藏失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [favSet, addToast, opts]
  );

  const handleAddToPlaylist = useCallback(
    async (playlistId: number, item: MediaItem) => {
      if (typeof window.electronAPI?.addToVideoPlaylist !== 'function') return;
      try {
        const res = (await window.electronAPI.addToVideoPlaylist(playlistId, [
          toPlaylistInput(item),
        ])) as { ok: boolean; data?: { added: number }; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '加入片单失败');
        const added = res.data?.added ?? 0;
        setPlaylists((prev) =>
          prev.map((p) => (p.id === playlistId ? { ...p, itemCount: p.itemCount + added } : p))
        );
        addToast(added > 0 ? '已加入片单' : '片单中已包含此影片', 'success');
      } catch (e) {
        addToast(`加入片单失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [addToast]
  );

  const handleCreatePlaylistAndAdd = useCallback(
    async (name: string, item: MediaItem) => {
      if (typeof window.electronAPI?.createVideoPlaylist !== 'function') return;
      try {
        const created = (await window.electronAPI.createVideoPlaylist(name)) as {
          ok: boolean;
          data?: VideoPlaylistSummary;
          error?: { message: string };
        };
        if (!created.ok || !created.data) throw new Error(created.error?.message ?? '创建失败');
        setPlaylists((prev) => [created.data!, ...prev]);
        await handleAddToPlaylist(created.data.id, item);
      } catch (e) {
        addToast(`创建片单失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [handleAddToPlaylist, addToast]
  );

  const handleClearProgress = useCallback(
    async (item: MediaItem) => {
      if (typeof window.electronAPI?.clearItemProgress !== 'function') return;
      const ref = resolveRefParts(item);
      if (!ref.supportsProgressMutation) {
        addToast('该来源暂不支持清除进度', 'info');
        return;
      }
      try {
        const res = (await window.electronAPI.clearItemProgress({
          provider: ref.provider,
          itemId: ref.itemId,
          sourceId: ref.serverId,
        })) as { ok: boolean; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '清除失败');
        setPlayedMap((m) => ({ ...m, [item.id]: false }));
        opts.onProgressCleared?.(item);
        addToast('已清除播放进度', 'success');
      } catch (e) {
        addToast(`清除失败: ${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    },
    [addToast, opts]
  );

  const contextMenuProps: CardContextMenuProps | null = menuState
    ? (() => {
        const item = menuState.item;
        const ref = resolveRefParts(item);
        const isPlayed = Boolean(
          playedMap[item.id] ??
            item.catalogProgress?.isFinished ??
            (item.progress !== undefined && item.progress >= 0.9)
        );
        return {
          x: menuState.x,
          y: menuState.y,
          title: item.name,
          isPlayed,
          isFavorite: favSet.has(ref.targetId),
          playlists,
          onClose: () => setMenuState(null),
          onPlayNow: () => void playItem(item),
          onPlayFromStart: () => void playItem(item, 'direct', 0),
          onTogglePlayed: () => void handleTogglePlayed(item, !isPlayed),
          onToggleFavorite: () => void handleToggleFavorite(item),
          onAddToPlaylist: (pid) => void handleAddToPlaylist(pid, item),
          onCreatePlaylistAndAdd: (name) => void handleCreatePlaylistAndAdd(name, item),
          onClearProgress: () => void handleClearProgress(item),
        };
      })()
    : null;

  return {
    openContextMenu,
    openContextMenuAtAnchor,
    contextMenuProps,
  };
}
