// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RemoteBrowser from '../../../src/renderer/pages/RemoteBrowser';
import OpenListSection from '../../../src/renderer/pages/MediaSources/OpenListSection';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-013: OpenListSection & RemoteBrowser breadcrumb UI', () => {
  const listRemoteTree = vi.fn();
  const resolvePlayback = vi.fn();
  const playerLoadFile = vi.fn();
  const listRemoteMounts = vi.fn();
  const saveOpenListMount = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    listRemoteMounts.mockResolvedValue({
      ok: true,
      data: [
        { id: 3, kind: 'openlist', name: 'OpenList 电影', baseUrl: 'http://nas:5244', rootPath: '/movies', purpose: 'video', enabled: true, hasSecret: true },
      ],
    });
    saveOpenListMount.mockResolvedValue({ ok: true, data: { id: 4 } });
    listRemoteTree.mockResolvedValue({
      ok: true,
      data: {
        path: '/movies',
        entries: [
          { name: '科幻片', path: '/movies/科幻片', isDir: true, kind: 'dir', size: 0 },
          { name: 'Inception.mkv', path: '/movies/Inception.mkv', isDir: false, kind: 'video', size: 1024 * 1024 * 500 },
          { name: 'Inception.zh.srt', path: '/movies/Inception.zh.srt', isDir: false, kind: 'subtitle', size: 4096 },
        ],
      },
    });
    resolvePlayback.mockResolvedValue({
      ok: true,
      data: {
        url: 'https://cdn.local/inception.mkv',
        startPosition: 0,
        mediaContext: { mediaType: 'openlist', mediaId: '3:/movies/Inception.mkv', title: 'Inception' },
      },
    });
    playerLoadFile.mockResolvedValue(undefined);

    vi.stubGlobal('electronAPI', {
      listRemoteMounts,
      saveOpenListMount,
      listRemoteTree,
      resolvePlayback,
      playerLoadFile,
    });
  });

  it('browses OpenList directory with breadcrumbs, subtitle badge & plays video', async () => {
    render(
      <MemoryRouter initialEntries={['/remote/openlist/3?dir=%2Fmovies']}>
        <Routes>
          <Route path="/remote/:provider/:sourceId" element={<RemoteBrowser />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Inception.mkv')).toBeTruthy();
    expect(screen.getByText('含同目录字幕')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '播放' }));
    await waitFor(() => {
      expect(resolvePlayback).toHaveBeenCalledWith(
        { provider: 'openlist', sourceId: 3, itemId: '/movies/Inception.mkv' },
        {}
      );
      expect(playerLoadFile).toHaveBeenCalled();
    });
  });

  it('shows retryable role="alert" error when directory load fails', async () => {
    listRemoteTree.mockResolvedValueOnce({ ok: false, error: { message: 'OpenList 连接超时' } });
    render(
      <MemoryRouter initialEntries={['/remote/webdav-tree/2']}>
        <Routes>
          <Route path="/remote/:provider/:sourceId" element={<RemoteBrowser />} />
        </Routes>
      </MemoryRouter>
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('OpenList 连接超时');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(listRemoteTree).toHaveBeenCalledTimes(2);
    });
  });

  it('masks OpenList baseUrl when maskServerUrl is enabled', async () => {
    render(
      <MemoryRouter>
        <OpenListSection maskServerUrl={true} />
      </MemoryRouter>
    );
    expect(await screen.findByText('OpenList 电影')).toBeTruthy();
    expect(screen.getByText(/http:\/\/\*\*\*:5244/)).toBeTruthy();
  });
});
