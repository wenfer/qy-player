import { create } from 'zustand';

export interface StartingPlaybackState {
  isStarting: boolean;
  targetId?: string;
  title?: string;
  mode?: 'direct' | 'transcode';
  start: (options?: { targetId?: string; title?: string; mode?: 'direct' | 'transcode' }) => void;
  finish: () => void;
}

let autoTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

export const useStartingPlaybackStore = create<StartingPlaybackState>((set) => ({
  isStarting: false,
  targetId: undefined,
  title: undefined,
  mode: undefined,

  start: (options) => {
    if (autoTimeoutTimer) {
      clearTimeout(autoTimeoutTimer);
      autoTimeoutTimer = null;
    }
    set({
      isStarting: true,
      targetId: options?.targetId,
      title: options?.title,
      mode: options?.mode ?? 'direct',
    });
    // 8 秒超时保护兜底：防止任何未捕获的异常导致遮罩永远不消失
    autoTimeoutTimer = setTimeout(() => {
      set({
        isStarting: false,
        targetId: undefined,
        title: undefined,
        mode: undefined,
      });
      autoTimeoutTimer = null;
    }, 8000);
  },

  finish: () => {
    if (autoTimeoutTimer) {
      clearTimeout(autoTimeoutTimer);
      autoTimeoutTimer = null;
    }
    set({
      isStarting: false,
      targetId: undefined,
      title: undefined,
      mode: undefined,
    });
  },
}));
