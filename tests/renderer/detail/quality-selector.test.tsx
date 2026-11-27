// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Detail from '../../../src/renderer/pages/Detail';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const resolvePlayback = vi.fn();
const playerLoadFile = vi.fn();

describe('QYP4-009: Detail 6-tier quality preset selector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolvePlayback.mockResolvedValue({
      ok: true,
      data: {
        kind: 'online-transcode',
        url: 'http://nas:8096/master.m3u8',
        streamSessionId: 'ss-1',
        startPosition: 0,
        seekable: true,
        mediaContext: { mediaType: 'jellyfin', mediaId: 'm-1', title: '测试电影' },
      },
    });
    playerLoadFile.mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      getServers: vi.fn(async () => [{ id: 1, name: 'Main', type: 'jellyfin', base_url: 'http://nas:8096', is_active: 1 }]),
      getItemDetails: vi.fn(async () => ({ Id: 'm-1', Name: '测试电影', Type: 'Movie', MediaSources: [{ Id: 'ms-1', Name: '1080p' }] })),
      getItems: vi.fn(async () => []),
      getSimilarItems: vi.fn(async () => []),
      getSettings: vi.fn(async () => null),
      getProgress: vi.fn(async () => null),
      isFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: false } })),
      onPlayerStateChange: vi.fn(() => () => undefined),
      resolvePlayback,
      playerLoadFile,
      setEpisodeNav: vi.fn(async () => undefined),
      setPlaybackQuality: vi.fn(async () => ({ ok: true })),
    });
  });

  it('lets user choose from 6 quality presets and passes chosen preset to resolvePlayback', async () => {
    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/m-1']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    const select = (await screen.findByLabelText('清晰度档位')) as HTMLSelectElement;
    expect(select.options).toHaveLength(6);

    fireEvent.change(select, { target: { value: '720p-4m' } });
    fireEvent.click(screen.getByRole('button', { name: /立即播放/ }));

    await waitFor(() => {
      expect(resolvePlayback).toHaveBeenCalledWith(
        { provider: 'jellyfin', serverId: 1, itemId: 'm-1' },
        expect.objectContaining({ mode: 'transcode', qualityPreset: '720p-4m' })
      );
    });
  });

  it('calls setPlaybackQuality immediately when switching quality while current item is playing', async () => {
    const setPlaybackQuality = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', {
      getServers: vi.fn(async () => [{ id: 1, name: 'Main', type: 'jellyfin', base_url: 'http://nas:8096', is_active: 1 }]),
      getItemDetails: vi.fn(async () => ({ Id: 'm-1', Name: '测试电影', Type: 'Movie', MediaSources: [{ Id: 'ms-1', Name: '1080p' }] })),
      getItems: vi.fn(async () => []),
      getSimilarItems: vi.fn(async () => []),
      getSettings: vi.fn(async () => null),
      getProgress: vi.fn(async () => null),
      isFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: false } })),
      onPlayerStateChange: vi.fn(() => () => undefined),
      resolvePlayback,
      playerLoadFile,
      setEpisodeNav: vi.fn(async () => undefined),
      getMediaContext: vi.fn(async () => ({ mediaType: 'jellyfin', mediaId: 'm-1', title: '测试电影' })),
      setPlaybackQuality,
    });

    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/m-1']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    const select = (await screen.findByLabelText('清晰度档位')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '1080p-6m' } });

    await waitFor(() => {
      expect(setPlaybackQuality).toHaveBeenCalledWith('1080p-6m');
    });
  });
});
