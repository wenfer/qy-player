// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Home from '../../../src/renderer/pages/Home';
import GlobalSearchModal from '../../../src/renderer/components/GlobalSearchModal';

const {
  getServers,
  getLibraries,
  unifiedContinueWatching,
  unifiedNextUp,
  unifiedBoxSets,
  unifiedRecent,
  unifiedSearch,
  listFavorites,
  listSources,
  getSettings,
  setSettings,
  addToast,
} = vi.hoisted(() => ({
  getServers: vi.fn(),
  getLibraries: vi.fn(),
  unifiedContinueWatching: vi.fn(),
  unifiedNextUp: vi.fn(),
  unifiedBoxSets: vi.fn(),
  unifiedRecent: vi.fn(),
  unifiedSearch: vi.fn(),
  listFavorites: vi.fn(),
  listSources: vi.fn(),
  getSettings: vi.fn(),
  setSettings: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getServers,
  getLibraries,
  unifiedContinueWatching,
  unifiedNextUp,
  unifiedBoxSets,
  unifiedRecent,
  unifiedSearch,
  listFavorites,
  listSources,
  getSettings,
  setSettings,
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
  getProgress: vi.fn().mockResolvedValue({ ok: true, data: null }),
  onPlayerStateChange: vi.fn().mockReturnValue(() => undefined),
  getPlayerState: vi.fn().mockResolvedValue({ ok: true, data: {} }),
  playerGetState: vi.fn().mockResolvedValue({ ok: true, data: {} }),
});

beforeEach(() => {
  vi.clearAllMocks();
  getServers.mockResolvedValue([{ id: 1, name: '主服', type: 'jellyfin', base_url: 'http://j:8096', is_active: 1 }]);
  getLibraries.mockResolvedValue([]);
  listFavorites.mockResolvedValue({ ok: true, data: [] });
  listSources.mockResolvedValue([{ id: 3, name: 'NAS盘', kind: 'webdav' }]);
  getSettings.mockResolvedValue(['历史词']);
  setSettings.mockResolvedValue(undefined);
  unifiedContinueWatching.mockResolvedValue({
    ok: true,
    data: [{ ref: { provider: 'jellyfin', serverId: 1, itemId: 'ep1' }, title: '重复集', kind: 'Episode' }],
  });
  unifiedNextUp.mockResolvedValue({
    ok: true,
    data: [
      { ref: { provider: 'jellyfin', serverId: 1, itemId: 'ep1' }, title: '重复集', kind: 'Episode' },
      { ref: { provider: 'jellyfin', serverId: 1, itemId: 'ep2' }, title: '新待播集', kind: 'Episode' },
    ],
  });
  unifiedBoxSets.mockResolvedValue({
    ok: true,
    data: [{ ref: { provider: 'jellyfin', serverId: 1, itemId: 'box1' }, title: '诺兰合集', kind: 'BoxSet' }],
  });
  unifiedRecent.mockResolvedValue({ ok: true, data: [] });
  unifiedSearch.mockResolvedValue({
    ok: true,
    data: {
      items: [
        { ref: { provider: 'jellyfin', serverId: 1, itemId: 'm1' }, title: '星际穿越', kind: 'Movie', year: 2014 },
        { ref: { provider: 'catalog', sourceId: 3, itemId: '9' }, title: '星际本地版', kind: 'movie', year: 2014 },
      ],
      page: 1,
      total: 2,
    },
  });
});

describe('QYP4-004 Home Next Up / BoxSets & Ctrl+K GlobalSearchModal', () => {
  it('renders deduplicated Next Up and BoxSets rows on Home', async () => {
    render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>
    );

    await screen.findByText('接下来播放');
    expect(screen.getByText('新待播集')).toBeTruthy();
    expect(screen.getAllByText('重复集')).toHaveLength(1);
    expect(screen.getByText('精选合集')).toBeTruthy();
    expect(screen.getByText('诺兰合集')).toBeTruthy();
  });

  it('opens GlobalSearchModal on Ctrl+K, shows source badges, and manages search history', async () => {
    render(
      <MemoryRouter>
        <GlobalSearchModal />
      </MemoryRouter>
    );

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByLabelText('全局搜索关键词');
    expect(screen.getByText('历史词')).toBeTruthy();

    fireEvent.change(input, { target: { value: '星际' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByText('星际穿越')).toBeTruthy();
      expect(screen.getByText('主服')).toBeTruthy();
      expect(screen.getByText('WebDAV · NAS盘')).toBeTruthy();
    });
    expect(setSettings).toHaveBeenCalledWith('search.history', ['星际', '历史词']);

    fireEvent.click(screen.getByRole('button', { name: '删除历史 历史词' }));
    expect(setSettings).toHaveBeenCalledWith('search.history', ['星际']);

    fireEvent.click(screen.getByRole('button', { name: '清空历史' }));
    expect(setSettings).toHaveBeenCalledWith('search.history', []);
  });
});
