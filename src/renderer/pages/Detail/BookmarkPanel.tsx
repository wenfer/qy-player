import { useCallback, useEffect, useState } from 'react';
import { Bookmark, Check, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

export interface BookmarkItem {
  id: number;
  mediaType: string;
  mediaId: string;
  serverId: number;
  positionSec: number;
  label: string;
  createdAt: number;
}

function formatSec(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export interface BookmarkPanelProps {
  mediaType: string;
  mediaId: string;
  serverId?: number;
  onPlayAt: (positionSec: number) => void;
}

export default function BookmarkPanel({ mediaType, mediaId, serverId = 0, onPlayAt }: BookmarkPanelProps) {
  const addToast = useToastStore((s) => s.addToast);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftLabel, setDraftLabel] = useState('');

  const load = useCallback(async () => {
    if (typeof window.electronAPI?.listBookmarks !== 'function') return;
    try {
      const res = (await window.electronAPI.listBookmarks(mediaType, mediaId, serverId)) as {
        ok: boolean;
        data?: BookmarkItem[];
      };
      if (res?.ok && Array.isArray(res.data)) {
        setBookmarks(res.data);
      }
    } catch {
      setBookmarks([]);
    }
  }, [mediaType, mediaId, serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAddCurrent = useCallback(async () => {
    if (typeof window.electronAPI?.addBookmark !== 'function') return;
    try {
      const res = (await window.electronAPI.addBookmark({
        mediaType,
        mediaId,
        serverId,
        positionSec: -1,
      })) as { ok: boolean; data?: BookmarkItem; error?: { message: string } };
      if (res?.ok && res.data) {
        setBookmarks((prev) => [...prev, res.data!].sort((a, b) => a.positionSec - b.positionSec));
        addToast(`已添加书签 (${formatSec(res.data.positionSec)})`, 'success');
      } else {
        addToast(res?.error?.message ?? '添加书签失败（可在 MPV 内按 B 键打点）', 'info');
      }
    } catch {
      addToast('添加书签失败', 'error');
    }
  }, [mediaType, mediaId, serverId, addToast]);

  const handleJump = useCallback(
    async (bm: BookmarkItem) => {
      try {
        if (typeof window.electronAPI?.jumpBookmark === 'function') {
          const res = (await window.electronAPI.jumpBookmark({
            mediaType,
            mediaId,
            positionSec: bm.positionSec,
          })) as { ok: boolean; data?: { seeked: boolean } };
          if (res?.ok && res.data?.seeked) {
            addToast(`已跳转至 ${formatSec(bm.positionSec)}`, 'success');
            return;
          }
        }
        onPlayAt(bm.positionSec);
      } catch {
        onPlayAt(bm.positionSec);
      }
    },
    [mediaType, mediaId, onPlayAt, addToast]
  );

  const handleSaveRename = useCallback(
    async (id: number) => {
      const clean = draftLabel.trim();
      if (!clean || typeof window.electronAPI?.renameBookmark !== 'function') {
        setEditingId(null);
        return;
      }
      const prev = bookmarks;
      setBookmarks((list) => list.map((b) => (b.id === id ? { ...b, label: clean } : b)));
      setEditingId(null);
      try {
        const res = (await window.electronAPI.renameBookmark(id, clean)) as { ok: boolean };
        if (!res?.ok) {
          setBookmarks(prev);
          addToast('书签重命名失败', 'error');
        }
      } catch {
        setBookmarks(prev);
        addToast('书签重命名失败', 'error');
      }
    },
    [draftLabel, bookmarks, addToast]
  );

  const handleRemove = useCallback(
    async (id: number) => {
      if (typeof window.electronAPI?.removeBookmark !== 'function') return;
      const prev = bookmarks;
      setBookmarks((list) => list.filter((b) => b.id !== id));
      try {
        const res = (await window.electronAPI.removeBookmark(id)) as { ok: boolean };
        if (!res?.ok) {
          setBookmarks(prev);
          addToast('删除书签失败', 'error');
        }
      } catch {
        setBookmarks(prev);
        addToast('删除书签失败', 'error');
      }
    },
    [bookmarks, addToast]
  );

  return (
    <div className="mt-6 bg-card border border-border rounded-xl p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Bookmark size={15} className="text-primary" />
          <span className="text-sm font-semibold">高光书签</span>
          <span className="text-[11px] text-muted-foreground">MPV 内按 B 键打点 · Shift+B 打开书签菜单</span>
        </div>
        <button
          type="button"
          onClick={() => void handleAddCurrent()}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-secondary border border-border hover:bg-accent transition-colors focus-ring"
        >
          <Plus size={12} />
          在当前位置打点
        </button>
      </div>

      {bookmarks.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无书签。播放视频时在 MPV 窗口按 B 键即可快速记录当前时间点。</p>
      ) : (
        <div className="space-y-1.5">
          {bookmarks.map((bm) => (
            <div
              key={bm.id}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-secondary/40 border border-border/70 text-xs"
            >
              {editingId === bm.id ? (
                <div className="flex items-center gap-1.5 flex-1 min-w-0">
                  <span className="font-mono text-primary font-medium flex-shrink-0">{formatSec(bm.positionSec)}</span>
                  <input
                    type="text"
                    value={draftLabel}
                    onChange={(e) => setDraftLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveRename(bm.id);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    aria-label="编辑书签名称"
                    className="flex-1 min-w-0 px-2 py-0.5 rounded border border-border bg-background text-foreground text-xs focus-ring"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveRename(bm.id)}
                    aria-label="保存书签名称"
                    className="p-1 text-emerald-500 hover:bg-accent rounded focus-ring"
                  >
                    <Check size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    aria-label="取消重命名"
                    className="p-1 text-muted-foreground hover:bg-accent rounded focus-ring"
                  >
                    <X size={13} />
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleJump(bm)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left hover:text-primary transition-colors focus-ring rounded"
                  >
                    <Play size={11} className="text-primary flex-shrink-0" />
                    <span className="font-mono text-primary font-medium flex-shrink-0">
                      {formatSec(bm.positionSec)}
                    </span>
                    <span className="truncate">{bm.label}</span>
                  </button>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(bm.id);
                        setDraftLabel(bm.label);
                      }}
                      aria-label={`重命名 ${bm.label}`}
                      className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent rounded focus-ring"
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemove(bm.id)}
                      aria-label={`删除 ${bm.label}`}
                      className="p-1 text-muted-foreground hover:text-destructive hover:bg-accent rounded focus-ring"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
