import type { ActiveVideoSession } from './quality-controller';

export type PlaybackSessionKind = 'idle' | 'video' | 'audio-mpv' | 'audio-webaudio';

export interface PlaybackSessionSnapshot {
  kind: PlaybackSessionKind;
  audioOnlyVideo: boolean;
  loadSeq: number;
  videoSession: ActiveVideoSession | null;
}

export type PlaybackSessionListener = (snapshot: PlaybackSessionSnapshot) => void;

/**
 * L0 统一播放会话状态机（ADR-0010）：
 * 主进程中视频、mpv 音乐、WebAudio 音乐以及纯听剧模式与加载代数的单一权威状态源。
 */
export class PlaybackSessionController {
  private kind: PlaybackSessionKind = 'idle';
  private audioOnlyVideo = false;
  private loadSeq = 0;
  private videoSession: ActiveVideoSession | null = null;
  private readonly listeners = new Set<PlaybackSessionListener>();

  public subscribe(listener: PlaybackSessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitIfChanged(prevKind: PlaybackSessionKind, prevAudioOnly: boolean): void {
    if (this.kind === prevKind && this.audioOnlyVideo === prevAudioOnly) return;
    if (this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error('[playback-session] listener failed:', err);
      }
    }
  }

  public beginVideoLoad(
    videoSession: ActiveVideoSession | null = null
  ): { loadSeq: number; endedMusicSession: boolean; resetAudioOnly: boolean } {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    this.loadSeq += 1;
    const endedMusicSession = this.isMusicSessionActive();
    const resetAudioOnly = this.audioOnlyVideo;
    this.kind = 'video';
    this.audioOnlyVideo = false;
    this.videoSession = videoSession;
    this.emitIfChanged(prevKind, prevAudioOnly);
    return { loadSeq: this.loadSeq, endedMusicSession, resetAudioOnly };
  }

  public beginMpvMusicLoad(): { loadSeq: number; resetAudioOnly: boolean } {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    this.loadSeq += 1;
    const resetAudioOnly = this.audioOnlyVideo;
    this.kind = 'audio-mpv';
    this.audioOnlyVideo = false;
    this.videoSession = null;
    this.emitIfChanged(prevKind, prevAudioOnly);
    return { loadSeq: this.loadSeq, resetAudioOnly };
  }

  public setWebAudioActive(active: boolean): void {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    if (active) {
      this.kind = 'audio-webaudio';
      this.audioOnlyVideo = false;
      this.videoSession = null;
    } else if (this.kind === 'audio-webaudio') {
      this.kind = 'idle';
    }
    this.emitIfChanged(prevKind, prevAudioOnly);
  }

  public setMpvMusicActive(active: boolean): void {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    if (active) {
      this.kind = 'audio-mpv';
      this.audioOnlyVideo = false;
      this.videoSession = null;
    } else if (this.kind === 'audio-mpv') {
      this.kind = 'idle';
    }
    this.emitIfChanged(prevKind, prevAudioOnly);
  }

  public setVideoSession(session: ActiveVideoSession | null): void {
    if (session === null) {
      this.videoSession = null;
      return;
    }
    if (this.kind === 'video') {
      this.videoSession = session;
    }
  }

  public setAudioOnlyVideo(enabled: boolean): boolean {
    const next = Boolean(enabled);
    if (next && this.kind !== 'video') {
      return false;
    }
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    this.audioOnlyVideo = next;
    this.emitIfChanged(prevKind, prevAudioOnly);
    return true;
  }

  public resetAudioOnlyVideo(): boolean {
    if (!this.audioOnlyVideo) return false;
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    this.audioOnlyVideo = false;
    this.emitIfChanged(prevKind, prevAudioOnly);
    return true;
  }

  public stopMpv(): { loadSeq: number; resetAudioOnly: boolean } {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    this.loadSeq += 1;
    const resetAudioOnly = this.audioOnlyVideo;
    this.audioOnlyVideo = false;
    this.videoSession = null;
    if (this.kind === 'video' || this.kind === 'audio-mpv') {
      this.kind = 'idle';
    }
    this.emitIfChanged(prevKind, prevAudioOnly);
    return { loadSeq: this.loadSeq, resetAudioOnly };
  }

  public onMpvEnded(): { resetAudioOnly: boolean } {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    const resetAudioOnly = this.audioOnlyVideo;
    this.audioOnlyVideo = false;
    if (this.kind === 'video' || this.kind === 'audio-mpv') {
      this.kind = 'idle';
    }
    this.emitIfChanged(prevKind, prevAudioOnly);
    return { resetAudioOnly };
  }

  public clearMusicSession(): void {
    const prevKind = this.kind;
    const prevAudioOnly = this.audioOnlyVideo;
    if (this.kind === 'audio-mpv' || this.kind === 'audio-webaudio') {
      this.kind = 'idle';
    }
    this.emitIfChanged(prevKind, prevAudioOnly);
  }

  public reset(): void {
    this.kind = 'idle';
    this.audioOnlyVideo = false;
    this.loadSeq = 0;
    this.videoSession = null;
  }

  public getSnapshot(): PlaybackSessionSnapshot {
    return {
      kind: this.kind,
      audioOnlyVideo: this.audioOnlyVideo,
      loadSeq: this.loadSeq,
      videoSession: this.videoSession,
    };
  }

  public getLoadSeq(): number {
    return this.loadSeq;
  }

  public isVideoActive(): boolean {
    return this.kind === 'video';
  }

  public isMpvMusicActive(): boolean {
    return this.kind === 'audio-mpv';
  }

  public isWebAudioActive(): boolean {
    return this.kind === 'audio-webaudio';
  }

  public isMusicSessionActive(): boolean {
    return this.kind === 'audio-mpv' || this.kind === 'audio-webaudio';
  }

  public isAudioOnlyVideo(): boolean {
    return this.audioOnlyVideo;
  }

  public getVideoSession(): ActiveVideoSession | null {
    return this.videoSession;
  }
}

export const playbackSession = new PlaybackSessionController();
