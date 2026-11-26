import { useEffect, useState } from 'react';
import { Headphones, Tv } from 'lucide-react';
import { useToastStore } from '../stores/toast-store';

export default function AudioOnlyBanner() {
  const addToast = useToastStore((s) => s.addToast);
  const [state, setState] = useState<{ active: boolean; title?: string | null }>({ active: false });

  useEffect(() => {
    if (typeof window.electronAPI?.getAudioOnlyMode === 'function') {
      void Promise.resolve(window.electronAPI.getAudioOnlyMode())
        .then((res: unknown) => {
          const parsed = res as { ok?: boolean; data?: { active: boolean; title?: string | null } };
          if (parsed?.ok && parsed.data) setState(parsed.data);
        })
        .catch(() => {});
    }
    if (typeof window.electronAPI?.onAudioOnlyChange !== 'function') return;
    const unsub = window.electronAPI.onAudioOnlyChange((payload) => {
      setState({ active: payload.active, title: payload.title });
    });
    return () => {
      unsub?.();
    };
  }, []);

  if (!state.active) return null;

  const restoreVideo = async () => {
    try {
      const res = (await window.electronAPI.setAudioOnlyMode(false)) as { ok: boolean };
      if (res?.ok) {
        setState({ active: false });
        addToast('已恢复视频画面播放', 'success');
      }
    } catch {
      addToast('恢复视频画面失败', 'error');
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 bg-primary/10 border-b border-primary/20 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <Headphones size={14} className="text-primary flex-shrink-0" />
        <span className="truncate font-medium">
          纯听剧省电模式进行中{state.title ? `：${state.title}` : ''}（已释放视频解码，进度正常同步）
        </span>
      </div>
      <button
        type="button"
        onClick={() => void restoreVideo()}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors focus-ring flex-shrink-0"
      >
        <Tv size={12} />
        恢复视频画面
      </button>
    </div>
  );
}
