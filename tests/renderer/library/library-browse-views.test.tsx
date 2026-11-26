// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LibraryBrowse from '../../../src/renderer/pages/LibraryBrowse';

const { getServers, getLibraries, getItems, getGenres, getSettings, setSettings, browseCatalog } = vi.hoisted(() => ({
  getServers: vi.fn(),
  getLibraries: vi.fn(),
  getItems: vi.fn(),
  getGenres: vi.fn(),
  getSettings: vi.fn(),
  setSettings: vi.fn(),
  browseCatalog: vi.fn(),
}));

vi.stubGlobal('electronAPI', {
  getServers,
  getLibraries,
  getItems,
  getGenres,
  getSettings,
  setSettings,
  browseCatalog,
  searchCatalog: vi.fn(),
  getCatalogItem: vi.fn(),
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
});

function renderOnlineBrowse() {
  return render(
    <MemoryRouter initialEntries={['/library/1/v1']}>
      <Routes>
        <Route path="/library/:serverId/:viewId" element={<LibraryBrowse />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getServers.mockResolvedValue([{ id: 1, name: 'Main', type: 'jellyfin', base_url: 'http://j:8096', is_active: 1 }]);
  getLibraries.mockResolvedValue([{ serverId: 1, views: [{ Id: 'v1', CollectionType: 'movies' }] }]);
  getGenres.mockResolvedValue(['科幻', '动作']);
  getSettings.mockResolvedValue(undefined);
  setSettings.mockResolvedValue(undefined);
  getItems.mockResolvedValue([
    {
      Id: 'm1',
      Name: '沙丘2',
      Type: 'Movie',
      ProductionYear: 2024,
      CommunityRating: 8.6,
      ImageTags: { Primary: 'p1', Backdrop: 'b1' },
      MediaSources: [
        {
          Id: 'ms1',
          MediaStreams: [{ Type: 'Video', Width: 3840, Height: 2160, Codec: 'hevc', VideoRangeType: 'HDR10' }],
        },
      ],
    },
  ]);
});

describe('QYP4-002 LibraryBrowse views, density, badges & filters', () => {
  it('switches between poster, backdrop, and list views and persists selection', async () => {
    renderOnlineBrowse();
    await screen.findByText('沙丘2');
    expect(screen.getByTestId('library-poster-view')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '横图' }));
    expect(screen.getByTestId('library-backdrop-view')).toBeTruthy();
    expect(setSettings).toHaveBeenCalledWith('library.viewMode', 'backdrop');

    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(screen.getByTestId('library-list-view')).toBeTruthy();
    expect(setSettings).toHaveBeenCalledWith('library.viewMode', 'list');
  });

  it('toggles resolution, rating, and year badges live', async () => {
    renderOnlineBrowse();
    await screen.findByText('沙丘2');
    expect(screen.getByText('4K · HDR10')).toBeTruthy();
    expect(screen.getByText('8.6')).toBeTruthy();
    expect(screen.getByText('2024')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '分辨率' }));
    expect(screen.queryByText('4K · HDR10')).toBeNull();
    expect(setSettings).toHaveBeenCalledWith('library.showResolutionBadge', false);

    fireEvent.click(screen.getByRole('button', { name: '评分' }));
    expect(screen.queryByText('8.6')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '年份' }));
    expect(screen.queryByText('2024')).toBeNull();
  });

  it('forwards sort/filter parameters to getItems and resets filters', async () => {
    renderOnlineBrowse();
    await screen.findByText('沙丘2');

    fireEvent.change(screen.getByLabelText('类型筛选'), { target: { value: '科幻' } });
    fireEvent.change(screen.getByLabelText('观看状态'), { target: { value: 'unplayed' } });
    fireEvent.change(screen.getByLabelText('评分筛选'), { target: { value: '8' } });

    await waitFor(() => {
      expect(getItems).toHaveBeenLastCalledWith(
        'v1',
        expect.objectContaining({
          genres: '科幻',
          filters: 'IsUnplayed',
          minCommunityRating: 8,
        }),
        1
      );
    });

    const resetBtn = await screen.findByRole('button', { name: /重置筛选/ });
    fireEvent.click(resetBtn);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /重置筛选/ })).toBeNull();
    });
  });
});
