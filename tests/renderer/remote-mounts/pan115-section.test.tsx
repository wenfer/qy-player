// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Pan115Section from '../../../src/renderer/pages/MediaSources/Pan115Section';

const listRemoteMounts = vi.fn();
const save115Mount = vi.fn();
const start115QrLogin = vi.fn();
const poll115QrLogin = vi.fn();
const removeRemoteMount = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  listRemoteMounts.mockResolvedValue({
    ok: true,
    data: [
      {
        id: 12,
        kind: '115',
        name: '我的 115',
        baseUrl: 'https://webapi.115.com',
        rootPath: '/',
        username: '115影迷',
        purpose: 'video',
        enabled: true,
        hasSecret: true,
      },
    ],
  });
  save115Mount.mockResolvedValue({ ok: true, data: { id: 13 } });
  start115QrLogin.mockResolvedValue({
    ok: true,
    data: { uid: 'u1', sign: 's1', time: 100, qrcodeUrl: 'https://qr/test.png' },
  });
  poll115QrLogin.mockResolvedValue({ ok: true, data: { status: 'waiting' } });
  removeRemoteMount.mockResolvedValue({ ok: true });

  vi.stubGlobal('electronAPI', {
    listRemoteMounts,
    save115Mount,
    start115QrLogin,
    poll115QrLogin,
    removeRemoteMount,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-022 Pan115Section UI', () => {
  it('renders existing 115 mounts and saves new Cookie mount', async () => {
    render(
      <MemoryRouter>
        <Pan115Section />
      </MemoryRouter>
    );

    expect(await screen.findByText('我的 115')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '添加 115 云盘' }));
    fireEvent.change(screen.getByLabelText('115 Cookie'), {
      target: { value: 'UID=1; CID=2; SEID=3' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存 Cookie' }));

    await waitFor(() =>
      expect(save115Mount).toHaveBeenCalledWith({
        name: '115 云盘',
        cookies: 'UID=1; CID=2; SEID=3',
      })
    );
  });

  it('starts official QR login flow cleanly', async () => {
    render(
      <MemoryRouter>
        <Pan115Section />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: '添加 115 云盘' }));
    fireEvent.click(screen.getByRole('button', { name: '官方扫码登录' }));

    expect(await screen.findByAltText('115 登录二维码')).toBeTruthy();
  });
});
