// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MediaSources from '../../../src/renderer/pages/MediaSources';
import SourceSwitcher from '../../../src/renderer/components/SourceSwitcher';
import { useSourceSwitcherStore } from '../../../src/renderer/stores/source-switcher-store';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const detectServer = vi.fn();
const discoverLanServers = vi.fn();
const pingSources = vi.fn();
const getServers = vi.fn();
const listSources = vi.fn();

describe('QYP4-006: server auto-detect, LAN discovery & RTT badge UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSourceSwitcherStore.setState({
      sources: [{ id: 'all', type: 'all', name: '全部媒体源', detail: '全部' }],
      activeId: 'all',
      isOpen: false,
      pingMap: {},
    });
    getServers.mockResolvedValue([
      {
        id: 1,
        type: 'jellyfin',
        name: '家庭影库',
        base_url: 'http://192.168.1.10:8096',
        hasCredential: true,
        username: 'alice',
        user_id: 'u1',
        is_active: 1,
      },
    ]);
    listSources.mockResolvedValue([]);
    pingSources.mockResolvedValue({
      ok: true,
      data: {
        'server-1': { key: 'server-1', ok: true, rttMs: 18, status: 'online' },
      },
    });
    detectServer.mockResolvedValue({
      ok: true,
      data: {
        serverType: 'emby',
        serverName: '客厅 Emby',
        normalizedUrl: 'http://192.168.1.50:8096',
      },
    });
    discoverLanServers.mockResolvedValue({
      ok: true,
      data: [
        {
          id: 'srv-lan-1',
          name: '局域网测试服',
          url: 'http://192.168.1.99:8096',
          serverType: 'jellyfin',
          source: 'udp',
        },
      ],
    });
    vi.stubGlobal('electronAPI', {
      getServers,
      saveServer: vi.fn(),
      testServer: vi.fn(),
      detectServer,
      discoverLanServers,
      pingSources,
      listSources,
      isSecretsPersistent: vi.fn(async () => true),
      sourceHealth: vi.fn(),
      onScanProgress: vi.fn(() => () => undefined),
    });
  });

  it('auto-detects server type & name inside ServerForm and shows LAN discovery + RTT badge', async () => {
    render(
      <MemoryRouter>
        <MediaSources />
      </MemoryRouter>
    );

    // RTT 延迟徽标显示在服务器卡片上
    expect(await screen.findByText('18ms')).toBeTruthy();

    // 扫描局域网并快速填入
    fireEvent.click(screen.getByRole('button', { name: /扫描局域网/ }));
    expect(await screen.findByText('局域网测试服')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '快速填入' }));

    // 表单已按发现结果填入
    const urlInput = (await screen.findByLabelText(/服务器地址/)) as HTMLInputElement;
    expect(urlInput.value).toBe('http://192.168.1.99:8096');

    // 修改输入并点击自动识别
    fireEvent.change(urlInput, { target: { value: '192.168.1.50:8096' } });
    fireEvent.change(screen.getByLabelText(/^名称$/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '自动识别' }));

    await waitFor(() => {
      expect(detectServer).toHaveBeenCalledWith('192.168.1.50:8096');
      expect((screen.getByLabelText(/^类型$/) as HTMLSelectElement).value).toBe('emby');
      expect((screen.getByLabelText(/^名称$/) as HTMLInputElement).value).toBe('客厅 Emby');
    });
  });

  it('displays RTT latency badges inside SourceSwitcher dropdown', async () => {
    render(
      <MemoryRouter>
        <SourceSwitcher />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(getServers).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: /当前媒体源/ }));
    expect(await screen.findByText('18ms')).toBeTruthy();
  });
});
