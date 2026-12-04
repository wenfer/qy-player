import { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { MusicTrackRow } from '../../../shared/types/music';
import { useToastStore } from '../../stores/toast-store';

export interface AddToPlaylistModalProps {
  track: MusicTrackRow;
  onClose: () => void;
}

export default function AddToPlaylistModal({ track, onClose }: AddToPlaylistModalProps) {
  const addToast = useToastStore((s) => s.addToast);
  const [playlists, setPlaylists] = useState<Array<{ id: number; name: string; track_count: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = (await window.electronAPI.listPlaylists()) as {
          ok: boolean;
          data?: { playlists: Array<{ id: number; name: string; track_count: number }> };
        };
        if (!cancelled) {
          setPlaylists(res?.ok ? res.data?.playlists ?? [] : []);
        }
      } catch {
        if (!cancelled) {
          setPlaylists([]);
          addToast('加载歌单列表失败', 'error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [addToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const addTrack = useCallback(
    async (playlistId: number) => {
      try {
        const ref = `music:${track.source_id}:${track.id}`;
        const res = (await window.electronAPI.addToPlaylist(playlistId, [ref])) as {
          ok: boolean;
          data?: { added: number };
          error?: { message: string };
        };
        if (!res.ok) throw new Error(res.error?.message ?? '加入歌单失败');
        const added = res.data?.added ?? 0;
        addToast(added > 0 ? '已加入歌单' : '歌单中已包含该曲目', 'success');
        onClose();
      } catch (e) {
        addToast(e instanceof Error ? e.message : '加入歌单失败', 'error');
      }
    },
    [track.source_id, track.id, addToast, onClose]
  );

  const handleCreateAndAdd = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const name = newPlaylistName.trim();
      if (!name) return;
      try {
        const created = (await window.electronAPI.createPlaylist(name)) as {
          ok: boolean;
          data?: { id: number };
          error?: { message: string };
        };
        if (!created.ok || !created.data?.id) {
          throw new Error(created.error?.message ?? '创建歌单失败');
        }
        await addTrack(created.data.id);
      } catch (err) {
        addToast(err instanceof Error ? err.message : '创建歌单失败', 'error');
      }
    },
    [newPlaylistName, addTrack, addToast]
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="加入歌单"
        className="bg-card border border-border rounded-2xl w-full max-w-xs p-4 shadow-2xl space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">加入歌单</h3>
            <p className="text-xs text-muted-foreground truncate mt-0.5">{track.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground focus-ring"
          >
            <X size={15} />
          </button>
        </div>

        <div className="max-h-48 overflow-y-auto space-y-1">
          {loading ? (
            <p className="text-xs text-muted-foreground py-4 text-center">加载中...</p>
          ) : playlists.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">暂无歌单，可在下方新建</p>
          ) : (
            playlists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => void addTrack(pl.id)}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs hover:bg-accent text-left focus-ring"
              >
                <span className="truncate font-medium">{pl.name}</span>
                <span className="text-[11px] text-muted-foreground flex-shrink-0 ml-2">
                  {pl.track_count} 首
                </span>
              </button>
            ))
          )}
        </div>

        <form onSubmit={(e) => void handleCreateAndAdd(e)} className="flex items-center gap-1.5 pt-2 border-t border-border">
          <input
            type="text"
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            placeholder="新建歌单名称..."
            aria-label="新建歌单名称"
            className="min-w-0 flex-1 px-2.5 py-1.5 bg-secondary border border-border rounded-lg text-xs focus-ring"
          />
          <button
            type="submit"
            disabled={!newPlaylistName.trim()}
            aria-label="创建并加入"
            className="p-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 focus-ring"
          >
            <Plus size={14} />
          </button>
        </form>
      </div>
    </div>
  );
}
