// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DoubanExperimentalCard from '../../../src/renderer/pages/Settings/DoubanExperimentalCard';

const getDoubanStatus = vi.fn();
const setDoubanEnabled = vi.fn();
const resetDoubanBreaker = vi.fn();
const clearDoubanCache = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  getDoubanStatus.mockResolvedValue({
    ok: true,
    data: { enabled: false, experimental: true, trippedReason: '结构变化', cacheEntries: 2 },
  });
  setDoubanEnabled.mockResolvedValue({
    ok: true,
    data: { enabled: true, experimental: true, trippedReason: null, cacheEntries: 2 },
  });
  resetDoubanBreaker.mockResolvedValue({
    ok: true,
    data: { enabled: false, experimental: true, trippedReason: null, cacheEntries: 2 },
  });
  clearDoubanCache.mockResolvedValue({
    ok: true,
    data: { enabled: false, experimental: true, trippedReason: null, cacheEntries: 0 },
  });

  vi.stubGlobal('electronAPI', {
    getDoubanStatus,
    setDoubanEnabled,
    resetDoubanBreaker,
    clearDoubanCache,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-025 DoubanExperimentalCard', () => {
  it('displays Douban experimental badge, default OFF state, and UPSTREAM_CHANGED fuse reset', async () => {
    render(<DoubanExperimentalCard />);

    expect(screen.getByText('实验性 · 默认关闭')).toBeTruthy();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('已暂停读取');

    fireEvent.click(screen.getByRole('button', { name: '重置熔断' }));
    expect(resetDoubanBreaker).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('switch', { name: '启用豆瓣实验性插件' }));
    await waitFor(() => expect(setDoubanEnabled).toHaveBeenCalledWith(true));
  });
});
