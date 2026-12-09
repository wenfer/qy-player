import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PlaybackSessionController,
  type PlaybackSessionSnapshot,
} from '../../../src/main/modules/playback-state/playback-session';
import type { ActiveVideoSession } from '../../../src/main/modules/playback-state/quality-controller';

const sampleVideoSession: ActiveVideoSession = {
  mediaType: 'jellyfin',
  mediaId: 'item-1',
  serverId: 1,
  mediaSourceId: 'src-1',
  playSessionId: 'ps-1',
  qualityPreset: 'direct',
  mediaContext: { mediaType: 'jellyfin', mediaId: 'item-1', title: 'Test Movie' },
  fallbackTried: false,
  switching: false,
};

describe('PlaybackSessionController (ADR-0010)', () => {
  let controller: PlaybackSessionController;

  beforeEach(() => {
    controller = new PlaybackSessionController();
  });

  it('starts idle with clean defaults', () => {
    expect(controller.getSnapshot()).toEqual({
      kind: 'idle',
      audioOnlyVideo: false,
      loadSeq: 0,
      videoSession: null,
    });
    expect(controller.isMusicSessionActive()).toBe(false);
    expect(controller.isVideoActive()).toBe(false);
  });

  it('beginVideoLoad ends active music sessions, resets audioOnlyVideo, and advances loadSeq', () => {
    controller.setWebAudioActive(true);
    expect(controller.isMusicSessionActive()).toBe(true);

    const t1 = controller.beginVideoLoad(sampleVideoSession);
    expect(t1).toEqual({ loadSeq: 1, endedMusicSession: true, resetAudioOnly: false });
    expect(controller.isVideoActive()).toBe(true);
    expect(controller.isMusicSessionActive()).toBe(false);
    expect(controller.getVideoSession()).toEqual(sampleVideoSession);

    expect(controller.setAudioOnlyVideo(true)).toBe(true);
    expect(controller.isAudioOnlyVideo()).toBe(true);

    const t2 = controller.beginVideoLoad(null);
    expect(t2).toEqual({ loadSeq: 2, endedMusicSession: false, resetAudioOnly: true });
    expect(controller.isAudioOnlyVideo()).toBe(false);
    expect(controller.getVideoSession()).toBeNull();
  });

  it('allows audioOnlyVideo only while kind === video', () => {
    expect(controller.setAudioOnlyVideo(true)).toBe(false);
    expect(controller.isAudioOnlyVideo()).toBe(false);

    controller.setWebAudioActive(true);
    expect(controller.setAudioOnlyVideo(true)).toBe(false);

    controller.beginMpvMusicLoad();
    expect(controller.setAudioOnlyVideo(true)).toBe(false);

    controller.beginVideoLoad();
    expect(controller.setAudioOnlyVideo(true)).toBe(true);
    expect(controller.isAudioOnlyVideo()).toBe(true);
  });

  it('beginMpvMusicLoad clears videoSession, resets audioOnlyVideo, and increments loadSeq', () => {
    controller.beginVideoLoad(sampleVideoSession);
    controller.setAudioOnlyVideo(true);

    const res = controller.beginMpvMusicLoad();
    expect(res).toEqual({ loadSeq: 2, resetAudioOnly: true });
    expect(controller.isMpvMusicActive()).toBe(true);
    expect(controller.isVideoActive()).toBe(false);
    expect(controller.isAudioOnlyVideo()).toBe(false);
    expect(controller.getVideoSession()).toBeNull();
  });

  it('stopMpv transitions video/audio-mpv to idle while preserving audio-webaudio', () => {
    controller.beginVideoLoad(sampleVideoSession);
    controller.setAudioOnlyVideo(true);

    const stopped = controller.stopMpv();
    expect(stopped).toEqual({ loadSeq: 2, resetAudioOnly: true });
    expect(controller.getSnapshot().kind).toBe('idle');
    expect(controller.getVideoSession()).toBeNull();
    expect(controller.isAudioOnlyVideo()).toBe(false);

    controller.setWebAudioActive(true);
    const stopDuringWebAudio = controller.stopMpv();
    expect(stopDuringWebAudio).toEqual({ loadSeq: 3, resetAudioOnly: false });
    expect(controller.isWebAudioActive()).toBe(true);
  });

  it('onMpvEnded resets audioOnlyVideo and transitions mpv states without disturbing audio-webaudio', () => {
    controller.beginVideoLoad(sampleVideoSession);
    controller.setAudioOnlyVideo(true);
    expect(controller.onMpvEnded()).toEqual({ resetAudioOnly: true });
    expect(controller.getSnapshot().kind).toBe('idle');
    expect(controller.isAudioOnlyVideo()).toBe(false);

    controller.setWebAudioActive(true);
    expect(controller.onMpvEnded()).toEqual({ resetAudioOnly: false });
    expect(controller.isWebAudioActive()).toBe(true);
  });

  it('setWebAudioActive(false) does not clobber an active video session', () => {
    controller.beginVideoLoad(sampleVideoSession);
    controller.setWebAudioActive(false);
    expect(controller.isVideoActive()).toBe(true);
    expect(controller.getVideoSession()).toEqual(sampleVideoSession);
  });

  it('notifies subscribers on kind/audioOnly changes, skips no-ops, and isolates listener errors', () => {
    const received: PlaybackSessionSnapshot[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const off = controller.subscribe((snap) => received.push(snap));
    controller.subscribe(() => {
      throw new Error('broken listener');
    });

    // No-op transition should not emit
    controller.setWebAudioActive(false);
    expect(received).toHaveLength(0);

    controller.beginVideoLoad(sampleVideoSession);
    controller.setAudioOnlyVideo(true);
    controller.stopMpv();
    expect(received.map((s) => `${s.kind}:${s.audioOnlyVideo}`)).toEqual([
      'video:false',
      'video:true',
      'idle:false',
    ]);
    expect(errorSpy).toHaveBeenCalledTimes(3);

    off();
    controller.setWebAudioActive(true);
    expect(received).toHaveLength(3);
    errorSpy.mockRestore();
  });
});
