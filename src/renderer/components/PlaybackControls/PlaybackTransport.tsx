import { Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';

export interface PlaybackTransportProps {
  size?: 'sm' | 'md' | 'lg';
  buttonClassName?: string;
  playButtonClassName?: string;
  playLabel?: string;
  pauseLabel?: string;
  filledPlayIcon?: boolean;
  className?: string;
}

const DEFAULT_BUTTON_CLASS =
  'flex-shrink-0 flex items-center justify-center p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent focus-ring';

const SIZE_PRESETS = {
  sm: {
    iconSize: 16,
    playButtonClass:
      'flex-shrink-0 flex items-center justify-center p-2 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-ring',
  },
  md: {
    iconSize: 16,
    playButtonClass:
      'flex-shrink-0 flex items-center justify-center h-9 w-9 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-ring',
  },
  lg: {
    iconSize: 20,
    playButtonClass:
      'flex-shrink-0 flex items-center justify-center w-11 h-11 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-ring',
  },
} as const;

/**
 * 统一播放传输控制组（上一曲 / 播放·暂停 / 下一曲）：
 * MusicMiniBar、CompactPlayer、ImmersiveMusicView 共用同一套交互语义，
 * 包括在恢复态（engine === null）点击播放时自动走 `resumeRestored()`。
 */
export default function PlaybackTransport({
  size = 'md',
  buttonClassName = DEFAULT_BUTTON_CLASS,
  playButtonClassName,
  playLabel = '播放',
  pauseLabel = '暂停',
  filledPlayIcon = true,
  className = '',
}: PlaybackTransportProps) {
  const isPlaying = useMusicPlaybackStore((s) => s.isPlaying);
  const engine = useMusicPlaybackStore((s) => s.engine);
  const prev = useMusicPlaybackStore((s) => s.prev);
  const next = useMusicPlaybackStore((s) => s.next);
  const pause = useMusicPlaybackStore((s) => s.pause);
  const resume = useMusicPlaybackStore((s) => s.resume);
  const resumeRestored = useMusicPlaybackStore((s) => s.resumeRestored);

  const preset = SIZE_PRESETS[size];
  const resolvedBtnClass = buttonClassName.includes('flex-shrink-0')
    ? buttonClassName
    : `flex-shrink-0 ${buttonClassName}`;
  const rawPlayClass = playButtonClassName ?? preset.playButtonClass;
  const resolvedPlayClass = rawPlayClass.includes('flex-shrink-0')
    ? rawPlayClass
    : `flex-shrink-0 ${rawPlayClass}`;

  const handleTogglePlay = (): void => {
    if (isPlaying) {
      pause();
    } else if (engine) {
      resume();
    } else {
      void resumeRestored();
    }
  };

  const iconFill = filledPlayIcon ? 'currentColor' : 'none';

  return (
    <div className={`flex items-center ${size === 'lg' ? 'gap-4' : 'gap-1'} flex-shrink-0 ${className}`.trim()}>
      <button type="button" onClick={() => void prev()} aria-label="上一曲" className={resolvedBtnClass}>
        <SkipBack size={preset.iconSize} />
      </button>
      <button
        type="button"
        onClick={handleTogglePlay}
        aria-label={isPlaying ? pauseLabel : playLabel}
        className={resolvedPlayClass}
      >
        {isPlaying ? (
          <Pause size={preset.iconSize} fill={iconFill} />
        ) : (
          <Play
            size={preset.iconSize}
            fill={iconFill}
            className={filledPlayIcon ? 'ml-0.5' : undefined}
          />
        )}
      </button>
      <button type="button" onClick={() => void next()} aria-label="下一曲" className={resolvedBtnClass}>
        <SkipForward size={preset.iconSize} />
      </button>
    </div>
  );
}
