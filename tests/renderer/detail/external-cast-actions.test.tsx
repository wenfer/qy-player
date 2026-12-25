// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import ExternalCastActions from '../../../src/renderer/components/ExternalCastActions';

afterEach(() => {
  cleanup();
});

const resolvePlayback = vi.fn();
const listExternalPlayers = vi.fn();
const launchExternalPlayer = vi.fn();
const discoverDlnaDevices = vi.fn();
const castToDlna = vi.fn();
const stopDlnaCast = vi.fn();
const setSettings = vi.fn();

  beforeEach(() => {
  vi.clearAllMocks();
  resolvePlayback.mockResolvedValue({
    ok: true,
    data: {
      url: 'https://emby.local/Videos/123/stream?static=true',
      startPosition: 30,
      mediaContext: { title: 'Test Movie' },
    },
  });
  listExternalPlayers.mockResolvedValue({
    ok: true,
    data: [
      { id: 'vlc', name: 'VLC Media Player', path: '/usr/bin/vlc', available: true },
      { id: 'iina', name: 'IINA', path: null, available: false },
    ],
  });
  launchExternalPlayer.mockResolvedValue({ ok: true, path: '/usr/bin/vlc', pid: 99 });
  discoverDlnaDevices.mockResolvedValue({
    ok: true,
    data: [
      {
        udn: 'uuid:living-tv',
        friendlyName: '客厅电视',
        modelName: 'Android TV',
        location: 'http://192.168.1.20:8008/desc.xml',
        controlUrl: 'http://192.168.1.20:8008/avt',
      },
    ],
  });
  castToDlna.mockResolvedValue({ ok: true });
  stopDlnaCast.mockResolvedValue({ ok: true });
  setSettings.mockResolvedValue({ ok: true });

  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      resolvePlayback,
      listExternalPlayers,
      launchExternalPlayer,
      discoverDlnaDevices,
      castToDlna,
      stopDlnaCast,
      setSettings,
    },
  });

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  });
});

describe('QYP4-019 ExternalCastActions', () => {
  it('copies direct stream URL to clipboard', async () => {
    render(
      <ExternalCastActions
        mediaRef={{ provider: 'jellyfin', serverId: 1, itemId: '123' }}
        title="Test Movie"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '复制直链' }));

    await waitFor(() => {
      expect(resolvePlayback).toHaveBeenCalledWith(
        { provider: 'jellyfin', serverId: 1, itemId: '123' },
        { mode: 'direct' }
      );
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        'https://emby.local/Videos/123/stream?static=true'
      );
    });
  });

  it('lists detected external players and launches selected player', async () => {
    render(
      <ExternalCastActions
        mediaRef={{ provider: 'emby', serverId: 2, itemId: '456' }}
        title="Episode 2"
        startPosition={120}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '外部播放器' }));
    const vlcBtn = await screen.findByRole('button', { name: 'VLC Media Player' });
    fireEvent.click(vlcBtn);

    await waitFor(() => {
      expect(launchExternalPlayer).toHaveBeenCalledWith({
        playerId: 'vlc',
        url: 'https://emby.local/Videos/123/stream?static=true',
        startPosition: 120,
        title: 'Episode 2',
      });
    });
  });

  it('shows copy URL, external player, and DLNA cast buttons by default', () => {
    render(
      <ExternalCastActions
        mediaRef={{ provider: 'jellyfin', serverId: 1, itemId: '123' }}
        title="Test Movie"
      />
    );

    expect(screen.getByRole('button', { name: '复制直链' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '外部播放器' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'DLNA 投屏' })).toBeTruthy();
  });

  it('discovers DLNA devices, handles retry error alert, and casts/stops cleanly', async () => {
    discoverDlnaDevices.mockResolvedValueOnce({ ok: false, error: { message: '网络超时' } });

    render(
      <ExternalCastActions
        mediaRef={{ provider: 'catalog', sourceId: 3, itemId: '789' }}
        title="Local Film"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'DLNA 投屏' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('网络超时');

    discoverDlnaDevices.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          udn: 'uuid:living-tv',
          friendlyName: '客厅电视',
          modelName: 'Android TV',
          location: 'http://192.168.1.20:8008/desc.xml',
          controlUrl: 'http://192.168.1.20:8008/avt',
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    const castBtn = await screen.findByRole('button', { name: '投屏' });
    fireEvent.click(castBtn);

    await waitFor(() => {
      expect(castToDlna).toHaveBeenCalledWith({
        controlUrl: 'http://192.168.1.20:8008/avt',
        url: 'https://emby.local/Videos/123/stream?static=true',
        title: 'Local Film',
      });
    });

    const stopBtn = await screen.findByRole('button', { name: '停止投屏' });
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(stopDlnaCast).toHaveBeenCalledWith('http://192.168.1.20:8008/avt');
    });
  });
});
