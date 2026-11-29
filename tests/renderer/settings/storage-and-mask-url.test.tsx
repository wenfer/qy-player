// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StorageAboutSettings from '../../../src/renderer/pages/Settings/StorageAboutSettings';
import { useSourceSwitcherStore } from '../../../src/renderer/stores/source-switcher-store';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-011: StorageAboutSettings & privacy server URL masking', () => {
  const listCachePartitions = vi.fn();
  const sweepCache = vi.fn();
  const getQosMetrics = vi.fn();
  const diagnosticsSummary = vi.fn();
  const getSettings = vi.fn();
  const setSettings = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    listCachePartitions.mockResolvedValue({
      ok: true,
      data: [
        { id: 'subtitles', description: '人工导入字幕', fileCount: 2, approxBytes: 4096, sweepable: false },
        { id: 'image-cache', description: '海报磁盘缓存', fileCount: 10, approxBytes: 1024 * 1024, sweepable: true },
      ],
    });
    sweepCache.mockResolvedValue({ ok: true, data: { deletedFiles: 10, freedBytes: 1024 * 1024 } });
    getQosMetrics.mockResolvedValue({
      ok: true,
      data: {
        ttffLastMs: 320,
        ttffAvgMs: 310,
        ttffP95Ms: 420,
        ttffSampleCount: 3,
        bufferingCount: 1,
        directPlayCount: 4,
        transcodeCount: 1,
        hwdecCount: 0,
        swdecCount: 5,
        apiP95Ms: 45,
        apiSampleCount: 8,
      },
    });
    diagnosticsSummary.mockResolvedValue({
      ok: true,
      data: { appVersion: '1.5.0', generatedAt: '2026-01-01', servers: [], partitions: [], subsystems: [] },
    });
    getSettings.mockResolvedValue(false);
    setSettings.mockResolvedValue(undefined);

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });

    vi.stubGlobal('electronAPI', {
      listCachePartitions,
      sweepCache,
      getQosMetrics,
      diagnosticsSummary,
      getSettings,
      setSettings,
      getServers: vi.fn().mockResolvedValue([
        { id: 1, name: 'Home NAS', type: 'jellyfin', base_url: 'http://192.168.10.2:8096', is_active: 1 },
      ]),
      listSources: vi.fn().mockResolvedValue([]),
    });
  });

  it('shows protected badge for non-sweepable partitions and sweeps sweepable ones', async () => {
    render(<StorageAboutSettings />);
    expect(await screen.findByText('subtitles')).toBeTruthy();
    expect(screen.getByText('受保护')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '清理 subtitles' })).toBeNull();
    expect(screen.queryByText('310ms')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /诊断与运行指标/ }));
    expect(await screen.findByText('310ms')).toBeTruthy();
    expect(screen.getByText('4 / 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '清理 image-cache' }));
    await waitFor(() => {
      expect(sweepCache).toHaveBeenCalledWith('image-cache');
    });
  });

  it('toggles security.maskServerUrl and masks server addresses in SourceSwitcherStore', async () => {
    render(<StorageAboutSettings />);
    const checkbox = (await screen.findByLabelText(/隐藏界面上的服务器 IP 与域名/)) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('security.maskServerUrl', true);
    });

    getSettings.mockResolvedValue(true);
    await useSourceSwitcherStore.getState().loadSources();
    const serverEntry = useSourceSwitcherStore.getState().sources.find((s) => s.id === 'server-1');
    expect(serverEntry?.detail).toContain('http://***:8096');
    expect(serverEntry?.detail).not.toContain('192.168.10.2');
  });
});
