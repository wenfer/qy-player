// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Detail from '../../../src/renderer/pages/Detail';

const {
  getServers,
  getItemDetails,
  getItems,
  getSettings,
  resolvePlayback,
  playerLoadFile,
  isFavorite,
  getProgress,
  addToast,
} = vi.hoisted(() => ({
  getServers: vi.fn(),
  getItemDetails: vi.fn(),
  getItems: vi.fn(),
  getSettings: vi.fn(),
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
  isFavorite: vi.fn(),
  getProgress: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getServers,
  getItemDetails,
  getItems,
  getSettings,
  resolvePlayback,
  playerLoadFile,
  isFavorite,
  getProgress,
  setEpisodeNav: vi.fn().mockResolvedValue({ ok: true }),
  getMediaContext: vi.fn().mockResolvedValue({ ok: true, data: null }),
});

function renderDetail(path = '/detail/jellyfin/1/movie-1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getServers.mockResolvedValue([
    { id: 1, name: 'Main', type: 'jellyfin', base_url: 'http://j:8096', is_active: 1 },
  ]);
  getItems.mockResolvedValue([]);
  isFavorite.mockResolvedValue({ ok: true, data: { isFavorite: false } });
  getProgress.mockResolvedValue({ ok: true, data: null });
  getSettings.mockImplementation(async (key: string) => {
    if (key === 'playback.hwdec') return 'no';
    if (key === 'playback.versionPreference') return 'auto';
    return undefined;
  });
  resolvePlayback.mockResolvedValue({
    ok: true,
    data: {
      url: 'http://j:8096/stream',
      startPosition: 0,
      mediaContext: { mediaType: 'jellyfin', mediaId: 'movie-1', mediaSourceId: 'ms-1' },
    },
  });
  playerLoadFile.mockResolvedValue({ ok: true });
});

describe('QYP4-001 Detail version selector', () => {
  it('hides version selector for single-version movie', async () => {
    getItemDetails.mockResolvedValue({
      Id: 'movie-1',
      Name: 'Single Movie',
      Type: 'Movie',
      MediaSources: [{ Id: 'ms-1', Name: '1080P H264' }],
    });

    renderDetail();
    await screen.findByText('Single Movie');
    expect(screen.queryByTestId('version-selector')).toBeNull();
  });

  it('defaults to 1080P H264 under hwdec=no + auto and switches version cleanly', async () => {
    getItemDetails.mockResolvedValue({
      Id: 'movie-1',
      Name: 'Multi Movie',
      Type: 'Movie',
      MediaSources: [
        {
          Id: 'ms-4k',
          Name: '4K HEVC HDR10',
          Bitrate: 50_000_000,
          Size: 20 * 1024 * 1024 * 1024,
          MediaStreams: [{ Type: 'Video', Width: 3840, Height: 2160, Codec: 'hevc', VideoRangeType: 'HDR10' }],
        },
        {
          Id: 'ms-1080',
          Name: '1080P H264',
          Bitrate: 10_000_000,
          Size: 4 * 1024 * 1024 * 1024,
          MediaStreams: [{ Type: 'Video', Width: 1920, Height: 1080, Codec: 'h264', VideoRangeType: 'SDR' }],
        },
      ],
    });

    renderDetail();
    await screen.findByTestId('version-selector');
    const select = screen.getByLabelText('选择片源版本') as HTMLSelectElement;
    expect(select.value).toBe('ms-1080');
    expect(screen.getByText('软解推荐')).toBeTruthy();

    fireEvent.change(select, { target: { value: 'ms-4k' } });
    expect(select.value).toBe('ms-4k');

    fireEvent.click(screen.getByRole('button', { name: /立即播放/ }));
    await waitFor(() => {
      expect(resolvePlayback).toHaveBeenCalledWith(
        { provider: 'jellyfin', serverId: 1, itemId: 'movie-1' },
        { mode: 'direct', mediaSourceId: 'ms-4k' }
      );
    });
  });
});
