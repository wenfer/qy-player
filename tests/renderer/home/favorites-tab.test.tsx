// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Home from '../../../src/renderer/pages/Home';
import type { FavoriteItem } from '../../../src/shared/types';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const unifiedContinueWatching = vi.fn();
const unifiedRecent = vi.fn();
const getServers = vi.fn();
const getLibraries = vi.fn();
const listFavorites = vi.fn();

vi.stubGlobal('electronAPI', {
  unifiedContinueWatching,
  unifiedRecent,
  getServers,
  getLibraries,
  listFavorites,
  resolvePlayback: vi.fn(),
  playerLoadFile: vi.fn(),
  getProgress: vi.fn().mockResolvedValue({ ok: true, data: null }),
  onPlayerStateChange: vi.fn().mockReturnValue(() => undefined),
  getPlayerState: vi.fn().mockResolvedValue({ ok: true, data: {} }),
  playerGetState: vi.fn().mockResolvedValue({ ok: true, data: {} }),
});

const mockServers = [
  { id: 1, name: 'HomeServer', type: 'jellyfin', base_url: 'http://localhost:8096', is_active: 1 },
];

const mockFavorites: FavoriteItem[] = [
  {
    id: 1,
    targetId: 'jellyfin:1:fav-1',
    provider: 'jellyfin',
    serverId: 1,
    itemId: 'fav-1',
    title: '星际穿越',
    itemType: 'Movie',
    year: 2014,
    rating: 9.3,
  },
  {
    id: 2,
    targetId: 'jellyfin:1:fav-2',
    provider: 'jellyfin',
    serverId: 1,
    itemId: 'fav-2',
    title: '流浪地球 2',
    itemType: 'Movie',
    year: 2023,
    rating: 8.8,
  },
];

describe('Home floating tabs: home & favorites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServers.mockResolvedValue(mockServers);
    getLibraries.mockResolvedValue([]);
    unifiedContinueWatching.mockResolvedValue({ ok: true, data: [] });
    unifiedRecent.mockResolvedValue({ ok: true, data: [] });
  });

  it('renders floating tabs with count badge and switches between home and favorites', async () => {
    listFavorites.mockResolvedValue({ ok: true, data: mockFavorites });

    render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('tab-home')).toBeTruthy();
      expect(screen.getByTestId('tab-favorites')).toBeTruthy();
    });

    // 收藏按钮内应当展示数量徽章 "2"
    expect(screen.getByText('2')).toBeTruthy();

    // 点击切换到「收藏」Tab
    const favTab = screen.getByTestId('tab-favorites');
    fireEvent.click(favTab);

    // 页面标题变为「我的收藏」，并展示收藏项目
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: '我的收藏' })).toBeTruthy();
      expect(screen.getByText('星际穿越')).toBeTruthy();
      expect(screen.getByText('流浪地球 2')).toBeTruthy();
    });

    // 再次点击「首页」Tab
    const homeTab = screen.getByTestId('tab-home');
    fireEvent.click(homeTab);

    // 页面标题切回「首页」
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: '首页' })).toBeTruthy();
    });
  });

  it('renders friendly empty state when there are no favorites', async () => {
    listFavorites.mockResolvedValue({ ok: true, data: [] });

    render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('tab-favorites')).toBeTruthy();
    });

    const favTab = screen.getByTestId('tab-favorites');
    fireEvent.click(favTab);

    await waitFor(() => {
      expect(screen.getByText('暂无收藏影片')).toBeTruthy();
      expect(screen.getByText(/在影片或剧集详情页点击「收藏」按钮/)).toBeTruthy();
    });

    // 点击空状态引导按钮切回首页
    const backBtn = screen.getByRole('button', { name: '浏览首页内容' });
    fireEvent.click(backBtn);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: '首页' })).toBeTruthy();
    });
  });
});
