// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MediaSessionHost, syncNavigatorMediaSession } from '../../../src/renderer/player/media-session-bridge';
import MusicQueueDrawer from '../../../src/renderer/components/MusicQueueDrawer';
import ImmersiveMusicView from '../../../src/renderer/components/ImmersiveMusicView';
import LyricsPanel from '../../../src/renderer/components/LyricsPanel';
import { useMusicPlaybackStore } from '../../../src/renderer/stores/music-playback-store';
import { useResourceStore } from '../../../src/renderer/stores/resource-store';

const getMusicLyrics = vi.fn();
const getServerLyrics = vi.fn();
const importMusicLyrics = vi.fn();
const playerControl = vi.fn();
const setMusicEngineActive = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
  getMusicLyrics.mockResolvedValue({
    ok: true,
    data: { hasLyrics: true, content: '[00:10.00]第一句歌词\n[00:25.50]第二句歌词' },
  });
  getServerLyrics.mockResolvedValue({ ok: true, data: { hasLyrics: false, content: null } });
  playerControl.mockResolvedValue(undefined);
  setMusicEngineActive.mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', {
    getMusicLyrics,
    getServerLyrics,
    importMusicLyrics,
    playerControl,
    setMusicEngineActive,
  });
  useResourceStore.setState({ pressure: 'normal', powerSave: true });
  useMusicPlaybackStore.setState({
    engine: 'mpv',
    current: {
      id: 1,
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      albumartist: '周杰伦',
      duration: 269,
      url: '/tmp/a.flac',
    },
    currentSource: { trackId: 1, sourceId: 1 },
    position: 12,
    duration: 269,
    isPlaying: true,
    queueLength: 2,
    queueIndex: 0,
    queueSnapshot: [],
    serverQueue: [
      {
        trackId: 0,
        sourceId: 0,
        serverId: 1,
        provider: 'subsonic',
        itemId: 's1',
        title: '晴天',
        artist: '周杰伦',
        albumartist: '周杰伦',
        duration: 269,
        path: '',
        codec: 'flac',
      },
      {
        trackId: 0,
        sourceId: 0,
        serverId: 1,
        provider: 'subsonic',
        itemId: 's2',
        title: '东风破',
        artist: '周杰伦',
        albumartist: '周杰伦',
        duration: 313,
        path: '',
        codec: 'flac',
      },
    ],
    serverIndex: 0,
    mpvQueue: [],
    mpvQueueIndex: -1,
    restored: false,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-021 MediaSession bridge, QueueDrawer, Lyric Seek & Vinyl View', () => {
  it('registers MediaSession only during active playback and clears during restored/idle state', () => {
    const handlers = new Map<string, ((details?: unknown) => void) | null>();
    const setPositionState = vi.fn();
    const fakeSession = {
      metadata: null as unknown,
      playbackState: 'none',
      setActionHandler: vi.fn((action: string, cb: ((details?: unknown) => void) | null) => {
        handlers.set(action, cb);
      }),
      setPositionState,
    };

    const actions = {
      play: vi.fn(),
      pause: vi.fn(),
      prev: vi.fn(),
      next: vi.fn(),
      seek: vi.fn(),
    };

    // Restored state (engine === null): must NOT hijack system media keys
    syncNavigatorMediaSession(
      {
        engine: null,
        isPlaying: false,
        title: '晴天',
        artist: '周杰伦',
        album: '叶惠美',
        artworkUrl: null,
        position: 50,
        duration: 269,
      },
      actions,
      fakeSession as never
    );
    expect(fakeSession.playbackState).toBe('none');
    expect(handlers.get('play')).toBeNull();
    expect(setPositionState).not.toHaveBeenCalled();

    // Active playback: registers play/pause/prev/next/seek + position
    syncNavigatorMediaSession(
      {
        engine: 'webaudio',
        isPlaying: true,
        title: '晴天',
        artist: '周杰伦',
        album: '叶惠美',
        artworkUrl: 'qy-file://covers/1.png',
        position: 30,
        duration: 269,
      },
      actions,
      fakeSession as never
    );
    expect(fakeSession.playbackState).toBe('playing');
    expect(setPositionState).toHaveBeenCalledWith({ duration: 269, playbackRate: 1, position: 30 });
    handlers.get('nexttrack')?.();
    expect(actions.next).toHaveBeenCalledOnce();
    handlers.get('seekto')?.({ seekTime: 88 });
    expect(actions.seek).toHaveBeenCalledWith(88);
  });

  it('seeks to clicked lyric line in LyricsPanel', async () => {
    const onSeek = vi.fn();
    render(
      <LyricsPanel
        source={{ trackId: 1, sourceId: 1 }}
        title="晴天"
        position={0}
        onSeek={onSeek}
        onClose={vi.fn()}
      />
    );
    const secondLine = await screen.findByRole('button', { name: '第二句歌词' });
    fireEvent.click(secondLine);
    expect(onSeek).toHaveBeenCalledWith(25.5);
  });

  it('supports MusicQueueDrawer playQueueAt, enqueueNext, and removeFromQueue cleanly', () => {
    const playQueueAtSpy = vi.fn().mockResolvedValue(undefined);
    const origPlayQueueAt = useMusicPlaybackStore.getState().playQueueAt;
    useMusicPlaybackStore.setState({ playQueueAt: playQueueAtSpy });

    render(<MusicQueueDrawer onClose={vi.fn()} />);
    expect(screen.getByText('共 2 首')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '播放第 2 首 东风破' }));
    expect(playQueueAtSpy).toHaveBeenCalledWith(1);

    // Enqueue next & remove
    useMusicPlaybackStore.setState({ playQueueAt: origPlayQueueAt });
    useMusicPlaybackStore.getState().enqueueNext({
      trackId: 0,
      sourceId: 0,
      serverId: 1,
      provider: 'subsonic',
      itemId: 's3',
      title: '七里香',
      artist: '周杰伦',
      albumartist: '周杰伦',
      duration: 299,
      path: '',
      codec: 'flac',
    });
    expect(useMusicPlaybackStore.getState().serverQueue.map((t) => t.title)).toEqual([
      '晴天',
      '七里香',
      '东风破',
    ]);

    void useMusicPlaybackStore.getState().removeFromQueue(1);
    expect(useMusicPlaybackStore.getState().serverQueue.map((t) => t.title)).toEqual(['晴天', '东风破']);
  });

  it('renders ImmersiveMusicView tabs and pauses vinyl spin under high resource pressure', async () => {
    render(<ImmersiveMusicView onClose={vi.fn()} />);

    const disc = screen.getByTestId('vinyl-disc');
    expect(disc.getAttribute('data-spinning')).toBe('true');

    useResourceStore.setState({ pressure: 'critical', powerSave: true });
    expect(await screen.findByText('高负载保护已暂停旋转动画')).toBeTruthy();
    expect(screen.getByTestId('vinyl-disc').getAttribute('data-spinning')).toBe('false');

    fireEvent.click(screen.getByRole('tab', { name: '全屏歌词' }));
    expect(await screen.findByText('第一句歌词')).toBeTruthy();
  });

  it('reuses unified progress seek, play mode, volume/mute, and restored resume in ImmersiveMusicView', () => {
    const seekSpy = vi.fn();
    const resumeRestoredSpy = vi.fn().mockResolvedValue(undefined);
    useMusicPlaybackStore.setState({
      engine: null,
      isPlaying: false,
      restored: true,
      volume: 65,
      seek: seekSpy,
      resumeRestored: resumeRestoredSpy,
    });

    render(<ImmersiveMusicView onClose={vi.fn()} />);

    const progress = screen.getByLabelText('播放进度');
    fireEvent.change(progress, { target: { value: '90' } });
    fireEvent.mouseUp(progress);
    expect(seekSpy).toHaveBeenCalledWith(90);

    fireEvent.click(screen.getByLabelText('播放模式'));
    expect(useMusicPlaybackStore.getState().repeat).toBe('all');

    fireEvent.click(screen.getByLabelText('静音'));
    expect(useMusicPlaybackStore.getState().volume).toBe(0);
    fireEvent.click(screen.getByLabelText('取消静音'));
    expect(useMusicPlaybackStore.getState().volume).toBe(65);

    fireEvent.click(screen.getByLabelText('播放'));
    expect(resumeRestoredSpy).toHaveBeenCalledOnce();
  });

  it('does not rebuild MediaMetadata or rebind action handlers on 4Hz position ticks', () => {
    const { act } = require('@testing-library/react') as typeof import('@testing-library/react');
    const setActionHandler = vi.fn();
    const setPositionState = vi.fn();
    const metadataAssignments: unknown[] = [];
    const fakeSession = {
      _metadata: null as unknown,
      get metadata() {
        return this._metadata;
      },
      set metadata(v: unknown) {
        this._metadata = v;
        metadataAssignments.push(v);
      },
      playbackState: 'none',
      setActionHandler,
      setPositionState,
    };
    const origNav = navigator.mediaSession;
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: fakeSession });
    try {
      render(<MediaSessionHost />);
      const initialMetadataSets = metadataAssignments.length;
      const initialHandlerBinds = setActionHandler.mock.calls.length;

      // Simulate 4Hz playback position ticks within 1 second (no seek jump)
      act(() => { useMusicPlaybackStore.setState({ position: 12.25 }); });
      act(() => { useMusicPlaybackStore.setState({ position: 12.5 }); });
      act(() => { useMusicPlaybackStore.setState({ position: 12.75 }); });
      act(() => { useMusicPlaybackStore.setState({ position: 13.0 }); });

      expect(metadataAssignments.length).toBe(initialMetadataSets);
      expect(setActionHandler.mock.calls.length).toBe(initialHandlerBinds);

      // Seek jump (> 2s) updates positionState without rebuilding metadata/handlers
      act(() => { useMusicPlaybackStore.setState({ position: 60 }); });
      expect(metadataAssignments.length).toBe(initialMetadataSets);
      expect(setPositionState).toHaveBeenLastCalledWith({ duration: 269, playbackRate: 1, position: 60 });
    } finally {
      Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: origNav });
    }
  });
});
