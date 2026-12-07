import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { formatDuration } from '../../utils/format';

export interface PlaybackProgressBarProps {
  variant?: 'bar' | 'range';
  timeClassName?: string;
}

const fmt = (sec: number): string => formatDuration(sec, { emptyText: '0:00', forceMinutes: true });

/**
 * 统一播放进度条：
 * - `bar`：可点击 + 键盘方向键/Home/End 跳转的自绘进度条（MusicMiniBar 使用，直接返回 role="slider" 以保持相邻兄弟结构）。
 * - `range`：带左右时间戳的跟手拖拽滑块（CompactPlayer 与 ImmersiveMusicView 共用）。
 */
export default function PlaybackProgressBar({
  variant = 'bar',
  timeClassName = 'text-[10px] text-muted-foreground tabular-nums w-9',
}: PlaybackProgressBarProps) {
  const position = useMusicPlaybackStore((s) => s.position);
  const duration = useMusicPlaybackStore((s) => s.duration);
  const seek = useMusicPlaybackStore((s) => s.seek);

  const progressRef = useRef<HTMLDivElement>(null);
  const [dragPos, setDragPos] = useState<number | null>(null);

  const seekToRatio = useCallback((ratio: number): void => {
    const s = useMusicPlaybackStore.getState();
    if (s.duration <= 0) return;
    s.seek(Math.max(0, Math.min(1, ratio)) * s.duration);
  }, []);

  const handleBarClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>): void => {
      const rect = progressRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return;
      seekToRatio((e.clientX - rect.left) / rect.width);
    },
    [seekToRatio]
  );

  const handleBarKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>): void => {
      const { position: curPos, duration: curDur } = useMusicPlaybackStore.getState();
      if (curDur <= 0) return;
      const step = e.shiftKey ? 30 : 5;
      const clamp = (v: number): number => Math.max(0, Math.min(curDur, v));
      if (e.key === 'ArrowLeft') seekToRatio(clamp(curPos - step) / curDur);
      else if (e.key === 'ArrowRight') seekToRatio(clamp(curPos + step) / curDur);
      else if (e.key === 'Home') seekToRatio(0);
      else if (e.key === 'End') seekToRatio(1);
      else return;
      e.preventDefault();
    },
    [seekToRatio]
  );

  const commitSeek = (): void => {
    if (dragPos !== null) {
      seek(dragPos);
      setDragPos(null);
    }
  };

  if (variant === 'range') {
    const displayPos = dragPos ?? position;
    return (
      <div className="flex items-center gap-2">
        <span className={`${timeClassName} text-right`}>{fmt(displayPos)}</span>
        <input
          type="range"
          min={0}
          max={Math.max(1, Math.floor(duration))}
          value={Math.floor(displayPos)}
          onChange={(e) => setDragPos(Number(e.target.value))}
          onMouseUp={commitSeek}
          onTouchEnd={commitSeek}
          onKeyUp={commitSeek}
          aria-label="播放进度"
          className="flex-1 accent-primary"
        />
        <span className={timeClassName}>{fmt(duration)}</span>
      </div>
    );
  }

  const pct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="播放进度（左右方向键快退快进，Home/End 到头尾）"
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(duration))}
      aria-valuenow={Math.round(position)}
      aria-valuetext={`${fmt(position)} / ${fmt(duration)}`}
      onClick={handleBarClick}
      onKeyDown={handleBarKeyDown}
      className="h-4 flex items-center cursor-pointer group focus-ring"
    >
      <div ref={progressRef} className="relative h-1.5 w-full rounded-full bg-muted">
        <div className="absolute inset-y-0 left-0 bg-primary rounded-full" style={{ width: `${pct}%` }} />
        <span
          className="absolute top-1/2 -translate-y-1/2 h-3 w-3 -ml-1.5 rounded-full bg-primary opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
}
