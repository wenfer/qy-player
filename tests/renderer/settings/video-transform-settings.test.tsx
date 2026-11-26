// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VideoTuningSettings from '../../../src/renderer/pages/Settings/VideoTuningSettings';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-015: color filter, rotate, hflip, panscan & speed memory settings', () => {
  const getSettings = vi.fn();
  const setSettings = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getSettings.mockResolvedValue(null);
    setSettings.mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      getSettings,
      setSettings,
      getSystemMemoryBytes: vi.fn().mockResolvedValue({ ok: true, data: 8 * 1024 * 1024 * 1024 }),
    });
  });

  it('persists color filter, rotation, horizontal flip, panscan, and speed memory', async () => {
    render(<VideoTuningSettings />);
    fireEvent.click(await screen.findByRole('radio', { name: '经典黑白' }));
    fireEvent.click(screen.getByRole('radio', { name: '90°' }));
    fireEvent.click(screen.getByLabelText(/水平镜像翻转/));
    fireEvent.click(screen.getByLabelText(/超宽屏裁切去黑边/));
    fireEvent.click(screen.getByLabelText(/记住上次播放倍速/));

    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.colorPreset', 'bw');
      expect(setSettings).toHaveBeenCalledWith('playback.videoRotate', 90);
      expect(setSettings).toHaveBeenCalledWith('playback.videoHflip', true);
      expect(setSettings).toHaveBeenCalledWith('playback.videoPanscan', true);
      expect(setSettings).toHaveBeenCalledWith('playback.rememberSpeed', true);
    });
  });
});
