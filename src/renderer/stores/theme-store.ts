import { create } from 'zustand';
import { readSetting } from '../utils/read-setting';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_MODE_KEY = 'qy-theme-mode';
const STORAGE_DARK_KEY = 'qy-theme-dark';

export function normalizeThemeMode(raw: unknown): ThemeMode {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'system';
}

function isDeskLyricsRoute(): boolean {
  try {
    return typeof window !== 'undefined' && window.location.hash.includes('/desk-lyrics');
  } catch {
    return false;
  }
}

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

export function applyThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  if (isDeskLyricsRoute()) {
    document.documentElement.classList.remove('dark');
    return;
  }
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  try {
    localStorage.setItem(STORAGE_DARK_KEY, resolved === 'dark' ? '1' : '0');
  } catch {
    // 忽略沙箱存储异常
  }
}

/**
 * 在 React 挂载前同步挂上 .dark 类，消除冷启动白屏闪烁（QYP4-001b）。
 */
export function applyInitialThemeSync(): void {
  if (typeof document === 'undefined' || isDeskLyricsRoute()) return;
  try {
    const cachedMode = normalizeThemeMode(localStorage.getItem(STORAGE_MODE_KEY));
    const cachedDark = localStorage.getItem(STORAGE_DARK_KEY);
    const mediaDark =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
    const isDark =
      cachedMode === 'dark'
        ? true
        : cachedMode === 'light'
          ? false
          : cachedDark === '1'
            ? true
            : cachedDark === '0'
              ? false
              : mediaDark;
    document.documentElement.classList.toggle('dark', isDark);
  } catch {
    // 忽略沙箱存储异常
  }
}

interface ThemeStoreState {
  theme: ThemeMode;
  systemDark: boolean;
  resolved: ResolvedTheme;
  initialized: boolean;
  init: () => Promise<() => void>;
  setTheme: (next: ThemeMode) => Promise<void>;
  setSystemDark: (systemDark: boolean) => void;
}

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  theme: 'system',
  systemDark: false,
  resolved: 'light',
  initialized: false,

  init: async () => {
    let mode: ThemeMode = 'system';
    let sysDark =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;

    try {
      if (typeof window.electronAPI?.getSettings === 'function') {
        const saved = await readSetting<unknown>('ui.theme');
        mode = normalizeThemeMode(saved);
      }
    } catch {
      // 保留默认 system
    }

    try {
      if (typeof window.electronAPI?.getSystemTheme === 'function') {
        const res = await window.electronAPI.getSystemTheme();
        if (res?.ok && typeof res.data?.shouldUseDarkColors === 'boolean') {
          sysDark = res.data.shouldUseDarkColors;
        }
      }
    } catch {
      // 回落到 matchMedia 结果
    }

    const resolved = resolveTheme(mode, sysDark);
    try {
      localStorage.setItem(STORAGE_MODE_KEY, mode);
    } catch {
      // ignore
    }
    applyThemeToDom(resolved);
    set({ theme: mode, systemDark: sysDark, resolved, initialized: true });

    const cleanups: Array<() => void> = [];
    if (typeof window.electronAPI?.onSystemThemeChange === 'function') {
      const off = window.electronAPI.onSystemThemeChange((payload) => {
        if (typeof payload?.shouldUseDarkColors === 'boolean') {
          get().setSystemDark(payload.shouldUseDarkColors);
        }
      });
      if (typeof off === 'function') cleanups.push(off);
    }

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onMediaChange = (e: MediaQueryListEvent): void => {
        get().setSystemDark(e.matches);
      };
      mq.addEventListener?.('change', onMediaChange);
      cleanups.push(() => mq.removeEventListener?.('change', onMediaChange));
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  },

  setTheme: async (next: ThemeMode) => {
    const mode = normalizeThemeMode(next);
    const resolved = resolveTheme(mode, get().systemDark);
    try {
      localStorage.setItem(STORAGE_MODE_KEY, mode);
    } catch {
      // ignore
    }
    applyThemeToDom(resolved);
    set({ theme: mode, resolved });
    try {
      if (typeof window.electronAPI?.setSettings === 'function') {
        await window.electronAPI.setSettings('ui.theme', mode);
      }
    } catch {
      // 持久化失败不影响即时视图切换，调用方按需处理
    }
  },

  setSystemDark: (systemDark: boolean) => {
    const resolved = resolveTheme(get().theme, systemDark);
    applyThemeToDom(resolved);
    set({ systemDark, resolved });
  },
}));
