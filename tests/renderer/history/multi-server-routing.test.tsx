// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HistoryPage from '../../../src/renderer/pages/History';

const { getRecentlyPlayed, getServers, addToast } = vi.hoisted(() => ({
  getRecentlyPlayed: vi.fn(),
  getServers: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getRecentlyPlayed,
  getServers,
  clearHistory: vi.fn(),
  deleteHistoryItem: vi.fn(),
  playerLoadFile: vi.fn(),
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
});
