// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DownloadsPage from '../../../src/renderer/pages/Downloads';

const listDownloads = vi.fn();
const getDownloadStats = vi.fn();
const pauseDownload = vi.fn();
const resumeDownload = vi.fn();
const removeDownload = vi.fn();
const resolvePlayback = vi.fn();
const playerLoadFile = vi.fn();
const onDownloadProgress = vi.fn(() => () => undefined);
const setDownloadQuota = vi.fn();
const pickDownloadDir = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  listDownloads.mockResolvedValue({
    ok: true,
    data: [
      {
        id: 1,
        provider: 'jellyfin',
        ownerId: 1,
        itemId: 'mv-1',
        title: '沙丘 2',
        filePath: '/tmp/downloads/dune2.mkv',
        totalBytes: 2000,
        downloadedBytes: 2000,
        status: 'completed',
      },
      {
        id: 2,
        provider: 'jellyfin',
        ownerId: 1,
        itemId: 'ep-3',
        seriesName: '三体',
        seasonNumber: 1,
        episodeNumber: 3,
        title: '第 3 集',
        filePath: '/tmp/downloads/ep3.mkv',
        totalBytes: 1000,
        downloadedBytes: 400,
        status: 'downloading',
      },
    ],
  });
  getDownloadStats.mockResolvedValue({
    ok: true,
    data: { downloadDir: '/tmp/downloads', usedBytes: 2400, quotaBytes: 10 * 1024 * 1024 * 1024 },
  });
  pauseDownload.mockResolvedValue({ ok: true });
  resumeDownload.mockResolvedValue({ ok: true });
  removeDownload.mockResolvedValue({ ok: true });
  resolvePlayback.mockResolvedValue({
    ok: true,
    data: { url: '/tmp/downloads/dune2.mkv', startPosition: 0, mediaContext: { mediaType: 'jellyfin', mediaId: 'mv-1' } },
  });
  playerLoadFile.mockResolvedValue(undefined);
  setDownloadQuota.mockResolvedValue({ ok: true });
  pickDownloadDir.mockResolvedValue({ ok: true, data: '/tmp/custom-dl' });

  vi.stubGlobal('electronAPI', {
    listDownloads,
    getDownloadStats,
    pauseDownload,
    resumeDownload,
    removeDownload,
    resolvePlayback,
    playerLoadFile,
    onDownloadProgress,
    setDownloadQuota,
    pickDownloadDir,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-023 DownloadsPage UI', () => {
  it('renders completed and active downloads, plays offline file, pauses & deletes tasks', async () => {
    render(<DownloadsPage />);

    expect(await screen.findByText('沙丘 2')).toBeTruthy();
    expect(screen.getByText('三体 · S01E03 第 3 集')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '离线播放' }));
    await waitFor(() =>
      expect(playerLoadFile).toHaveBeenCalledWith(
        '/tmp/downloads/dune2.mkv',
        0,
        undefined,
        expect.objectContaining({ mediaId: 'mv-1' })
      )
    );

    fireEvent.click(screen.getByRole('button', { name: '暂停 第 3 集' }));
    expect(pauseDownload).toHaveBeenCalledWith(2);

    fireEvent.click(screen.getByRole('button', { name: '删除 沙丘 2' }));
    expect(removeDownload).toHaveBeenCalledWith(1);
  });

  it('shows retryable error alert on load failure', async () => {
    listDownloads.mockResolvedValueOnce({ ok: false, error: { message: '磁盘访问异常' } });
    render(<DownloadsPage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('磁盘访问异常');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('沙丘 2')).toBeTruthy();
  });
});
