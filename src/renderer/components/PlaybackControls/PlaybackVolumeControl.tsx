import { useRef } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';

export interface PlaybackVolumeControlProps {
  buttonClassName?: string;
  iconSize?: number;
  sliderWidthClass?: string;
  className?: string;
}

const DEFAULT_BUTTON_CLASS =
  'flex-shrink-0 flex items-center justify-center p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent focus-ring';

/**
 * 统一音量与静音控制（静音切换记忆原音量 + 滑块实时写回）。
 * 供 MusicMiniBar、CompactPlayer、ImmersiveMusicView 共用。
 */
export default function PlaybackVolumeControl({
  buttonClassName = DEFAULT_BUTTON_CLASS,
  iconSize = 15,
  sliderWidthClass = 'w-16',
  className = '',
}: PlaybackVolumeControlProps) {
  const volume = useMusicPlaybackStore((s) => s.volume);
  const setVolume = useMusicPlaybackStore((s) => s.setVolume);
  const lastVolumeRef = useRef<number>(80);

  if (volume > 0) {
    lastVolumeRef.current = volume;
  }

  const resolvedBtnClass = buttonClassName.includes('flex-shrink-0')
    ? buttonClassName
    : `flex-shrink-0 ${buttonClassName}`;

  const muted = volume === 0;

  return (
    <div className={`flex items-center gap-1 flex-shrink-0 ${className}`.trim()}>
      <button
        type="button"
        onClick={() => setVolume(muted ? Math.max(10, lastVolumeRef.current) : 0)}
        aria-label={muted ? '取消静音' : '静音'}
        title={muted ? '取消静音' : '静音'}
        className={resolvedBtnClass}
      >
        {muted ? <VolumeX size={iconSize} /> : <Volume2 size={iconSize} />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={volume}
        onChange={(e) => setVolume(Number(e.target.value))}
        aria-label="音量"
        className={`${sliderWidthClass} flex-shrink-0 accent-primary`}
      />
    </div>
  );
}
