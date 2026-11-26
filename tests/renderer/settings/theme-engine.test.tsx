// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyInitialThemeSync,
  normalizeThemeMode,
  resolveTheme,
  useThemeStore,
} from '../../../src/renderer/stores/theme-store';
import ThemeSettings from '../../../src/renderer/pages/Settings/ThemeSettings';
import DeskLyrics from '../../../src/renderer/pages/DeskLyrics';

const { getSettings, setSettings, getSystemTheme, onSystemThemeChange, addToast } = vi.hoisted(() => ({
  getSettings: vi.fn(),
  setSettings: vi.fn(),
  getSystemTheme: vi.fn(),
  onSystemThemeChange: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/toast-store', () => ({
  useToastStore: (selector: (s: { addToast: unknown }) => unknown) => selector({ addToast }),
}));

vi.stubGlobal('electronAPI', {
  getSettings,
  setSettings,
  getSystemTheme,
  onSystemThemeChange,
  onDeskLyricsEvent: vi.fn().mockReturnValue(() => undefined),
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.location.hash = '#/';
  document.documentElement.classList.remove('dark');
  useThemeStore.setState({ theme: 'system', systemDark: false, resolved: 'light', initialized: false });
  getSettings.mockResolvedValue('system');
  setSettings.mockResolvedValue(undefined);
  getSystemTheme.mockResolvedValue({ ok: true, data: { shouldUseDarkColors: false } });
  onSystemThemeChange.mockReturnValue(() => undefined);
});

describe('QYP4-001b theme engine', () => {
  it('normalizes and resolves theme modes correctly', () => {
    expect(normalizeThemeMode('dark')).toBe('dark');
    expect(normalizeThemeMode('light')).toBe('light');
    expect(normalizeThemeMode('invalid')).toBe('system');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('applies dark class synchronously before mount from localStorage cache', () => {
    localStorage.setItem('qy-theme-mode', 'dark');
    localStorage.setItem('qy-theme-dark', '1');
    applyInitialThemeSync();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('initializes from settings + system theme and reacts to system updates', async () => {
    let sysListener: ((p: { shouldUseDarkColors: boolean }) => void) | null = null;
    onSystemThemeChange.mockImplementation((cb: (p: { shouldUseDarkColors: boolean }) => void) => {
      sysListener = cb;
      return () => undefined;
    });
    getSettings.mockResolvedValue('system');
    getSystemTheme.mockResolvedValue({ ok: true, data: { shouldUseDarkColors: true } });

    await act(async () => {
      await useThemeStore.getState().init();
    });

    expect(useThemeStore.getState().resolved).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    act(() => {
      sysListener?.({ shouldUseDarkColors: false });
    });
    expect(useThemeStore.getState().resolved).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('ThemeSettings switches between light, dark, and system and persists ui.theme', async () => {
    render(<ThemeSettings />);
    fireEvent.click(screen.getByRole('radio', { name: '深色' }));
    await waitFor(() => expect(setSettings).toHaveBeenCalledWith('ui.theme', 'dark'));
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: '浅色' }));
    await waitFor(() => expect(setSettings).toHaveBeenCalledWith('ui.theme', 'light'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: '跟随系统' }));
    await waitFor(() => expect(setSettings).toHaveBeenCalledWith('ui.theme', 'system'));
  });

  it('DeskLyrics strips dark class and keeps transparent background', () => {
    document.documentElement.classList.add('dark');
    window.location.hash = '#/desk-lyrics';
    render(<DeskLyrics />);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.background).toBe('transparent');
  });
});
