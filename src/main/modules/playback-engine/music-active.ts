/**
 * 音乐引擎激活状态门面（QYP3-013 / QYP3-026，ADR-0010 收敛至 PlaybackSessionController）：
 * 保持既有函数签名兼容，底层读写统一收敛到主进程 L0 播放会话状态机。
 */

import { playbackSession } from '../playback-state/playback-session';

export function setMusicEngineActive(value: boolean): void {
  playbackSession.setWebAudioActive(Boolean(value));
}

export function isMusicEngineActive(): boolean {
  return playbackSession.isWebAudioActive();
}

/** mpv 本次加载的是音乐（LOAD_FILE 带 audioChain，视频不带）。 */
export function setMpvMusicActive(value: boolean): void {
  playbackSession.setMpvMusicActive(Boolean(value));
}

export function isMpvMusicActive(): boolean {
  return playbackSession.isMpvMusicActive();
}

/** 是否有音乐会话在进行（任一引擎）。 */
export function isMusicSessionActive(): boolean {
  return playbackSession.isMusicSessionActive();
}

/** 结束音乐会话（视频加载时由 LOAD_FILE 调用）。 */
export function clearMusicSession(): void {
  playbackSession.clearMusicSession();
}
