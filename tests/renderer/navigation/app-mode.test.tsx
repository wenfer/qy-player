// @vitest-environment jsdom
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import Navigation from '../../../src/renderer/components/Navigation';
import MusicToolbar from '../../../src/renderer/components/MusicToolbar';
import { useAppModeStore } from '../../../src/renderer/stores/app-mode-store';

/**
 * 顶层双模式切换（QYP3-040/041/068i）：默认视频模式（侧栏 Navigation）；
 * 切入音乐模式后，主窗口改用顶部工具条 MusicToolbar（无侧栏），切回影视再切回 Navigation。
 */

const setMusicMode = vi.fn(async () => ({ ok: true, data: { music: true } }));

vi.stubGlobal('electronAPI', {
  getAppVersion: vi.fn(async () => ({ ok: true, data: { version: '0.0.0-test' } })),
  setMusicMode,
});

function LocationProbe(): JSX.Element {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function DualModeNavShell(): JSX.Element {
  const mode = useAppModeStore((s) => s.mode);
  return mode === 'video' ? <Navigation /> : <MusicToolbar />;
}

function renderShell(): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <DualModeNavShell />
      <LocationProbe />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppModeStore.setState({ mode: 'video' });
});

describe('app mode navigation (QYP3-040 / QYP3-068i)', () => {
  it('defaults to video mode with video-only nav items', () => {
    renderShell();
    expect(screen.getByRole('button', { name: '音乐模式' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '首页' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '本地' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '历史' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '歌单' })).toBeNull();
    expect(screen.queryByRole('button', { name: '返回首页' })).toBeNull();
    expect(screen.queryByText('QY Player')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: '模式切换' })).toBeNull();
  });

  it('switching to music mode mounts MusicToolbar, navigates to /music and asks for portrait window', () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: '音乐模式' }));
    expect(setMusicMode).toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: '歌单' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '音乐媒体库' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '首页' })).toBeNull();
    expect(screen.queryByRole('button', { name: '本地' })).toBeNull();
    expect(screen.getByTestId('location').textContent).toBe('/music');
    expect(screen.getByRole('button', { name: '返回影视' })).toBeTruthy();
  });

  it('switching back to video navigates to the video home', () => {
    useAppModeStore.setState({ mode: 'music' });
    renderShell();
    expect(screen.getByRole('button', { name: '歌单' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回影视' }));
    expect(setMusicMode).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('location').textContent).toBe('/');
    expect(screen.getByRole('button', { name: '首页' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '歌单' })).toBeNull();
  });

  it('music mode hides the sidebar and routes library button to /music-sources with matching title', () => {
    useAppModeStore.setState({ mode: 'music' });
    renderShell();
    expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '音乐媒体库' }));
    expect(screen.getByTestId('location').textContent).toBe('/music-sources');
    expect(document.title).toBe('媒体源 · QY Player');
  });
});
