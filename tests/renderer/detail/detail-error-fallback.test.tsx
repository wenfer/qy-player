// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Detail from '../../../src/renderer/pages/Detail';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.mock('../../../src/renderer/utils/server-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/utils/server-images')>();
  return {
    ...actual,
    getServerMap: vi.fn(async () =>
      new Map([[1, { id: 1, name: 'MainEmby', type: 'emby', base_url: 'http://emby.local:8096', is_active: 1 }]])
    ),
  };
});

const getItemDetails = vi.fn();
const getItems = vi.fn();

describe('Detail page null-payload guard and episode resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('electronAPI', {
      getItemDetails,
      getItems,
      getSimilarItems: vi.fn(async () => []),
      getCatalogItem: vi.fn(async () => null),
      getSettings: vi.fn(async () => null),
      getProgress: vi.fn(async () => null),
      isFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: false } })),
      toggleFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: true } })),
      onPlayerStateChange: vi.fn(() => () => undefined),
      resolveSeriesResumeOfType: vi.fn(async () => ({ ok: true, data: null })),
      probeItem: vi.fn(async () => ({ ok: true, data: { status: 'unsupported' } })),
      setEpisodeNav: vi.fn(async () => undefined),
      listSources: vi.fn(async () => []),
      listFavorites: vi.fn(async () => ({ ok: true, data: [] })),
      listVideoPlaylists: vi.fn(async () => ({ ok: true, data: [] })),
    });
  });

  it('renders friendly error UI with back/retry actions instead of crashing when getItemDetails returns null', async () => {
    getItemDetails.mockResolvedValue(null);

    render(
      <MemoryRouter initialEntries={['/history', '/detail/emby/1/ep-missing']} initialIndex={1}>
        <Routes>
          <Route path="/history" element={<div>HISTORY_PAGE</div>} />
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toBeTruthy();
    expect(screen.getByText('加载失败')).toBeTruthy();
    expect(screen.queryByText(/Cannot read properties of null/i)).toBeNull();
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }));
    await waitFor(() => {
      expect(screen.getByText('HISTORY_PAGE')).toBeTruthy();
    });
  });

  it('loads parent Series details when entering from an Episode history record', async () => {
    getItemDetails.mockImplementation(async (itemId: string) => {
      if (itemId === 'ep-101') {
        return {
          Id: 'ep-101',
          Name: '第一集 初遇',
          Type: 'Episode',
          SeriesId: 'series-10',
          ParentIndexNumber: 1,
          IndexNumber: 1,
        };
      }
      if (itemId === 'series-10') {
        return {
          Id: 'series-10',
          Name: '测试连续剧',
          Type: 'Series',
          ProductionYear: 2025,
        };
      }
      return null;
    });
    getItems.mockImplementation(async (_parentId: string, opts?: { includeItemTypes?: string }) => {
      if (opts?.includeItemTypes === 'Season') {
        return [{ Id: 'season-1', Name: '第 1 季', IndexNumber: 1, SeriesId: 'series-10' }];
      }
      if (opts?.includeItemTypes === 'Episode') {
        return [{ Id: 'ep-101', Name: '第一集 初遇', IndexNumber: 1, ParentIndexNumber: 1 }];
      }
      return [];
    });

    render(
      <MemoryRouter initialEntries={['/detail/emby/1/ep-101']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('测试连续剧')).toBeTruthy();
    expect(screen.getByText('第 1 季')).toBeTruthy();
    expect(addToast).not.toHaveBeenCalledWith(expect.stringContaining('加载详情失败'), 'error');
  });
});
