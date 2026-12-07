import { useEffect, useRef } from 'react';
import { useMusicPlaybackStore } from '../stores/music-playback-store';

export interface MediaSessionSnapshot {
  engine: 'webaudio' | 'mpv' | null;
  isPlaying: boolean;
  title: string | null;
  artist: string | null;
  album: string | null;
  artworkUrl: string | null;
  position: number;
  duration: number;
}

export interface MediaSessionHandlers {
  play: () => void;
  pause: () => void;
  prev: () => void;
  next: () => void;
  seek: (positionSec: number) => void;
  getPosition?: () => number;
}

const ACTION_KEYS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'] as const;

function buildMetadata(snapshot: MediaSessionSnapshot): MediaMetadata | null {
  if (typeof MediaMetadata === 'undefined' || !snapshot.title) return null;
  const artwork: MediaImage[] = snapshot.artworkUrl
    ? [{ src: snapshot.artworkUrl, sizes: '320x320', type: 'image/png' }]
    : [];
  try {
    return new MediaMetadata({
      title: snapshot.title,
      artist: snapshot.artist ?? undefined,
      album: snapshot.album ?? undefined,
      artwork,
    });
  } catch {
    return null;
  }
}

/**
 * 同步浏览器 navigator.mediaSession 到操作系统级播控中心（Linux MPRIS / Windows SMTC / macOS Now Playing）。
 * 纪律：仅在音乐会话真实激活（engine !== null）时注册，重启恢复态（restored && !engine）绝不抢占媒体键。
 */
export function syncNavigatorMediaSession(
  snapshot: MediaSessionSnapshot,
  handlers: MediaSessionHandlers,
  sessionTarget: MediaSession | undefined = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
): void {
  if (!sessionTarget) return;

  if (!snapshot.engine || !snapshot.title) {
    try {
      sessionTarget.metadata = null;
      sessionTarget.playbackState = 'none';
      for (const action of ACTION_KEYS) {
        sessionTarget.setActionHandler(action, null);
      }
    } catch {
      // Partial MediaSession implementations may reject clearing certain handlers
    }
    return;
  }

  try {
    sessionTarget.metadata = buildMetadata(snapshot);
    sessionTarget.playbackState = snapshot.isPlaying ? 'playing' : 'paused';
    sessionTarget.setActionHandler('play', () => handlers.play());
    sessionTarget.setActionHandler('pause', () => handlers.pause());
    sessionTarget.setActionHandler('previoustrack', () => handlers.prev());
    sessionTarget.setActionHandler('nexttrack', () => handlers.next());
    sessionTarget.setActionHandler('seekto', (details) => {
      if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        handlers.seek(Math.max(0, details.seekTime));
      }
    });
    sessionTarget.setActionHandler('seekbackward', (details) => {
      const offset = typeof details?.seekOffset === 'number' ? details.seekOffset : 10;
      const curPos = handlers.getPosition ? handlers.getPosition() : snapshot.position;
      handlers.seek(Math.max(0, curPos - offset));
    });
    sessionTarget.setActionHandler('seekforward', (details) => {
      const offset = typeof details?.seekOffset === 'number' ? details.seekOffset : 10;
      const curPos = handlers.getPosition ? handlers.getPosition() : snapshot.position;
      handlers.seek(Math.min(snapshot.duration || curPos + offset, curPos + offset));
    });
    if (
      typeof sessionTarget.setPositionState === 'function' &&
      Number.isFinite(snapshot.duration) &&
      snapshot.duration > 0
    ) {
      sessionTarget.setPositionState({
        duration: snapshot.duration,
        playbackRate: 1,
        position: Math.max(0, Math.min(snapshot.position, snapshot.duration)),
      });
    }
  } catch {
    // Platform WebView environments may restrict specific MediaSession actions
  }
}

export function MediaSessionHost() {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const isPlaying = useMusicPlaybackStore((s) => s.isPlaying);
  const current = useMusicPlaybackStore((s) => s.current);
  const currentSource = useMusicPlaybackStore((s) => s.currentSource);
  const queueSnapshot = useMusicPlaybackStore((s) => s.queueSnapshot);
  const serverQueue = useMusicPlaybackStore((s) => s.serverQueue);
  const mpvQueue = useMusicPlaybackStore((s) => s.mpvQueue);
  const queueIndex = useMusicPlaybackStore((s) => s.queueIndex);
  const serverIndex = useMusicPlaybackStore((s) => s.serverIndex);
  const mpvQueueIndex = useMusicPlaybackStore((s) => s.mpvQueueIndex);
  const duration = useMusicPlaybackStore((s) => s.duration);
  const lastSyncedPositionRef = useRef(0);

  const activeCover =
    queueSnapshot[queueIndex]?.musicInput.coverUrl ??
    serverQueue[serverIndex]?.coverUrl ??
    mpvQueue[mpvQueueIndex]?.coverUrl ??
    (currentSource?.trackId && currentSource.trackId > 0 ? `qy-file://covers/${currentSource.trackId}.png` : null);

  // 元数据与媒体回调仅在曲目/播放态/时长变化时更新（不随 4Hz position 重建 MediaMetadata）
  useEffect(() => {
    const pos = useMusicPlaybackStore.getState().position;
    lastSyncedPositionRef.current = pos;
    syncNavigatorMediaSession(
      {
        engine,
        isPlaying,
        title: current?.title ?? null,
        artist: current?.artist ?? null,
        album: current?.album ?? null,
        artworkUrl: activeCover,
        position: pos,
        duration,
      },
      {
        play: () => useMusicPlaybackStore.getState().resume(),
        pause: () => useMusicPlaybackStore.getState().pause(),
        prev: () => void useMusicPlaybackStore.getState().prev(),
        next: () => void useMusicPlaybackStore.getState().next(),
        seek: (p) => useMusicPlaybackStore.getState().seek(p),
        getPosition: () => useMusicPlaybackStore.getState().position,
      }
    );
  }, [engine, isPlaying, current?.title, current?.artist, current?.album, activeCover, duration]);

  // 仅在进度发生跳变（如手动 seek > 2s）时同步 positionState，正常播放由系统媒体中心外推
  useEffect(() => {
    return useMusicPlaybackStore.subscribe((state, prev) => {
      if (state.position === prev.position) return;
      if (!state.engine || !Number.isFinite(state.duration) || state.duration <= 0) return;
      if (Math.abs(state.position - lastSyncedPositionRef.current) <= 2) return;
      lastSyncedPositionRef.current = state.position;
      const target = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
      if (!target || typeof target.setPositionState !== 'function') return;
      try {
        target.setPositionState({
          duration: state.duration,
          playbackRate: 1,
          position: Math.max(0, Math.min(state.position, state.duration)),
        });
      } catch {
        // ignore unsupported MediaSession platforms
      }
    });
  }, []);

  return null;
}
