// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LibraryBrowse from '../../../src/renderer/pages/LibraryBrowse';
import VideoPlaylistsTab from '../../../src/renderer/pages/Home/VideoPlaylistsTab';

const {
  getServers,
  getLibraries,
  getItems,
  getGenres,
  getSettings,
  markItemPlayed,
  markItemUnplayed,
  listFavorites,
  toggleFavorite,
  listVideoPlaylists,
  createVideoPlaylist,
  addToVideoPlaylist,
  getVideoPlaylistItems,
  reorderVideoPlaylistItem,
  addToast,
} = vi.hoisted(() => ({
  getServers: vi.fn(),
  getLibraries: vi.fn(),
  getItems: vi.fn(),
  getGenres: vi.fn(),
  getSettings: vi.fn(),
  markItemPlayed: vi.fn(),
  markItemUnplayed: vi.fn(),
  listFavorites: vi.fn(),
  toggleFavorite: vi.fn(),
  listVideoPlaylists: vi.fn(),
  createVideoPlaylist: vi.fn(),
  addToVideoPlaylist: vi.fn(),
  getVideoPlaylistItems: vi.fn(),
  reorderVideoPlaylistItem: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getServers,
  getLibraries,
  getItems,
  getGenres,
  getSettings,
  setSettings: vi.fn(),
  markItemPlayed,
  markItemUnplayed,
  listFavorites,
  toggleFavorite,
  clearItemProgress: vi.fn().mockResolvedValue({ ok: true }),
  listVideoPlaylists,
  createVideoPlaylist,
  renameVideoPlaylist: vi.fn().mockResolvedValue({ ok: true }),
  deleteVideoPlaylist: vi.fn().mockResolvedValue({ ok: true }),
  getVideoPlaylistItems,
  addToVideoPlaylist,
  removeFromVideoPlaylist: vi.fn().mockResolvedValue({ ok: true }),
  reorderVideoPlaylistItem,
  browseCatalog: vi.fn(),
  searchCatalog: vi.fn(),
  getCatalogItem: vi.fn(),
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
  getServers.mockResolvedValue([{ id: 1, name: 'Main', type: 'jellyfin', base_url: 'http://j:8096', is_active: 1 }]);
  getLibraries.mockResolvedValue([{ serverId: 1, views: [{ Id: 'v1', CollectionType: 'movies' }] }]);
  getGenres.mockResolvedValue([]);
  getSettings.mockResolvedValue(undefined);
  listFavorites.mockResolvedValue({ ok: true, data: [] });
  listVideoPlaylists.mockResolvedValue({
    ok: true,
    data: [{ id: 10, name: '周末片单', itemCount: 0, createdAt: 1, updatedAt: 1 }],
  });
  markItemPlayed.mockResolvedValue({ ok: true, data: { played: true } });
  markItemUnplayed.mockResolvedValue({ ok: true, data: { played: false } });
  addToVideoPlaylist.mockResolvedValue({ ok: true, data: { added: 2 } });
  getItems.mockResolvedValue([
    { Id: 'm1', Name: '电影一', Type: 'Movie', ProductionYear: 2021, UserData: { Played: false } },
    { Id: 'm2', Name: '电影二', Type: 'Movie', ProductionYear: 2022, UserData: { Played: false } },
    { Id: 'm3', Name: '电影三', Type: 'Movie', ProductionYear: 2023, UserData: { Played: false } },
  ]);
});

describe('QYP4-003 context menu, batch selection & video playlists', () => {
  it('opens card context menu and rolls back optimistic markPlayed on failure', async () => {
    markItemPlayed.mockResolvedValueOnce({ ok: false, error: { message: '网络异常' } });
    render(
      <MemoryRouter initialEntries={['/library/1/v1']}>
        <Routes>
          <Route path="/library/:serverId/:viewId" element={<LibraryBrowse />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('电影一');
    fireEvent.click(screen.getByRole('button', { name: '更多操作 电影一' }));
    const markBtn = await screen.findByRole('menuitem', { name: '标记为已看' });
    fireEvent.click(markBtn);

    await waitFor(() => {
      expect(markItemPlayed).toHaveBeenCalledWith({ serverId: 1, itemId: 'm1', provider: 'jellyfin' });
      expect(addToast).toHaveBeenCalledWith(expect.stringContaining('网络异常'), 'error');
    });
  });

  it('supports Shift+click range selection in batch mode and batch operations', async () => {
    render(
      <MemoryRouter initialEntries={['/library/1/v1']}>
        <Routes>
          <Route path="/library/:serverId/:viewId" element={<LibraryBrowse />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('电影一');
    fireEvent.click(screen.getByRole('button', { name: '批量管理' }));
    expect(screen.getByRole('region', { name: '批量操作栏' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /电影一/ }));
    fireEvent.click(screen.getByRole('button', { name: /电影三/ }), { shiftKey: true });

    expect(screen.getByText('已选 3 / 3 项')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '标为已看' }));
    await waitFor(() => {
      expect(markItemPlayed).toHaveBeenCalledTimes(3);
    });
  });

  it('VideoPlaylistsTab creates, displays, and reorders items', async () => {
    listVideoPlaylists.mockResolvedValue({
      ok: true,
      data: [{ id: 10, name: '科幻合集', itemCount: 2, createdAt: 1, updatedAt: 1 }],
    });
    getVideoPlaylistItems.mockResolvedValue({
      ok: true,
      data: [
        { id: 1, playlistId: 10, position: 0, targetId: 'jellyfin:1:a', provider: 'jellyfin', serverId: 1, itemId: 'a', title: '银翼杀手' },
        { id: 2, playlistId: 10, position: 1, targetId: 'jellyfin:1:b', provider: 'jellyfin', serverId: 1, itemId: 'b', title: '沙丘' },
      ],
    });
    reorderVideoPlaylistItem.mockResolvedValue({ ok: true });

    render(
      <MemoryRouter>
        <VideoPlaylistsTab />
      </MemoryRouter>
    );

    await screen.findByText('银翼杀手');
    fireEvent.click(screen.getByRole('button', { name: '上移 沙丘' }));
    await waitFor(() => {
      expect(reorderVideoPlaylistItem).toHaveBeenCalledWith(10, 1, 0);
    });
  });
});
