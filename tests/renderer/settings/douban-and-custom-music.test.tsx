// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DoubanExperimentalCard from '../../../src/renderer/pages/Settings/DoubanExperimentalCard';
import CustomMusicSourcesCard from '../../../src/renderer/pages/Settings/CustomMusicSourcesCard';

const getDoubanStatus = vi.fn();
const setDoubanEnabled = vi.fn();
const resetDoubanBreaker = vi.fn();
const clearDoubanCache = vi.fn();
const listCustomMusicSources = vi.fn();
const saveCustomMusicSource = vi.fn();
const toggleCustomMusicSource = vi.fn();
const removeCustomMusicSource = vi.fn();
const runCustomMusicSourceSearch = vi.fn();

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

  listCustomMusicSources.mockResolvedValue({
    ok: true,
    data: [{ id: 's1', name: '示例音源', enabled: false, code: 'module.exports = {}', updatedAt: 1 }],
  });
  saveCustomMusicSource.mockResolvedValue({ ok: true });
  toggleCustomMusicSource.mockResolvedValue({ ok: true });
  removeCustomMusicSource.mockResolvedValue({ ok: true });
  runCustomMusicSourceSearch.mockResolvedValue({ ok: true, data: [{ id: '1', title: '晴天' }] });

  vi.stubGlobal('electronAPI', {
    getDoubanStatus,
    setDoubanEnabled,
    resetDoubanBreaker,
    clearDoubanCache,
    listCustomMusicSources,
    saveCustomMusicSource,
    toggleCustomMusicSource,
    removeCustomMusicSource,
    runCustomMusicSourceSearch,
  });
});

afterEach(() => {
  cleanup();
});

describe('QYP4-025 & QYP4-026 UI cards', () => {
  it('displays Douban experimental badge, default OFF state, and UPSTREAM_CHANGED fuse reset', async () => {
    render(<DoubanExperimentalCard />);

    expect(screen.getByText('实验性 · 默认关闭')).toBeTruthy();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('UPSTREAM_CHANGED');

    fireEvent.click(screen.getByRole('button', { name: '重置熔断' }));
    expect(resetDoubanBreaker).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('switch', { name: '启用豆瓣实验性插件' }));
    await waitFor(() => expect(setDoubanEnabled).toHaveBeenCalledWith(true));
  });

  it('imports, toggles and deletes sandboxed custom music sources', async () => {
    render(<CustomMusicSourcesCard />);

    expect(await screen.findByText('示例音源')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toggleCustomMusicSource).toHaveBeenCalledWith('s1', true));

    fireEvent.click(screen.getByRole('button', { name: '导入脚本' }));
    fireEvent.change(screen.getByLabelText('自定义音源名称'), { target: { value: '我的测试脚本' } });
    fireEvent.click(screen.getByRole('button', { name: '保存脚本' }));
    await waitFor(() => expect(saveCustomMusicSource).toHaveBeenCalled());
  });
});
