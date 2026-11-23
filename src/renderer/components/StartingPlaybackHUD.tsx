import { Loader2, Play } from 'lucide-react';
import { useStartingPlaybackStore } from '../stores/starting-playback-store';

export default function StartingPlaybackHUD() {
  const isStarting = useStartingPlaybackStore((s) => s.isStarting);
  const title = useStartingPlaybackStore((s) => s.title);
  const mode = useStartingPlaybackStore((s) => s.mode);

  if (!isStarting) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-12 left-1/2 -translate-x-1/2 z-[90] pointer-events-none animate-in fade-in zoom-in-95 duration-150"
    >
      <div className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-card text-foreground border border-border shadow-md">
        <div className="relative flex items-center justify-center w-5 h-5 flex-shrink-0">
          <Loader2 size={20} className="animate-spin text-primary" />
          <Play size={8} fill="currentColor" className="absolute text-primary" />
        </div>
        <div className="flex flex-col min-w-0 pr-1">
          <span className="text-xs font-semibold tracking-wide">
            {mode === 'transcode' ? '正在准备服务端转码' : '正在启动播放器'}
          </span>
          <span className="text-[11px] text-muted-foreground truncate max-w-[240px]">
            {title ? title : '正在连接流媒体并预载画面…'}
          </span>
        </div>
      </div>
    </div>
  );
}
