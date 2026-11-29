// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HistoryPage from '../../../src/renderer/pages/History';

const { getRecentlyPlayed, getServers, resolvePlayback, playerLoadFile, addToast } = vi.hoisted(() => ({
  getRecentlyPlayed: vi.fn(),
  getServers: vi.fn(),
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getRecentlyPlayed,
  getServers,
  resolvePlayback,
  clearHistory: vi.fn(),
  deleteHistoryItem: vi.fn(),
  playerLoadFile,
});

beforeEach(() => {
  vi.clearAllMocks();
  getServers.mockResolvedValue([
    { id: 1, name: 'Emby-客厅', type: 'emby', base_url: 'http://emby1:8096', is_active: 1 },
    { id: 2, name: 'Emby-卧室', type: 'emby', base_url: 'http://emby2:8096', is_active: 1 },
  ]);
  getRecentlyPlayed.mockResolvedValue([
    {
      media_type: 'emby',
      media_id: 'movie-99',
      title: '多服影片',
      position: 300,
      duration: 3600,
      watched_at: Math.floor(Date.now() / 1000) - 60,
      server_id: 2,
    },
  ]);
});

describe('QYP4-003 History multi-server routing', () => {
  it('routes directly to the owning serverId when multiple Emby servers exist', async () => {
    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/detail/:type/:serverId/:id" element={<div>DETAIL_EMBY_2</div>} />
        </Routes>
      </MemoryRouter>
    );

    const titleBtn = await screen.findByRole('button', { name: '多服影片' });
    expect(screen.getByText('Emby · Emby-卧室')).toBeTruthy();

    fireEvent.click(titleBtn);
    await waitFor(() => {
      expect(screen.getByText('DETAIL_EMBY_2')).toBeTruthy();
    });
    expect(addToast).not.toHaveBeenCalledWith(expect.stringContaining('无法确定该记录的服务器'), 'warning');
  });

  it('never falls through to another active server when record.server_id is removed or disabled', async () => {
    getServers.mockResolvedValue([
      { id: 1, name: 'Emby-客厅', type: 'emby', base_url: 'http://emby1:8096', is_active: 1 },
      { id: 9, name: 'Emby-旧服', type: 'emby', base_url: 'http://emby9:8096', is_active: 0 },
    ]);
    getRecentlyPlayed.mockResolvedValue([
      {
        media_type: 'emby',
        media_id: 'ep-old-1',
        title: '第一集',
        series_name: '旧服剧集',
        season_number: 1,
        episode_number: 1,
        position: 120,
        duration: 2400,
        watched_at: Math.floor(Date.now() / 1000) - 60,
        server_id: 9,
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/detail/:type/:serverId/:id" element={<div>SHOULD_NOT_ENTER_DETAIL</div>} />
        </Routes>
      </MemoryRouter>
    );

    const titleBtn = await screen.findByRole('button', { name: /旧服剧集.*第一集/ });
    fireEvent.click(titleBtn);

    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(
        '该记录所属的服务器已禁用或已被移除，无法打开详情',
        'warning'
      );
    });
    expect(screen.queryByText('SHOULD_NOT_ENTER_DETAIL')).toBeNull();
  });

  it('routes webdav and openlist records to browse/remote pages instead of jellyfin detail', async () => {
    getServers.mockResolvedValue([
      { id: 1, name: 'Jellyfin-Main', type: 'jellyfin', base_url: 'http://jf:8096', is_active: 1 },
    ]);
    getRecentlyPlayed.mockResolvedValue([
      {
        media_type: 'webdav',
        media_id: '3:Anime/Season1/E01.mkv',
        title: '第一集',
        series_name: 'WebDAV剧集',
        season_number: 1,
        episode_number: 1,
        position: 120,
        duration: 1400,
        watched_at: Math.floor(Date.now() / 1000) - 30,
      },
      {
        media_type: 'openlist',
        media_id: '5:/Shows/Drama/E02.mp4',
        title: 'E02.mp4',
        position: 90,
        duration: 1800,
        watched_at: Math.floor(Date.now() / 1000) - 90,
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/browse/:sourceId" element={<div>BROWSE_3</div>} />
          <Route path="/remote/:provider/:sourceId" element={<div>REMOTE_OPENLIST_5</div>} />
          <Route path="/detail/:type/:serverId/:id" element={<div>WRONG_DETAIL</div>} />
        </Routes>
      </MemoryRouter>
    );

    const webdavBtn = await screen.findByRole('button', { name: /WebDAV剧集.*第一集/ });
    expect(screen.getByText('WebDAV')).toBeTruthy();
    expect(screen.getByText('OpenList')).toBeTruthy();

    fireEvent.click(webdavBtn);
    await waitFor(() => {
      expect(screen.getByText('BROWSE_3')).toBeTruthy();
    });
    expect(screen.queryByText('WRONG_DETAIL')).toBeNull();
  });

  it('navigates openlist title to remote folder and plays via resolvePlayback', async () => {
    resolvePlayback.mockResolvedValue({
      ok: true,
      data: {
        url: 'https://openlist.example/stream.mp4',
        mediaContext: { mediaType: 'openlist', mediaId: '5:/Shows/Drama/E02.mp4', title: 'E02.mp4' },
      },
    });
    getRecentlyPlayed.mockResolvedValue([
      {
        media_type: 'openlist',
        media_id: '5:/Shows/Drama/E02.mp4',
        title: 'E02.mp4',
        position: 90,
        duration: 1800,
        watched_at: Math.floor(Date.now() / 1000) - 20,
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/remote/:provider/:sourceId" element={<div>REMOTE_OPENLIST_5</div>} />
        </Routes>
      </MemoryRouter>
    );

    const playBtn = await screen.findByRole('button', { name: '播放 E02.mp4' });
    fireEvent.click(playBtn);
    await waitFor(() => {
      expect(resolvePlayback).toHaveBeenCalledWith(
        { provider: 'openlist', sourceId: 5, itemId: '/Shows/Drama/E02.mp4' },
        {}
      );
      expect(playerLoadFile).toHaveBeenCalledWith(
        'https://openlist.example/stream.mp4',
        90,
        undefined,
        { mediaType: 'openlist', mediaId: '5:/Shows/Drama/E02.mp4', title: 'E02.mp4' },
        undefined
      );
    });

    const titleBtn = await screen.findByRole('button', { name: 'E02.mp4' });
    fireEvent.click(titleBtn);
    await waitFor(() => {
      expect(screen.getByText('REMOTE_OPENLIST_5')).toBeTruthy();
    });
  });

  it('URL-encodes special characters in media_id when navigating to detail', async () => {
    getRecentlyPlayed.mockResolvedValue([
      {
        media_type: 'emby',
        media_id: 'ep/with/slash',
        title: '特殊ID单集',
        position: 50,
        duration: 1200,
        watched_at: Math.floor(Date.now() / 1000) - 10,
        server_id: 2,
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/history']}>
        <Routes>
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/detail/:type/:serverId/:id" element={<div>DETAIL_ENCODED_OK</div>} />
        </Routes>
      </MemoryRouter>
    );

    const titleBtn = await screen.findByRole('button', { name: '特殊ID单集' });
    fireEvent.click(titleBtn);
    await waitFor(() => {
      expect(screen.getByText('DETAIL_ENCODED_OK')).toBeTruthy();
    });
  });
});
