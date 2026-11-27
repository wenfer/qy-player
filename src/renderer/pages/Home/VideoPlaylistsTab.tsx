import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Edit2,
  Film,
  ListVideo,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { VideoPlaylistItem, VideoPlaylistSummary } from '../../../shared/types/video-playlist';
import type { MediaItem } from '../../components/HorizontalRow';
import { useToastStore } from '../../stores/toast-store';
import { useAutoNextStore } from '../../stores/auto-next-store';
import { usePlayItem } from '../../hooks/use-play-item';

function playlistItemToMediaItem(it: VideoPlaylistItem): MediaItem {
  const isCatalog = it.provider === 'catalog' || it.provider === 'local' || it.provider === 'webdav';
  return {
    id: it.itemId,
    name: it.title,
    imageUrl: it.imageUrl ?? undefined,
    year: it.year ?? undefined,
    rating: it.rating ?? undefined,
    type: it.itemType ?? 'Movie',
    serverId: it.serverId ?? 0,
    serverType: it.provider,
    seriesName: it.seriesName ?? undefined,
    seasonNumber: it.seasonNumber ?? undefined,
    episodeNumber: it.episodeNumber ?? undefined,
    ...(isCatalog
      ? { catalogRef: { provider: 'catalog', sourceId: Number(it.serverId ?? 0), itemId: it.itemId } }
      : {}),
  };
}

