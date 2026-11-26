import { useState } from 'react';
import { CheckCircle2, Circle, Heart, ListPlus, Plus, X } from 'lucide-react';
import type { VideoPlaylistSummary } from '../../../shared/types/video-playlist';

interface BatchBarProps {
  selectedCount: number;
  totalCount: number;
  playlists: VideoPlaylistSummary[];
  busy: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onMarkPlayed: (played: boolean) => void;
  onBatchFavorite: () => void;
  onAddToPlaylist: (playlistId: number) => void;
  onCreatePlaylistAndAdd: (name: string) => void;
  onExit: () => void;
}

export default function BatchBar({
  selectedCount,
  totalCount,
  playlists,
  busy,
  onSelectAll,
  onClearSelection,
  onMarkPlayed,
  onBatchFavorite,
  onAddToPlaylist,
  onCreatePlaylistAndAdd,
  onExit,
}: BatchBarProps) {
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false);
  const [newName, setNewName] = useState('');

  return (
    <div
      role="region"
      aria-label="批量操作栏"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-2rem)] bg-card border border-border rounded-xl shadow-lg px-4 py-2.5 flex flex-wrap items-center gap-2 text-xs"
    >
      <span className="font-semibold text-foreground mr-1" data-testid="batch-selected-count">
        {`已选 ${selectedCount} / ${totalCount} 项`}
      </span>

      <button
        type="button"
        onClick={selectedCount === totalCount && totalCount > 0 ? onClearSelection : onSelectAll}
        className="px-2.5 py-1 rounded-lg border border-border hover:bg-accent focus-ring"
      >
        {selectedCount === totalCount && totalCount > 0 ? '取消全选' : '全选'}
      </button>

      <button
        type="button"
        disabled={selectedCount === 0 || busy}
        onClick={() => onMarkPlayed(true)}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border hover:bg-accent disabled:opacity-40 focus-ring"
      >
        <CheckCircle2 size={13} />
        标为已看
      </button>

      <button
        type="button"
        disabled={selectedCount === 0 || busy}
        onClick={() => onMarkPlayed(false)}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border hover:bg-accent disabled:opacity-40 focus-ring"
      >
        <Circle size={13} />
        标为未看
      </button>

      <button
        type="button"
        disabled={selectedCount === 0 || busy}
        onClick={onBatchFavorite}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border hover:bg-accent disabled:opacity-40 focus-ring"
      >
        <Heart size={13} />
        批量收藏
      </button>

      <div className="relative">
        <button
          type="button"
          disabled={selectedCount === 0 || busy}
          onClick={() => setPlaylistPickerOpen((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 focus-ring"
        >
          <ListPlus size={13} />
          加入片单
        </button>

        {playlistPickerOpen && (
          <div className="absolute bottom-full mb-2 right-0 w-52 rounded-xl apple-glass-popover p-2 shadow-xl space-y-1 z-50">
            {playlists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => {
                  onAddToPlaylist(pl.id);
                  setPlaylistPickerOpen(false);
                }}
                className="w-full text-left px-2 py-1 rounded hover:bg-accent truncate focus-ring"
              >
                {pl.name} ({pl.itemCount})
              </button>
            ))}
            <form
              className="flex items-center gap-1 pt-1 border-t border-border"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newName.trim()) return;
                onCreatePlaylistAndAdd(newName.trim());
                setNewName('');
                setPlaylistPickerOpen(false);
              }}
            >
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="新建片单…"
                aria-label="批量新建片单"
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
      </div>

      <button
        type="button"
        onClick={onExit}
        aria-label="退出批量管理"
        className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg hover:bg-accent focus-ring ml-1"
      >
        <X size={14} />
      </button>
    </div>
  );
}
