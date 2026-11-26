// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ServerMusicBrowser from '../../../src/renderer/pages/Music/ServerMusicBrowser';
import SubsonicMusicBrowser from '../../../src/renderer/pages/Music/SubsonicMusicBrowser';
import { useMusicPlaybackStore } from '../../../src/renderer/stores/music-playback-store';

const getItems = vi.fn();
const getServers = vi.fn();
const resolvePlayback = vi.fn();
const playerLoadFile = vi.fn();
const playerControl = vi.fn();
const setMusicEngineActive = vi.fn();
const getSettings = vi.fn();
const getServerLyrics = vi.fn();
const getSubsonicAlbums = vi.fn();
const searchSubsonic = vi.fn();
const scrobbleSubsonic = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  useMusicPlaybackStore.setState({
    engine: null,
    current: null,
    position: 0,
    duration: 0,
    isPlaying: false,
    queueLength: 0,
    queueIndex: 0,
    errorMessage: null,
    queueSnapshot: [],
    serverQueue: [],
    serverIndex: -1,
  });

  getServers.mockResolvedValue([{ id: 1, name: 'Emby', type: 'emby', base_url: 'http://emby.lan', is_active: 1 }]);
  getItems.mockImplementation((_parentId: string, params: { searchTerm?: string }) => {
    if (params?.searchTerm) {
      return Promise.resolve([{ Id: 'sr-1', Name: '夜曲', AlbumArtist: '周杰伦', RunTimeTicks: 22_000_000_000 }]);
    }
    return Promise.resolve([{ Id: 'al-1', Name: '十一月的萧邦', AlbumArtist: '周杰伦' }]);
  });
  resolvePlayback.mockResolvedValue({
    ok: true,
    data: {
      kind: 'music-direct',
      url: 'qy-stream://audio/sub-route-99',
      startPosition: 0,
      mediaContext: { mediaType: 'subsonic', mediaId: 'song-9', serverId: 7 },
      engine: { engine: 'mpv', reason: 'test' },
    },
  });
  playerLoadFile.mockResolvedValue(undefined);
  playerControl.mockResolvedValue(undefined);
  setMusicEngineActive.mockResolvedValue(undefined);
  getSettings.mockResolvedValue(null);
  getServerLyrics.mockResolvedValue({ ok: true, data: { hasLyrics: false, content: null } });
  getSubsonicAlbums.mockResolvedValue({
    ok: true,
    data: [{ id: 'a1', name: '叶惠美', artist: '周杰伦', coverUrl: 'qy-stream://audio/cov-1' }],
  });
  searchSubsonic.mockResolvedValue({
    ok: true,
    data: {
      songs: [{ id: 'song-9', title: '东风破', artist: '周杰伦', album: '叶惠美', duration: 313, suffix: 'flac' }],
    },
  });
  scrobbleSubsonic.mockResolvedValue({ ok: true });

  vi.stubGlobal('electronAPI', {
    getItems,
    getServers,
    resolvePlayback,
    playerLoadFile,
    playerControl,
    setMusicEngineActive,
    getSettings,
    getServerLyrics,
    getSubsonicAlbums,
    searchSubsonic,
    scrobbleSubsonic,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-020 Jellyfin/Emby search & Subsonic browser', () => {
  it('supports remote search in Jellyfin/Emby ServerMusicBrowser', async () => {
    render(
      <ServerMusicBrowser
        library={{ serverId: 1, serverName: 'Emby', serverType: 'emby', viewId: 'v-music', viewName: '音乐' }}
      />
    );

    const input = screen.getByLabelText('搜索服务器音乐');
    fireEvent.change(input, { target: { value: '夜曲' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() =>
      expect(getItems).toHaveBeenCalledWith(
        'v-music',
        expect.objectContaining({ includeItemTypes: 'Audio', recursive: true, searchTerm: '夜曲' }),
        1
      )
    );
    expect(await screen.findByText('夜曲')).toBeTruthy();
  });

  it('browses Subsonic albums, executes search3, and plays song routing via subsonic provider', async () => {
    render(
      <SubsonicMusicBrowser
        server={{ id: 7, name: 'Navidrome', baseUrl: 'https://nav.lan', username: 'u', enabled: true }}
      />
    );

    expect(await screen.findByText('叶惠美')).toBeTruthy();
    const input = screen.getByLabelText('搜索 Subsonic 曲库');
    fireEvent.change(input, { target: { value: '东风' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(searchSubsonic).toHaveBeenCalledWith(7, '东风'));
    const songRow = await screen.findByText('东风破');
    fireEvent.click(songRow);

    await waitFor(() =>
      expect(resolvePlayback).toHaveBeenCalledWith({
        provider: 'subsonic',
        serverId: 7,
        itemId: 'song-9',
      })
    );
  });
});
