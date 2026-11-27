// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TraktSettingsCard from '../../../src/renderer/pages/Settings/TraktSettingsCard';

const getTraktStatus = vi.fn();
const startTraktDeviceAuth = vi.fn();
const pollTraktDeviceToken = vi.fn();
const saveTraktCredentials = vi.fn();
const setTraktEnabled = vi.fn();
const disconnectTrakt = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  getTraktStatus.mockResolvedValue({
    ok: true,
    data: { enabled: false, connected: false, hasClientId: false },
  });
  saveTraktCredentials.mockResolvedValue({ ok: true, data: { username: 'moviefan' } });
  startTraktDeviceAuth.mockResolvedValue({
    ok: true,
    data: { deviceCode: 'd1', userCode: 'TRAKT-99', verificationUrl: 'https://trakt.tv/activate' },
  });
  pollTraktDeviceToken.mockResolvedValue({ ok: true, data: { status: 'authorized', username: 'moviefan' } });
  setTraktEnabled.mockResolvedValue({ ok: true, data: { enabled: false, connected: true, hasClientId: true, username: 'moviefan' } });
  disconnectTrakt.mockResolvedValue({ ok: true, data: { enabled: false, connected: false, hasClientId: false } });

  vi.stubGlobal('electronAPI', {
    getTraktStatus,
    startTraktDeviceAuth,
    pollTraktDeviceToken,
    saveTraktCredentials,
    setTraktEnabled,
    disconnectTrakt,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-024 TraktSettingsCard UI', () => {
  it('validates and saves Trakt Client ID + Access Token', async () => {
    render(<TraktSettingsCard />);

    fireEvent.change(screen.getByLabelText('Trakt Client ID'), { target: { value: 'cid-123' } });
    fireEvent.change(screen.getByLabelText('Trakt Access Token'), { target: { value: 'tok-abc' } });

    getTraktStatus.mockResolvedValueOnce({
      ok: true,
      data: { enabled: true, connected: true, hasClientId: true, username: 'moviefan' },
    });

    fireEvent.click(screen.getByRole('button', { name: '验证并保存令牌' }));

    await waitFor(() =>
      expect(saveTraktCredentials).toHaveBeenCalledWith({
        clientId: 'cid-123',
        accessToken: 'tok-abc',
        clientSecret: undefined,
      })
    );
    expect(await screen.findByText('moviefan')).toBeTruthy();
  });

  it('starts and polls device code authorization', async () => {
    render(<TraktSettingsCard />);

    fireEvent.change(screen.getByLabelText('Trakt Client ID'), { target: { value: 'cid-123' } });
    fireEvent.change(screen.getByLabelText('Trakt Client Secret'), { target: { value: 'sec-456' } });
    fireEvent.click(screen.getByRole('button', { name: '获取设备码授权' }));

    expect(await screen.findByText('TRAKT-99')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '我已授权' }));

    await waitFor(() =>
      expect(pollTraktDeviceToken).toHaveBeenCalledWith({
        clientId: 'cid-123',
        clientSecret: 'sec-456',
        deviceCode: 'd1',
      })
    );
  });
});
