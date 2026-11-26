// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PlaybackSettings from '../../../src/renderer/pages/Settings/PlaybackSettings';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const setSettings = vi.fn();

describe('QYP4-008: preferred audio & subtitle language settings UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSettings.mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      getAutoNextEnabled: vi.fn().mockResolvedValue({ ok: true, data: { enabled: true } }),
      getSkipSettings: vi.fn().mockResolvedValue({ ok: true, data: { skipIntro: true, skipOutro: false } }),
      getSettings: vi.fn(async () => ''),
      setSettings,
    });
  });

  it('saves playback.preferredAudioLang and playback.preferredSubLang selections', async () => {
    render(<PlaybackSettings />);
    const audioGroup = await screen.findByRole('radiogroup', { name: '首选音轨语言' });
    const jaRadio = audioGroup.querySelector('button[role="radio"]:nth-child(4)') as HTMLButtonElement;
    fireEvent.click(jaRadio);

    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('playback.preferredAudioLang', 'jpn,ja');
    });

    const subGroup = screen.getByRole('radiogroup', { name: '首选字幕语言' });
    const zhHansRadio = subGroup.querySelector('button[role="radio"]:nth-child(2)') as HTMLButtonElement;
    fireEvent.click(zhHansRadio);

    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith(
        'playback.preferredSubLang',
        'chi,chs,zh-cn,zh-hans,zho,zh'
      );
    });
  });
});
