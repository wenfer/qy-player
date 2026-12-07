import { useEffect } from 'react';
import { Play, Trash2, X } from 'lucide-react';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { formatDuration } from '../../utils/format';

export interface MusicQueueDrawerProps {
  onClose: () => void;
}

const fmtDuration = (sec: number | null): string => formatDuration(sec, { forceMinutes: true });

/**
 * 播放队列抽屉（QYP4-021）：查看当前播放队列、点播切曲、移除条目；双引擎行为一致。
 */
export default function MusicQueueDrawer({ onClose }: MusicQueueDrawerProps) {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const queueSnapshot = useMusicPlaybackStore((s) => s.queueSnapshot);
  const serverQueue = useMusicPlaybackStore((s) => s.serverQueue);
  const mpvQueue = useMusicPlaybackStore((s) => s.mpvQueue);
  const queueIndex = useMusicPlaybackStore((s) => s.queueIndex);
  const serverIndex = useMusicPlaybackStore((s) => s.serverIndex);
  const mpvQueueIndex = useMusicPlaybackStore((s) => s.mpvQueueIndex);
  const playQueueAt = useMusicPlaybackStore((s) => s.playQueueAt);
  const removeFromQueue = useMusicPlaybackStore((s) => s.removeFromQueue);

  const items =
    engine === 'webaudio'
      ? queueSnapshot.map((t) => ({
          key: `${t.id}-${t.mediaId}`,
          title: t.title,
          artist: t.artist,
          duration: t.duration,
        }))
      : serverQueue.length > 0
        ? serverQueue.map((t, i) => ({
            key: `srv-${t.serverId ?? 0}-${t.itemId ?? i}-${i}`,
            title: t.title,
            artist: t.artist,
            duration: t.duration,
          }))
        : mpvQueue.map((t, i) => ({
            key: `mpv-${t.sourceId}-${t.trackId}-${i}`,
            title: t.title,
            artist: t.artist,
            duration: t.duration,
          }));

  const activeIndex =
    engine === 'webaudio' ? queueIndex : serverQueue.length > 0 ? serverIndex : mpvQueueIndex;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      role="region"
      aria-label="播放队列"
      className="fixed bottom-44 right-4 z-50 w-[min(360px,calc(100vw-2rem))] max-h-[52vh] bg-card border border-border rounded-xl shadow-lg flex flex-col"
    >
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border flex-shrink-0">
        <div>
          <p className="text-xs font-semibold">播放队列</p>
          <p className="text-[10px] text-muted-foreground">共 {items.length} 首</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭播放队列"
          className="p-1.5 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2">
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground py-8 text-center">当前播放队列为空</p>
        ) : (
          <ul className="space-y-1">
            {items.map((item, idx) => {
              const isCurrent = idx === activeIndex;
              return (
                <li
                  key={item.key}
                  style={{ contentVisibility: 'auto', containIntrinsicSize: '0 44px' }}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors ${
                    isCurrent ? 'bg-accent text-foreground font-medium' : 'hover:bg-accent/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void playQueueAt(idx)}
                    aria-label={`播放第 ${idx + 1} 首 ${item.title}`}
                    className="flex-1 min-w-0 flex items-center gap-2 text-left focus-ring rounded"
                  >
                    <span className="w-5 text-[10px] text-muted-foreground text-right flex-shrink-0">
                      {isCurrent ? <Play size={11} className="inline text-primary fill-primary" /> : idx + 1}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs truncate">{item.title}</span>
                      {item.artist && <span className="block text-[10px] text-muted-foreground truncate">{item.artist}</span>}
                    </span>
                  </button>
                  <span className="text-[10px] text-muted-foreground flex-shrink-0">
                    {fmtDuration(item.duration)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void removeFromQueue(idx)}
                    aria-label={`从队列移除 ${item.title}`}
                    className="p-1 rounded hover:bg-destructive/15 text-muted-foreground hover:text-destructive focus-ring flex-shrink-0"
                  >
                    <Trash2 size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
