// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PlaybackSettings from '../../../src/renderer/pages/Settings/PlaybackSettings';
import { unifiedToMediaItem } from '../../../src/renderer/utils/media-card';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

const getSettings = vi.fn();
const setSettings = vi.fn();

describe('QYP4-005: scraper NFO settings & catalog poster card mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSettings.mockImplementation((key: string) => {
      if (key === 'scraper.enableNfo') return Promise.resolve(true);
      if (key === 'scraper.preferNfoPoster') return Promise.resolve(true);
      if (key === 'playback.hwdec') return Promise.resolve('no');
      if (key === 'playback.versionPreference') return Promise.resolve('auto');
      if (key === 'ui.theme') return Promise.resolve('system');
      return Promise.resolve(null);
    });
    setSettings.mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', {
      getAutoNextEnabled: vi.fn().mockResolvedValue({ ok: true, data: { enabled: true } }),
      getSkipSettings: vi.fn().mockResolvedValue({ ok: true, data: { skipIntro: true, skipOutro: false } }),
      getSettings,
      setSettings,
    });
  });

  it('persists scraper.enableNfo and scraper.preferNfoPoster toggles', async () => {
    render(<PlaybackSettings />);
    const enableBox = (await screen.findByLabelText(/启用 NFO 元数据解析/)) as HTMLInputElement;
    const preferBox = (await screen.findByLabelText(/优先使用 NFO 指定的海报封面/)) as HTMLInputElement;
    expect(enableBox.checked).toBe(true);
    expect(preferBox.checked).toBe(true);

    fireEvent.click(preferBox);
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('scraper.preferNfoPoster', false);
    });

    fireEvent.click(enableBox);
    await waitFor(() => {
      expect(setSettings).toHaveBeenCalledWith('scraper.enableNfo', false);
    });
  });

  it('preserves qy-file:// poster url when converting catalog UnifiedCard to MediaItem', () => {
    const item = unifiedToMediaItem(
      {
        ref: { provider: 'catalog', sourceId: 1, itemId: '42' },
        title: '沙丘',
        kind: 'movie',
        poster: { url: 'qy-file://covers/video-42.jpg' },
      },
      new Map()
    );
    expect(item.imageUrl).toBe('qy-file://covers/video-42.jpg');
  });
});
