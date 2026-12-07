// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LicenseModal from '../../../src/renderer/components/LicenseModal';
import LicenseSection from '../../../src/renderer/pages/Settings/LicenseSection';
import { useLicenseStore } from '../../../src/renderer/stores/license-store';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('License UI (LicenseModal & LicenseSection)', () => {
  const activateLicenseOffline = vi.fn();
  const deactivateLicense = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    act(() => {
      useLicenseStore.setState({
        status: {
          plan: 'free',
          isPro: false,
          source: 'none',
          machineId: 'a3f98c1290b1e4d2',
          machineCode: 'MID-A3F9-8C12-90B1-E4D2',
          maxDevices: 6,
          serverUrl: 'https://auth.192815.xyz',
        },
        loaded: true,
        busy: false,
        modalOpen: false,
        pendingFeature: null,
      });
    });

    vi.stubGlobal('electronAPI', {
      activateLicenseOffline,
      deactivateLicense,
    });
  });

  it('renders LicenseSection in free state and opens modal on click', () => {
    render(<LicenseSection />);
    expect(screen.getByText('免费基础版')).toBeTruthy();
    expect(screen.getByText(/最多 6 台设备/)).toBeTruthy();
    expect(screen.getByText(/MID-A3F9-8C12-90B1-E4D2/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '激活 Pro' }));
    expect(useLicenseStore.getState().modalOpen).toBe(true);
  });

  it('switches to offline tab in LicenseModal and activates Pro', async () => {
    activateLicenseOffline.mockResolvedValue({
      ok: true,
      data: {
        plan: 'pro',
        isPro: true,
        source: 'offline',
        machineId: 'a3f98c1290b1e4d2',
        machineCode: 'MID-A3F9-8C12-90B1-E4D2',
        maxDevices: 6,
        keyHint: 'OFFLINE-PRO',
        expiresAt: null,
        serverUrl: 'https://auth.192815.xyz',
      },
    });

    act(() => {
      useLicenseStore.getState().openModal('desk-lyrics');
    });

    render(<LicenseModal />);
    expect(screen.getByText(/桌面悬浮歌词/)).toBeTruthy();
    expect(screen.queryByLabelText('激活服务器地址')).toBeNull();
    expect(screen.getByRole('dialog').querySelectorAll('img').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole('tab', { name: '离线激活' }));
    const input = screen.getByPlaceholderText('lic1.eyJ2IjoxLC...');
    fireEvent.change(input, { target: { value: 'lic1.abc.def' } });
    fireEvent.click(screen.getByRole('button', { name: '验证并离线激活' }));

    await waitFor(() => {
      expect(activateLicenseOffline).toHaveBeenCalledWith('lic1.abc.def');
      expect(screen.getByText('Pro 全功能已解锁')).toBeTruthy();
      expect(screen.getByText('最多 6 台设备')).toBeTruthy();
    });
  });

  it('supports deactivating Pro license from modal', async () => {
    deactivateLicense.mockResolvedValue({
      ok: true,
      data: {
        plan: 'free',
        isPro: false,
        source: 'none',
        machineId: 'a3f98c1290b1e4d2',
        machineCode: 'MID-A3F9-8C12-90B1-E4D2',
        maxDevices: 6,
        serverUrl: 'https://auth.192815.xyz',
      },
    });

    act(() => {
      useLicenseStore.setState({
        status: {
          plan: 'pro',
          isPro: true,
          source: 'online',
          machineId: 'a3f98c1290b1e4d2',
          machineCode: 'MID-A3F9-8C12-90B1-E4D2',
          maxDevices: 6,
          keyHint: 'QYP-****-1234',
          expiresAt: null,
          serverUrl: 'https://auth.192815.xyz',
        },
        modalOpen: true,
      });
    });

    render(<LicenseModal />);
    fireEvent.click(screen.getByRole('button', { name: '在本机解绑' }));

    await waitFor(() => {
      expect(deactivateLicense).toHaveBeenCalled();
      expect(useLicenseStore.getState().status.isPro).toBe(false);
    });
  });
});
