// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  liveSpectrum: new Uint8Array(64).fill(9),
  liveWaveform: new Uint8Array(64).fill(128),
  nextReturn: true,
  stripFlacFn: vi.fn(async () => 'blob:stale-flac'),
  revokeFn: vi.fn(),
}));

vi.mock('../../../src/renderer/player/flac-strip', () => ({
  stripFlacPicture: h.stripFlacFn,
  isFlacUrl: (url: string) => url.endsWith('.flac'),
}));

vi.mock('../../../src/renderer/player/web-audio-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/player/web-audio-engine')>();
  class MockWebAudioEngine {
    queueState = { length: 1, index: 0, currentTrackId: 1 as number | null, repeat: 'off' as const, shuffle: false };
    onError?: unknown;
    onResolveError?: unknown;
    onTime?: unknown;
    onEnded?: (() => void) | undefined;
    onPlaying?: unknown;
    setAudioFx = vi.fn();
    setVolume = vi.fn();
    playQueue = vi.fn(async (tracks: Array<{ id: number }>, startIndex: number) => {
      this.queueState = {
        ...this.queueState,
        length: tracks.length,
        index: startIndex,
        currentTrackId: tracks[startIndex]?.id ?? null,
      };
    });
    next = vi.fn(async () => h.nextReturn);
    prev = vi.fn(async () => undefined);
    pause = vi.fn();
    resume = vi.fn();
    seek = vi.fn();
    jumpTo = vi.fn(async () => undefined);
    setQueueMode = vi.fn();
    getSpectrum = vi.fn(() => h.liveSpectrum);
    getWaveform = vi.fn(() => h.liveWaveform);
    recoverFlac = vi.fn(async () => false);
  }
  return {
    ...actual,
    WebAudioEngine: MockWebAudioEngine,
  };
});

import {
  attachMusicMpvBridge,
  useMusicPlaybackStore,
  type MusicTrackInput,
} from '../../../src/renderer/stores/music-playback-store';
import { WebAudioEngine } from '../../../src/renderer/player/web-audio-engine';

let spectrumListener: ((event: unknown) => void) | null = null;

const api = {
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(async () => undefined),
  playerControl: vi.fn(async () => ({ ok: true })),
  setMusicEngineActive: vi.fn(async () => ({ ok: true })),
  setNowPlaying: vi.fn(async () => ({ ok: true })),
  clearNowPlaying: vi.fn(async () => ({ ok: true })),
  getSettings: vi.fn(async () => ({ ok: true, data: null })),
  getMusicLyrics: vi.fn(async () => ({ ok: true, data: { hasLyrics: false, content: null } })),
  getServerLyrics: vi.fn(async () => ({ ok: true, data: { hasLyrics: false, content: null } })),
  pushDeskLyricsState: vi.fn(async () => ({ ok: true })),
  startMusicServerSession: vi.fn(async () => ({ ok: true, data: { playSessionId: 'ps-1' } })),
  reportMusicServerProgress: vi.fn(async () => ({ ok: true })),
  onPlayerStateChange: vi.fn(() => () => undefined),
  onMusicSessionEnd: vi.fn(() => () => undefined),
  onMusicSpectrumReady: vi.fn((cb: (event: unknown) => void) => {
    spectrumListener = cb;
    return () => undefined;
  }),
  getMusicSpectrum: vi.fn(async () => ({
    ok: true,
    data: {
      status: 'ready',
      mediaId: 'local:/m/a.ape',
      fps: 12,
      bands: 48,
      frameCount: 2,
      data: new Uint8Array(96).fill(77),
    },
  })),
};

vi.stubGlobal('electronAPI', api);

function localTrack(id: number, title: string): MusicTrackInput {
  return {
    trackId: id,
    sourceId: 1,
    title,
    artist: '歌手',
    albumartist: '歌手',
    duration: 200,
    path: `/m/${id}.mp3`,
    codec: 'mp3',
  };
}

