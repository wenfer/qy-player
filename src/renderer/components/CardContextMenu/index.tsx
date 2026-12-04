import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Circle, Eraser, Heart, ListPlus, Play, Plus, RotateCcw } from 'lucide-react';
import type { VideoPlaylistSummary } from '../../../shared/types/video-playlist';

export interface CardContextMenuProps {
  x: number;
  y: number;
  title: string;
  isPlayed?: boolean;
  isFavorite?: boolean;
  playlists: VideoPlaylistSummary[];
  onClose: () => void;
  onPlayNow: () => void;
  onPlayFromStart: () => void;
  onTogglePlayed: () => void;
  onToggleFavorite: () => void;
  onAddToPlaylist: (playlistId: number) => void;
  onCreatePlaylistAndAdd: (name: string) => void;
  onClearProgress: () => void;
}

export default function CardContextMenu({
  x,
  y,
  title,
  isPlayed = false,
  isFavorite = false,
  playlists,
  onClose,
  onPlayNow,
  onPlayFromStart,
  onTogglePlayed,
  onToggleFavorite,
  onAddToPlaylist,
  onCreatePlaylistAndAdd,
  onClearProgress,
}: CardContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [showPlaylistSub, setShowPlaylistSub] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    menuRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [onClose]);

  const left = typeof window !== 'undefined' ? Math.min(x, Math.max(8, window.innerWidth - 230)) : x;
  const top = typeof window !== 'undefined' ? Math.min(y, Math.max(8, window.innerHeight - 320)) : y;

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      aria-label={`${title} 操作菜单`}
      style={{ left, top }}
      className="fixed z-[60] w-52 rounded-xl apple-glass-popover p-1.5 text-xs text-foreground shadow-xl focus:outline-none"
    >
      <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground truncate border-b border-border mb-1">
        {title}
      </div>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPlayNow();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-accent text-left focus-ring"
      >
        <Play size={13} />
        <span>立即播放</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPlayFromStart();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-accent text-left focus-ring"
      >
        <RotateCcw size={13} />
        <span>从头播放</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onTogglePlayed();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-accent text-left focus-ring"
      >
        {isPlayed ? <Circle size={13} /> : <CheckCircle2 size={13} />}
        <span>{isPlayed ? '标记为未看' : '标记为已看'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleFavorite();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-accent text-left focus-ring"
      >
        <Heart size={13} className={isFavorite ? 'fill-rose-500 text-rose-500' : ''} />
        <span>{isFavorite ? '取消收藏' : '加入收藏'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        aria-expanded={showPlaylistSub}
        onClick={() => setShowPlaylistSub((v) => !v)}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-accent text-left focus-ring"
      >
        <ListPlus size={13} />
        <span>加入影视片单</span>
      </button>

      {showPlaylistSub && (
        <div className="my-1 ml-2 pl-2 border-l border-border space-y-1 max-h-40 overflow-y-auto">
          {playlists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              onClick={() => {
                onAddToPlaylist(pl.id);
                onClose();
              }}
              className="w-full text-left px-2 py-1 rounded hover:bg-accent truncate focus-ring"
            >
              {pl.name} ({pl.itemCount})
            </button>
          ))}
          <form
            className="flex items-center gap-1 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newPlaylistName.trim()) return;
              onCreatePlaylistAndAdd(newPlaylistName.trim());
              setNewPlaylistName('');
              onClose();
            }}
          >
            <input
              type="text"
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              placeholder="新建片单…"
              aria-label="新建片单名称"
              className="min-w-0 flex-1 px-1.5 py-1 bg-secondary border border-border rounded text-[11px] focus-ring"
            />
            <button
              type="submit"
              aria-label="创建并加入"
              className="p-1 bg-primary text-primary-foreground rounded focus-ring"
            >
              <Plus size={11} />
            </button>
          </form>
        </div>
      )}

      <div className="my-1 border-t border-border" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClearProgress();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-destructive/10 text-destructive text-left focus-ring"
      >
        <Eraser size={13} />
        <span>清除播放进度</span>
      </button>
    </div>
  );
}
