// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VideoTuningSettings from '../../../src/renderer/pages/Settings/VideoTuningSettings';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-014: VideoTuningSettings UI', () => {
  const getSettings = vi.fn();
  const setSettings = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getSettings.mockResolvedValue(null);
    setSettings.mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      getSettings,
      setSettings,
      getSystemMemoryBytes: vi.fn().mockResolvedValue({ ok: true, data: 4 * 1024 * 1024 * 1024 }),
    });
  });

  it('renders 4 buffer presets, warns on low RAM for 1024M preset, and persists HDR/audio settings', async () => {
    render(<VideoTuningSettings />);
    const hugeBtn = await screen.findByRole('radio', { name: '极客大容量 (300s / 1024M)' });
    fireEvent.click(hugeBtn);

    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.bufferPreset', 'huge');
    });
    expect(await screen.findByText(/检测到当前设备总内存 ≤4GB/)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Hable' }));
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.toneMapping', 'hable');
    });

    fireEvent.click(screen.getByRole('radio', { name: '立体声下混' }));
    fireEvent.click(screen.getByRole('radio', { name: '夜间对白增强' }));
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.videoAudioChannels', 'stereo');
      expect(setSettings).toHaveBeenCalledWith('playback.videoAudioFx', 'night');
    });
  });
});
