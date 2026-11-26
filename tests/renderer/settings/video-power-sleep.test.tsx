// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VideoPowerSleepSettings from '../../../src/renderer/pages/Settings/VideoPowerSleepSettings';
import AudioOnlyBanner from '../../../src/renderer/components/AudioOnlyBanner';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-016: VideoPowerSleepSettings & AudioOnlyBanner', () => {
  const getSettings = vi.fn();
  const setSettings = vi.fn();
  const setSleepTimer = vi.fn();
  const getAudioOnlyMode = vi.fn();
  const setAudioOnlyMode = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getSettings.mockResolvedValue(null);
    setSettings.mockResolvedValue(undefined);
    setSleepTimer.mockResolvedValue({
      ok: true,
      data: { active: true, mode: 'end-of-item', minutes: null, expiresAt: null, remainingMs: null },
    });
    getAudioOnlyMode.mockResolvedValue({
      ok: true,
      data: { active: false, hasActiveVideo: true, title: 'Episode 1' },
    });
    setAudioOnlyMode.mockResolvedValue({ ok: true, data: { active: true } });

    vi.stubGlobal('electronAPI', {
      getSettings,
      setSettings,
      getSleepTimer: vi.fn().mockResolvedValue({ ok: true, data: { active: false, mode: null } }),
      setSleepTimer,
      onSleepTimerExpired: vi.fn().mockReturnValue(() => {}),
      getAudioOnlyMode,
      setAudioOnlyMode,
      onAudioOnlyChange: vi.fn().mockReturnValue(() => {}),
    });
  });

  it('persists 3~15s countdown, default intro/outro seconds, end-of-item sleep & audio-only toggle', async () => {
    render(<VideoPowerSleepSettings />);

    const cdInput = await screen.findByLabelText('连播倒计时秒数');
    fireEvent.change(cdInput, { target: { value: '10' } });
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.autoNextCountdownSec', 10);
    });

    fireEvent.change(screen.getByLabelText('全局默认片头时长'), { target: { value: '85' } });
    fireEvent.change(screen.getByLabelText('全局默认片尾时长'), { target: { value: '45' } });
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.defaultIntroSec', 85);
      expect(setSettings).toHaveBeenCalledWith('playback.defaultOutroSec', 45);
    });

    fireEvent.click(screen.getByRole('button', { name: '播完本集' }));
    await waitFor(() => {
      expect(setSleepTimer).toHaveBeenCalledWith('end-of-item');
    });

    const audioBtn = await screen.findByRole('button', { name: '进入纯听剧模式' });
    fireEvent.click(audioBtn);
    await waitFor(() => {
      expect(setAudioOnlyMode).toHaveBeenCalledWith(true);
    });
  });

  it('renders AudioOnlyBanner and restores video playback when clicked', async () => {
    getAudioOnlyMode.mockResolvedValueOnce({
      ok: true,
      data: { active: true, title: 'Dune Part Two' },
    });
    setAudioOnlyMode.mockResolvedValueOnce({ ok: true, data: { active: false } });

    render(<AudioOnlyBanner />);
    expect(await screen.findByText(/纯听剧省电模式进行中：Dune Part Two/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '恢复视频画面' }));
    await waitFor(() => {
      expect(setAudioOnlyMode).toHaveBeenCalledWith(false);
    });
  });
});