export default function VideoPlaylistsTab() {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const playItem = usePlayItem();

  const [playlists, setPlaylists] = useState<VideoPlaylistSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [items, setItems] = useState<VideoPlaylistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const loadPlaylists = useCallback(async () => {
    if (typeof window.electronAPI?.listVideoPlaylists !== 'function') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = (await window.electronAPI.listVideoPlaylists()) as {
        ok: boolean;
        data?: VideoPlaylistSummary[];
        error?: { message: string };
      };
      if (!res.ok) throw new Error(res.error?.message ?? '加载片单失败');
      const list = res.data ?? [];
      setPlaylists(list);
      setSelectedId((prev) => (prev && list.some((p) => p.id === prev) ? prev : list[0]?.id ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载片单失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadItems = useCallback(async (playlistId: number | null) => {
    if (!playlistId || typeof window.electronAPI?.getVideoPlaylistItems !== 'function') {
      setItems([]);
      return;
    }
    try {
      const res = (await window.electronAPI.getVideoPlaylistItems(playlistId)) as {
        ok: boolean;
        data?: VideoPlaylistItem[];
      };
      if (res.ok) setItems(res.data ?? []);
    } catch {
      setItems([]);
    }
  }, []);

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  useEffect(() => {
    void loadItems(selectedId);
  }, [selectedId, loadItems]);

  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      const res = (await window.electronAPI.createVideoPlaylist(trimmed)) as {
        ok: boolean;
        data?: VideoPlaylistSummary;
        error?: { message: string };
      };
      if (!res.ok || !res.data) throw new Error(res.error?.message ?? '创建失败');
      setPlaylists((prev) => [res.data!, ...prev]);
      setSelectedId(res.data.id);
      setNewName('');
      addToast(`已创建片单「${trimmed}」`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : '创建片单失败', 'error');
    }
  };

  const handleRename = async (id: number): Promise<void> => {
    const trimmed = renameText.trim();
    if (!trimmed) return;
    const prev = playlists;
    setPlaylists((list) => list.map((p) => (p.id === id ? { ...p, name: trimmed } : p)));
    setRenamingId(null);
    try {
      const res = (await window.electronAPI.renameVideoPlaylist(id, trimmed)) as {
        ok: boolean;
        error?: { message: string };
      };
      if (!res.ok) throw new Error(res.error?.message ?? '重命名失败');
      addToast('已重命名片单', 'success');
    } catch (err) {
      setPlaylists(prev);
      addToast(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleDelete = async (id: number): Promise<void> => {
    const prev = playlists;
    setPlaylists((list) => list.filter((p) => p.id !== id));
    if (selectedId === id) {
      const next = prev.find((p) => p.id !== id)?.id ?? null;
      setSelectedId(next);
    }
    try {
      const res = (await window.electronAPI.deleteVideoPlaylist(id)) as { ok: boolean };
      if (!res.ok) throw new Error('删除失败');
      addToast('已删除片单', 'success');
    } catch {
      setPlaylists(prev);
      addToast('删除片单失败', 'error');
    }
  };

  const handleReorder = async (from: number, to: number): Promise<void> => {
    if (!selectedId || from === to || to < 0 || to >= items.length) return;
    const prev = items;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setItems(next.map((it, idx) => ({ ...it, position: idx })));
    try {
      const res = (await window.electronAPI.reorderVideoPlaylistItem(selectedId, from, to)) as { ok: boolean };
      if (!res.ok) throw new Error('排序保存失败');
    } catch {
      setItems(prev);
      addToast('片单排序保存失败，已回滚', 'error');
    }
  };

  const handleRemoveItem = async (position: number): Promise<void> => {
    if (!selectedId) return;
    const prev = items;
    setItems((list) =>
      list.filter((it) => it.position !== position).map((it, idx) => ({ ...it, position: idx }))
    );
    try {
      const res = (await window.electronAPI.removeFromVideoPlaylist(selectedId, position)) as { ok: boolean };
      if (!res.ok) throw new Error('移除失败');
      setPlaylists((list) =>
        list.map((p) => (p.id === selectedId ? { ...p, itemCount: Math.max(0, p.itemCount - 1) } : p))
      );
      addToast('已从片单移除', 'success');
    } catch {
      setItems(prev);
      addToast('移除失败', 'error');
    }
  };

  const registerPlaylistAutoNext = useCallback((playlistItems: VideoPlaylistItem[]) => {
    if (playlistItems.length === 0) return;
    useAutoNextStore.getState().setProvider(async (media, direction) => {
      const idx = playlistItems.findIndex(
        (it) => String(it.itemId) === String(media.mediaId) || it.targetId === media.mediaId
      );
      if (idx === -1) return null;
      const nextIdx = direction === 'prev' ? idx - 1 : idx + 1;
      const target = playlistItems[nextIdx];
      if (!target) return null;
      return {
        itemId: target.itemId,
        title: target.title,
        provider: target.provider,
        serverId: target.serverId ?? undefined,
      };
    });
  }, []);

  const handlePlayItem = (it: VideoPlaylistItem): void => {
    registerPlaylistAutoNext(items);
    const media = playlistItemToMediaItem(it);
    void playItem(media);
  };

  if (loading) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground" role="status">
        加载影视片单中…
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="flex flex-col items-center justify-center py-16 text-center">
        <AlertCircle size={36} className="text-destructive mb-3" />
        <p className="text-sm text-muted-foreground mb-4">{error}</p>
        <button
          type="button"
          onClick={() => void loadPlaylists()}
          className="px-4 py-2 bg-primary text-primary-foreground text-xs rounded-lg focus-ring"
        >
          重试
        </button>
      </div>
    );
  }

  const activePlaylist = playlists.find((p) => p.id === selectedId) ?? null;

  return (
    <section aria-label="影视片单" className="py-2 flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={(e) => void handleCreate(e)} className="flex items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="新建影视片单名称…"
            aria-label="新建影视片单名称"
            className="px-3 py-1.5 text-xs bg-card border border-border rounded-lg focus-ring"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="inline-flex items-center gap-1 px-3 py-1.5 bg-primary text-primary-foreground text-xs font-medium rounded-lg hover:bg-primary/90 disabled:opacity-50 focus-ring"
          >
            <Plus size={13} />
            新建片单
          </button>
        </form>
      </div>

      {playlists.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[40vh] text-center">
          <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center text-muted-foreground mb-3">
            <ListVideo size={24} />
          </div>
          <h3 className="text-sm font-semibold mb-1">暂无影视片单</h3>
          <p className="text-xs text-muted-foreground max-w-sm">
            创建片单或在影片卡片右键菜单点击「加入影视片单」，即可整理待看合集。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] gap-4">
          <div className="space-y-1.5">
            {playlists.map((pl) => {
              const active = pl.id === selectedId;
              return (
                <div
                  key={pl.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                    active ? 'bg-primary/10 border-primary/30 text-primary' : 'bg-card border-border hover:bg-accent'
                  }`}
                >
                  {renamingId === pl.id ? (
                    <form
                      className="flex-1 flex items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleRename(pl.id);
                      }}
                    >
                      <input
                        type="text"
                        value={renameText}
                        onChange={(e) => setRenameText(e.target.value)}
                        aria-label="重命名片单"
                        className="min-w-0 flex-1 px-1.5 py-0.5 text-xs bg-background border border-border rounded text-foreground focus-ring"
                        autoFocus
                      />
                      <button type="submit" className="text-[11px] px-1.5 py-0.5 bg-primary text-primary-foreground rounded">
                        保存
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setSelectedId(pl.id)}
                        className="flex-1 text-left min-w-0 focus-ring rounded"
                      >
                        <div className="text-xs font-medium truncate">{pl.name}</div>
                        <div className="text-[10px] text-muted-foreground">{pl.itemCount} 部</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(pl.id);
                          setRenameText(pl.name);
                        }}
                        aria-label={`重命名 ${pl.name}`}
                        className="p-1 text-muted-foreground hover:text-foreground rounded focus-ring"
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(pl.id)}
                        aria-label={`删除片单 ${pl.name}`}
                        className="p-1 text-muted-foreground hover:text-destructive rounded focus-ring"
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div className="bg-card border border-border rounded-xl p-4">
            {activePlaylist && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-border">
                <div>
                  <h2 className="text-base font-semibold">{activePlaylist.name}</h2>
                  <p className="text-xs text-muted-foreground">{items.length} 部影片</p>
                </div>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handlePlayItem(items[0])}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-primary-foreground text-xs font-medium rounded-lg hover:bg-primary/90 focus-ring"
                  >
                    <Play size={13} fill="currentColor" />
                    顺序播放
                  </button>
                )}
              </div>
            )}

            {items.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                该片单暂无内容
              </div>
            ) : (
              <div className="space-y-2">
                {items.map((it, idx) => (
                  <div
                    key={`${it.targetId}-${it.position}`}
                    draggable
                    onDragStart={() => setDragIndex(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIndex !== null && dragIndex !== idx) {
                        void handleReorder(dragIndex, idx);
                      }
                      setDragIndex(null);
                    }}
                    className="flex items-center gap-3 p-2 rounded-lg border border-border bg-background/50 hover:border-primary/40 transition-colors"
                  >
                    <span className="text-xs text-muted-foreground w-5 text-center tabular-nums">{idx + 1}</span>
                    <div className="w-9 h-12 rounded bg-muted overflow-hidden flex-shrink-0 flex items-center justify-center">
                      {it.imageUrl ? (
                        <img src={it.imageUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <Film size={14} className="text-muted-foreground/40" />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (it.provider === 'catalog') {
                          navigate(`/browse/${it.serverId ?? 0}/item/${it.itemId}`);
                        } else {
                          navigate(`/detail/${it.provider}/${it.serverId ?? 0}/${it.itemId}`);
                        }
                      }}
                      className="flex-1 min-w-0 text-left focus-ring rounded"
                    >
                      <div className="text-xs font-medium truncate">{it.title}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {[it.year, it.seriesName].filter(Boolean).join(' · ') || it.provider}
                      </div>
                    </button>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleReorder(idx, idx - 1)}
                        aria-label={`上移 ${it.title}`}
                        className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 rounded focus-ring"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === items.length - 1}
                        onClick={() => void handleReorder(idx, idx + 1)}
                        aria-label={`下移 ${it.title}`}
                        className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 rounded focus-ring"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePlayItem(it)}
                        aria-label={`播放 ${it.title}`}
                        className="p-1.5 text-primary hover:bg-primary/10 rounded focus-ring"
                      >
                        <Play size={13} fill="currentColor" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveItem(it.position)}
                        aria-label={`移除 ${it.title}`}
                        className="p-1 text-muted-foreground hover:text-destructive rounded focus-ring"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
