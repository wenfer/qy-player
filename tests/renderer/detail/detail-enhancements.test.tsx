// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Detail from '../../../src/renderer/pages/Detail';
import LibraryBrowse from '../../../src/renderer/pages/LibraryBrowse';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.mock('../../../src/renderer/utils/server-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/utils/server-images')>();
  return {
    ...actual,
    getServerMap: vi.fn(async () =>
      new Map([[1, { id: 1, name: 'MainServer', type: 'jellyfin', base_url: 'http://nas:8096' }]])
    ),
  };
});

const getItemDetails = vi.fn();
const getItems = vi.fn();
const getSimilarItems = vi.fn();
const getCatalogItem = vi.fn();

describe('QYP4-007: Detail enhancements (sort/list toggle, actor filmography, BoxSet & Similar)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('electronAPI', {
      getItemDetails,
      getItems,
      getSimilarItems,
      getCatalogItem,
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

  it('toggles episode asc/desc & grid/list, renders actor avatar + filmography dialog, and displays Similar items', async () => {
    getItemDetails.mockImplementation(async (itemId: string) => {
      if (itemId === 'series-1') {
        return {
          Id: 'series-1',
          Name: '测试科幻剧',
          Type: 'Series',
          ProductionYear: 2024,
          People: [
            { Id: 'actor-1', Name: '张三', Type: 'Actor', Role: '主角', PrimaryImageTag: 'tag-actor-1' },
          ],
        };
      }
      if (itemId === 'movie-2') {
        return { Id: 'movie-2', Name: '关联电影', Type: 'Movie', ProductionYear: 2023 };
      }
      return null;
    });

    getItems.mockImplementation(async (parentId: string, options?: Record<string, unknown>) => {
      if (options?.personIds === 'actor-1') {
        return [{ Id: 'movie-2', Name: '张三主演作品', Type: 'Movie', ProductionYear: 2022 }];
      }
      if (parentId === 'series-1' && options?.includeItemTypes === 'Season') {
        return [{ Id: 'season-1', Name: '第 1 季', IndexNumber: 1, SeriesId: 'series-1' }];
      }
      if (parentId === 'season-1') {
        return [
          { Id: 'ep-1', Name: '序幕', IndexNumber: 1, ParentIndexNumber: 1 },
          { Id: 'ep-2', Name: '结局', IndexNumber: 2, ParentIndexNumber: 1 },
        ];
      }
      return [];
    });

    getSimilarItems.mockResolvedValue([
      { Id: 'sim-1', Name: '相似佳作', Type: 'Movie', ProductionYear: 2021 },
    ]);

    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/series-1']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    // 真实演员头像与相似度推荐出现
    expect(await screen.findByText('测试科幻剧')).toBeTruthy();
    const avatarImg = screen.getByAltText('张三') as HTMLImageElement;
    expect(avatarImg.src).toContain('qy-file://image-cache/');
    expect(decodeURIComponent(avatarImg.src)).toContain('/Items/actor-1/Images/Primary');
    expect(await screen.findByText('相似佳作')).toBeTruthy();

    // 正倒序切换：默认倒序 (2. 结局 在 1. 序幕 前)，切换后 1. 序幕 在前
    const epBefore = screen.getAllByRole('button', { name: /播放第 \d+ 集/ });
    expect(epBefore[0].getAttribute('aria-label')).toContain('第 2 集');

    fireEvent.click(screen.getByRole('button', { name: '切换为正序' }));
    const epAfter = screen.getAllByRole('button', { name: /播放第 \d+ 集/ });
    expect(epAfter[0].getAttribute('aria-label')).toContain('第 1 集');

    // 切换为紧凑列表
    fireEvent.click(screen.getByRole('button', { name: '切换为紧凑列表' }));
    expect(screen.getByRole('button', { name: '立即播放第 1 集' })).toBeTruthy();

    // 点击演员打开作品集弹窗并支持跳转
    fireEvent.click(screen.getByRole('button', { name: '查看 张三 的参演作品' }));
    expect(await screen.findByRole('dialog', { name: '张三 的参演作品' })).toBeTruthy();
    const workCard = await screen.findByText('张三主演作品');
    fireEvent.click(workCard);

    await waitFor(() => {
      expect(getItemDetails).toHaveBeenCalledWith('movie-2', 1);
    });
  });

  it('renders BoxSet detail children grid', async () => {
    getItemDetails.mockResolvedValue({
      Id: 'box-1',
      Name: '经典科幻合集',
      Type: 'BoxSet',
    });
    getItems.mockResolvedValue([
      { Id: 'm-1', Name: '合集电影一', Type: 'Movie', ProductionYear: 2020 },
    ]);

    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/box-1']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('合集内容（1）')).toBeTruthy();
    expect(screen.getByText('合集电影一')).toBeTruthy();
  });

  it('renders season tabs & sort/list toggle in local CatalogItemDetailView', async () => {
    getCatalogItem.mockResolvedValue({
      ok: true,
      data: {
        item: { ref: { provider: 'catalog', sourceId: 1, itemId: '10' }, kind: 'series', title: '本地剧集', availability: 'online' },
        metadata: {},
        fieldProviders: {},
        files: [],
        children: [
          { ref: { provider: 'catalog', sourceId: 1, itemId: '11' }, kind: 'season', title: '第 1 季', seasonNumber: 1, availability: 'online' },
          { ref: { provider: 'catalog', sourceId: 1, itemId: '12' }, kind: 'season', title: '第 2 季', seasonNumber: 2, availability: 'online' },
          { ref: { provider: 'catalog', sourceId: 1, itemId: '101' }, kind: 'episode', title: '第一季第一集', seasonNumber: 1, episodeNumber: 1, availability: 'online' },
          { ref: { provider: 'catalog', sourceId: 1, itemId: '201' }, kind: 'episode', title: '第二季第一集', seasonNumber: 2, episodeNumber: 1, availability: 'online' },
        ],
      },
    });

    render(
      <MemoryRouter initialEntries={['/browse/1/item/10']}>
        <Routes>
          <Route path="/browse/:sourceId/item/:itemId" element={<LibraryBrowse />} />
        </Routes>
      </MemoryRouter>
    );

    const s1Tab = await screen.findByRole('tab', { name: '第 1 季' });
    const s2Tab = screen.getByRole('tab', { name: '第 2 季' });
    expect(s1Tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('第一季第一集')).toBeTruthy();
    expect(screen.queryByText('第二季第一集')).toBeNull();

    fireEvent.click(s2Tab);
    expect(screen.getByText('第二季第一集')).toBeTruthy();
    expect(screen.queryByText('第一季第一集')).toBeNull();
  });

  it('falls back to full series episodes when Season list is empty', async () => {
    getItemDetails.mockResolvedValue({
      Id: 'series-flat',
      Name: '平铺剧集',
      Type: 'Series',
      ProductionYear: 2025,
    });
    getItems.mockImplementation(async (parentId: string, options?: Record<string, unknown>) => {
      if (parentId === 'series-flat' && options?.includeItemTypes === 'Season') {
        return [];
      }
      if (parentId === 'series-flat' && options?.includeItemTypes === 'Episode') {
        return [
          { Id: 'ep-f1', Name: '第一集', IndexNumber: 1 },
          { Id: 'ep-f2', Name: '第二集', IndexNumber: 2 },
        ];
      }
      return [];
    });
    getSimilarItems.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/detail/emby/1/series-flat']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('平铺剧集')).toBeTruthy();
    expect(await screen.findByRole('button', { name: '播放第 1 集 第一集' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '播放第 2 集 第二集' })).toBeTruthy();
  });

  it('falls back to series-level episodes when per-season query returns empty', async () => {
    getItemDetails.mockResolvedValue({
      Id: 'series-fb',
      Name: '回退分季剧',
      Type: 'Series',
      ProductionYear: 2025,
    });
    getItems.mockImplementation(async (parentId: string, options?: Record<string, unknown>) => {
      if (parentId === 'series-fb' && options?.includeItemTypes === 'Season') {
        return [
          { Id: 'season-1', Name: '第 1 季', IndexNumber: 1, SeriesId: 'series-fb' },
          { Id: 'season-2', Name: '第 2 季', IndexNumber: 2, SeriesId: 'series-fb' },
        ];
      }
      if (parentId === 'season-1') {
        return [];
      }
      if (parentId === 'series-fb' && options?.includeItemTypes === 'Episode') {
        return [
          { Id: 'ep-s1', Name: '第一季首集', IndexNumber: 1, ParentIndexNumber: 1 },
          { Id: 'ep-s2', Name: '第二季首集', IndexNumber: 1, ParentIndexNumber: 2 },
        ];
      }
      return [];
    });
    getSimilarItems.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/series-fb']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('回退分季剧')).toBeTruthy();
    expect(await screen.findByRole('button', { name: '播放第 1 集 第一季首集' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '播放第 1 集 第二季首集' })).toBeNull();
  });

  it('refreshes episode progress & resume button immediately on progress:on-updated even if server returns stale UserData', async () => {
    let progressListener: ((payload: {
      mediaType: string;
      mediaId: string;
      position: number;
      duration?: number;
      isFinished: boolean;
      serverId?: number;
      final?: boolean;
    }) => void) | null = null;

    const resolveSeriesResumeOfType = vi.fn(async (eps: Array<{ itemId: string; progress?: { isFinished?: boolean } }>) => {
      const ep1 = eps.find((e) => e.itemId === 'ep-1');
      if (ep1?.progress?.isFinished) {
        return {
          ok: true,
          data: {
            itemId: 'ep-2',
            seasonNumber: 1,
            episodeNumber: 2,
            position: 0,
            reason: 'next-episode',
          },
        };
      }
      return {
        ok: true,
        data: {
          itemId: 'ep-1',
          seasonNumber: 1,
          episodeNumber: 1,
          position: 0,
          reason: 'start',
        },
      };
    });

    vi.stubGlobal('electronAPI', {
      getItemDetails,
      getItems,
      getSimilarItems,
      getCatalogItem,
      getSettings: vi.fn(async () => null),
      getProgress: vi.fn(async () => null),
      onProgressUpdated: vi.fn((cb: NonNullable<typeof progressListener>) => {
        progressListener = cb;
        return () => {
          progressListener = null;
        };
      }),
      isFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: false } })),
      toggleFavorite: vi.fn(async () => ({ ok: true, data: { isFavorite: true } })),
      onPlayerStateChange: vi.fn(() => () => undefined),
      resolveSeriesResumeOfType,
      probeItem: vi.fn(async () => ({ ok: true, data: { status: 'unsupported' } })),
      setEpisodeNav: vi.fn(async () => undefined),
      listSources: vi.fn(async () => []),
      listFavorites: vi.fn(async () => ({ ok: true, data: [] })),
      listVideoPlaylists: vi.fn(async () => ({ ok: true, data: [] })),
    });

    getItemDetails.mockResolvedValue({
      Id: 'series-prog',
      Name: '进度刷新测试剧',
      Type: 'Series',
      ProductionYear: 2026,
    });
    // Server keeps returning stale Played=false to test optimistic/merge guard
    getItems.mockImplementation(async (parentId: string, options?: Record<string, unknown>) => {
      if (parentId === 'series-prog' && options?.includeItemTypes === 'Season') {
        return [{ Id: 'season-1', Name: '第 1 季', IndexNumber: 1, SeriesId: 'series-prog' }];
      }
      if (parentId === 'season-1' || (parentId === 'series-prog' && options?.includeItemTypes === 'Episode')) {
        return [
          { Id: 'ep-1', Name: '第1集', IndexNumber: 1, ParentIndexNumber: 1, RunTimeTicks: 24_000_000_000 },
          { Id: 'ep-2', Name: '第2集', IndexNumber: 2, ParentIndexNumber: 1, RunTimeTicks: 24_000_000_000 },
        ];
      }
      return [];
    });
    getSimilarItems.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/detail/jellyfin/1/series-prog']}>
        <Routes>
          <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('button', { name: /播放第一集 S01E01/ })).toBeTruthy();
    expect(screen.queryByText('已看完')).toBeNull();
    expect(progressListener).toBeTruthy();

    progressListener!({
      mediaType: 'jellyfin',
      mediaId: 'ep-1',
      position: 2400,
      duration: 2400,
      isFinished: true,
      serverId: 1,
      final: true,
    });

    expect(await screen.findByText('已看完')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /播放下一集 S01E02/ })).toBeTruthy();
  });
});
