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

    // 正倒序切换：默认正序 (1. 序幕 在 2. 结局 前)，切换后 2. 结局 在前
    const epBefore = screen.getAllByRole('button', { name: /播放第 \d+ 集/ });
    expect(epBefore[0].getAttribute('aria-label')).toContain('第 1 集');

    fireEvent.click(screen.getByRole('button', { name: '切换为倒序' }));
    const epAfter = screen.getAllByRole('button', { name: /播放第 \d+ 集/ });
    expect(epAfter[0].getAttribute('aria-label')).toContain('第 2 集');

    // 切换为紧凑列表
    fireEvent.click(screen.getByRole('button', { name: '切换为紧凑列表' }));
    expect(screen.getByRole('button', { name: '立即播放第 2 集' })).toBeTruthy();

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
});