function srvTrack(itemId: string, title: string): MusicTrackInput {
  return {
    trackId: 0,
    sourceId: 0,
    serverId: 1,
    provider: 'jellyfin',
    itemId,
    title,
    artist: '歌手',
    albumartist: '歌手',
    duration: 200,
    path: '',
    codec: 'flac',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.nextReturn = true;
  useMusicPlaybackStore.setState({
    engine: null,
    current: null,
    currentSource: null,
    position: 0,
    duration: 0,
    isPlaying: false,
    queueLength: 0,
    queueIndex: 0,
    repeat: 'off',
    shuffle: false,
    errorMessage: null,
    queueSnapshot: [],
    serverQueue: [],
    serverIndex: -1,
    mpvQueue: [],
    mpvQueueIndex: -1,
    restored: false,
    restoreInput: null,
    restorePosition: 0,
  });
});

describe('P0 playback guards', () => {
  it('stops cleanly at the end of a repeat=off WebAudio queue without reopening server session', async () => {
    const t = srvTrack('s1', '曲一');
    api.resolvePlayback.mockResolvedValue({
      ok: true,
      data: {
        kind: 'music-direct',
        url: 'qy-stream://audio/s1',
        startPosition: 0,
        engine: { engine: 'webaudio', reason: 'direct-codec' },
        mediaContext: { mediaType: 'jellyfin', mediaId: 's1', serverId: 1 },
      },
    });

    await useMusicPlaybackStore.getState().playQueue([t], 0);
    expect(api.startMusicServerSession).toHaveBeenCalledTimes(1);
    expect(useMusicPlaybackStore.getState().isPlaying).toBe(true);

    h.nextReturn = false;
    await useMusicPlaybackStore.getState().next(true);

    expect(useMusicPlaybackStore.getState().isPlaying).toBe(false);
    expect(api.startMusicServerSession).toHaveBeenCalledTimes(1);
    expect(api.setMusicEngineActive).toHaveBeenLastCalledWith(false);
  });

  it('uses offline spectrum and null waveform on mpv even after WebAudio was initialized', async () => {
    attachMusicMpvBridge();

    // Step 1: play a webaudio track so engineSingleton exists and returns liveSpectrum
    api.resolvePlayback.mockResolvedValueOnce({
      ok: true,
      data: {
        kind: 'music-direct',
        url: 'qy-file://audio/1/1.mp3',
        startPosition: 0,
        engine: { engine: 'webaudio', reason: 'direct-codec' },
        mediaContext: { mediaType: 'local', mediaId: '/m/1.mp3' },
      },
    });
    await useMusicPlaybackStore.getState().playQueue([localTrack(1, '第一首')], 0);
    expect(useMusicPlaybackStore.getState().getSpectrum()).toBe(h.liveSpectrum);
    expect(useMusicPlaybackStore.getState().getWaveform()).toBe(h.liveWaveform);

    // Step 2: switch to mpv track; offline spectrum must be reachable and waveform null
    api.resolvePlayback.mockResolvedValueOnce({
      ok: true,
      data: {
        kind: 'local',
        url: '/m/a.ape',
        startPosition: 0,
        engine: { engine: 'mpv', reason: 'format' },
        mediaContext: { mediaType: 'local', mediaId: '/m/a.ape' },
      },
    });
    await useMusicPlaybackStore.getState().playQueue(
      [{ ...localTrack(2, 'APE曲'), path: '/m/a.ape', codec: 'ape' }],
      0
    );
    spectrumListener?.({ mediaId: 'local:/m/a.ape', status: 'ready' });
    await vi.waitFor(() => {
      const sp = useMusicPlaybackStore.getState().getSpectrum();
      expect(sp).not.toBeNull();
      expect(sp?.length).toBe(48);
      expect(sp?.[0]).toBe(77);
    });
    expect(useMusicPlaybackStore.getState().getWaveform()).toBeNull();
  });

  it('yields stale playQueue resolution when stop() or a newer playQueue runs mid-await', async () => {
    let resolveSlow!: (v: unknown) => void;
    api.resolvePlayback.mockImplementationOnce(
      () => new Promise((res) => { resolveSlow = res; })
    );
    const pendingSlow = useMusicPlaybackStore.getState().playQueue([localTrack(10, '慢歌')], 0);

    // Cancel via stop() or start a newer song before resolveSlow settles
    api.resolvePlayback.mockResolvedValueOnce({
      ok: true,
      data: {
        kind: 'music-direct',
        url: 'qy-file://audio/1/20.mp3',
        startPosition: 0,
        engine: { engine: 'webaudio', reason: 'direct-codec' },
        mediaContext: { mediaType: 'local', mediaId: '/m/20.mp3' },
      },
    });
    await useMusicPlaybackStore.getState().playQueue([localTrack(20, '新歌')], 0);
    expect(useMusicPlaybackStore.getState().current?.title).toBe('新歌');

    // Now the older slow resolve arrives -> must NOT overwrite '新歌'
    resolveSlow({
      ok: true,
      data: {
        kind: 'music-direct',
        url: 'qy-file://audio/1/10.mp3',
        startPosition: 0,
        engine: { engine: 'webaudio', reason: 'direct-codec' },
        mediaContext: { mediaType: 'local', mediaId: '/m/10.mp3' },
      },
    });
    await pendingSlow;
    expect(useMusicPlaybackStore.getState().current?.title).toBe('新歌');
  });

  it('real WebAudioEngine.recoverFlac aborts and revokes blob if loadSeq changed during stripFlacPicture', async () => {
    const actualMod = await vi.importActual<typeof import('../../../src/renderer/player/web-audio-engine')>(
      '../../../src/renderer/player/web-audio-engine'
    );
    let resolveStrip!: (v: string) => void;
    h.stripFlacFn.mockImplementationOnce(
      () => new Promise((res) => { resolveStrip = res; })
    );
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = h.revokeFn;
    try {
      const audio = {
        paused: true,
        currentTime: 0,
        duration: NaN,
        src: '',
        volume: 1,
        addEventListener: vi.fn(),
        play: vi.fn(async () => undefined),
        pause: vi.fn(),
      } as unknown as HTMLAudioElement;
      const engine = new actualMod.WebAudioEngine({
        createElement: () => audio,
        createContext: () => ({
          state: 'running',
          sampleRate: 48000,
          destination: {},
          resume: vi.fn(async () => undefined),
          createMediaElementSource: () => ({ connect: vi.fn() }),
          createAnalyser: () => ({ connect: vi.fn(), fftSize: 2048, frequencyBinCount: 1024 }),
          createGain: () => ({ connect: vi.fn(), gain: { value: 1 } }),
          createBiquadFilter: () => ({ connect: vi.fn(), type: 'peaking', frequency: { value: 0 }, Q: { value: 1 }, gain: { value: 0 } }),
          createChannelSplitter: () => ({ connect: vi.fn() }),
          createChannelMerger: () => ({ connect: vi.fn() }),
          createWaveShaper: () => ({ connect: vi.fn(), curve: null, oversample: 'none' }),
        }) as unknown as AudioContext,
      });

      const t1 = { id: 1, title: 'f1', artist: null, album: null, albumartist: null, duration: 100, url: 'qy-file://audio/1/1.flac' };
      const t2 = { id: 2, title: 'm2', artist: null, album: null, albumartist: null, duration: 100, url: 'qy-file://audio/1/2.mp3' };
      await engine.playQueue([t1, t2], 0, 'off', false);
      const recovering = engine.recoverFlac(t1);
      // User switches to t2 while stripFlacPicture is still running
      await engine.jumpTo(1);
      expect(audio.src).toBe('qy-file://audio/1/2.mp3');

      resolveStrip('blob:stale-flac');
      expect(await recovering).toBe(false);
      expect(h.revokeFn).toHaveBeenCalledWith('blob:stale-flac');
      expect(audio.src).toBe('qy-file://audio/1/2.mp3');
      void WebAudioEngine;
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });
});
