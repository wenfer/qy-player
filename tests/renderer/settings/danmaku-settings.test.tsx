// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DanmakuSettingsCard from '../../../src/renderer/pages/Settings/DanmakuSettingsCard';

const { addToast } = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

describe('QYP4-017: DanmakuSettingsCard UI', () => {
  const getDanmakuSettings = vi.fn();
  const setDanmakuSettings = vi.fn();
  const importDanmakuFile = vi.fn();
  const matchCurrentDanmaku = vi.fn();
  const getDanmakuStatus = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getDanmakuSettings.mockResolvedValue({
      ok: true,
      data: {
        enabled: true,
        autoMatch: true,
        opacity: 0.85,
        fontSize: 34,
        speed: 8,
        displayArea: '1/2',
        blockTopBottom: false,
        timeOffset: 0,
        apiBaseUrl: 'https://dm.wodenas.xin/xiatianembydmwc',
      },
    });
    setDanmakuSettings.mockResolvedValue({ ok: true });
    getDanmakuStatus.mockResolvedValue({ ok: true, data: { count: 0, label: null } });
    importDanmakuFile.mockResolvedValue({ ok: true, data: { count: 320, label: 'ep1.xml' } });
    matchCurrentDanmaku.mockResolvedValue({ ok: true, data: { count: 150, label: '自动匹配' } });

    vi.stubGlobal('electronAPI', {
      getDanmakuSettings,
      setDanmakuSettings,
      importDanmakuFile,
      matchCurrentDanmaku,
      getDanmakuStatus,
    });
  });

  it('persists display area, top/bottom filter & imports local XML/JSON danmaku', async () => {
    render(<DanmakuSettingsCard />);
    fireEvent.click(await screen.findByRole('radio', { name: '1/4 屏' }));
    fireEvent.click(screen.getByLabelText(/屏蔽顶部\/底部固定弹幕/));
    await waitFor(() => {
      expect(setDanmakuSettings).toHaveBeenCalledWith({ displayArea: '1/4' });
      expect(setDanmakuSettings).toHaveBeenCalledWith({ blockTopBottom: true });
    });

    fireEvent.click(screen.getByRole('button', { name: '导入 XML/JSON 弹幕' }));
    expect(await screen.findByText(/当前已加载 320 条弹幕/)).toBeTruthy();
  });
});
