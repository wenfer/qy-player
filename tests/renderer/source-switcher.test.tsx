// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import SourceSwitcher from '../../src/renderer/components/SourceSwitcher';
import { useSourceSwitcherStore } from '../../src/renderer/stores/source-switcher-store';

const getServers = vi.fn();
const listSources = vi.fn();

vi.stubGlobal('electronAPI', {
  getServers,
  listSources,
});

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location-display">{location.pathname}</div>;
}

describe('SourceSwitcher component (Apple style 1st-level media source switcher)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();

    useSourceSwitcherStore.setState({
      sources: [
        { id: 'all', type: 'all', name: '全部媒体源', detail: '聚合所有在线服务器与本地目录' },
        {
          id: 'server-1',
          type: 'server',
          name: '家庭影音',
          detail: 'Jellyfin 服务器 · http://192.168.1.100:8096',
          serverId: 1,
          serverType: 'jellyfin',
        },
        {
          id: 'source-10',
          type: 'local',
          name: '本地4K影片',
          detail: '/data/movies',
          sourceId: 10,
          sourceRoot: '/data/movies',
        },
      ],
      activeId: 'all',
      isOpen: false,
      loading: false,
    });
  });

  it('renders active source in trigger card and toggles popover', async () => {
    render(
      <MemoryRouter>
        <SourceSwitcher />
      </MemoryRouter>
    );

    const trigger = screen.getByRole('button', { name: /当前媒体源：全部媒体源/ });
    expect(trigger).toBeTruthy();

    // 点击展开
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: '选择媒体源' })).toBeTruthy();
    expect(screen.getByText('家庭影音')).toBeTruthy();
    expect(screen.getByText('本地4K影片')).toBeTruthy();
  });

  it('filters sources based on search input', async () => {
    render(
      <MemoryRouter>
        <SourceSwitcher />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /当前媒体源：全部媒体源/ }));
    const input = screen.getByPlaceholderText('搜索媒体源与服务器…');
    expect(input).toBeTruthy();

    fireEvent.change(input, { target: { value: '家庭' } });
    expect(screen.getByText('家庭影音')).toBeTruthy();
    expect(screen.queryByText('本地4K影片')).toBeNull();
  });

  it('selects a server source and sets home server preference', async () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <SourceSwitcher />
        <LocationDisplay />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /当前媒体源：全部媒体源/ }));

    const serverOption = screen.getByText('家庭影音');
    fireEvent.click(serverOption);

    // 状态切换
    expect(useSourceSwitcherStore.getState().activeId).toBe('server-1');
    expect(useSourceSwitcherStore.getState().isOpen).toBe(false);

    // 检查关联的 home 选中服务器
    expect(localStorage.getItem('qy_home_selected_server')).toBe('1');

    // 导航回首页
    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).toBe('/');
    });
  });

  it('selects a local source and triggers navigation to browse page', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <SourceSwitcher />
        <LocationDisplay />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /当前媒体源：全部媒体源/ }));

    const localOption = screen.getByText('本地4K影片');
    fireEvent.click(localOption);

    expect(useSourceSwitcherStore.getState().activeId).toBe('source-10');
    expect(useSourceSwitcherStore.getState().isOpen).toBe(false);

    await waitFor(() => {
      expect(screen.getByTestId('location-display').textContent).toBe('/browse/10');
    });
  });

  it('closes popover on ESC key', async () => {
    render(
      <MemoryRouter>
        <SourceSwitcher />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /当前媒体源：全部媒体源/ }));
    expect(screen.getByRole('listbox', { name: '选择媒体源' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: '选择媒体源' })).toBeNull();
    });
  });
});
