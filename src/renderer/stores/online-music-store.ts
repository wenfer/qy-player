import { create } from 'zustand';
import type {
  DownloadTask,
  LXMusicSourceType,
  LXQuality,
  LXSourceStatus,
  OnlineMusicItem,
} from '../../shared/types/lx-music';

export interface OnlineMusicState {
  searchKeyword: string;
  platform: LXMusicSourceType | 'all';
  isSearching: boolean;
  searchError: string | null;
  searchResults: OnlineMusicItem[];
  sourceStatus: LXSourceStatus | null;
  downloadTasks: DownloadTask[];
  downloadDir: string;
  inited: boolean;

  init: () => Promise<void>;
  setSearchKeyword: (keyword: string) => void;
  setPlatform: (platform: LXMusicSourceType | 'all') => void;
  search: (keyword?: string, platform?: LXMusicSourceType | 'all') => Promise<void>;
  refreshSourceStatus: () => Promise<void>;
  loadSource: (urlOrScript: string, isUrl: boolean) => Promise<{ ok: boolean; message?: string }>;
  setSourceEnabled: (enabled: boolean) => Promise<void>;
  pickLocalSource: () => Promise<{ ok: boolean; message?: string }>;
  refreshDownloads: () => Promise<void>;
  startDownload: (track: OnlineMusicItem, quality?: LXQuality) => Promise<{ ok: boolean; message?: string }>;
  cancelDownload: (taskId: string) => Promise<void>;
  removeDownload: (taskId: string) => Promise<void>;
  clearFinishedDownloads: () => Promise<void>;
  showDownloadInFolder: (filePath: string) => Promise<void>;
  refreshDownloadDir: () => Promise<void>;
  pickDownloadDir: () => Promise<void>;
  openDownloadDir: () => Promise<void>;
}

export const useOnlineMusicStore = create<OnlineMusicState>((set, get) => {
  let downloadsWired = false;
  const wireDownloadProgress = (): void => {
    if (downloadsWired) return;
    downloadsWired = true;
    window.electronAPI.onMusicDownloadProgress?.((taskUnknown) => {
      const task = taskUnknown as DownloadTask;
      set((state) => {
        const idx = state.downloadTasks.findIndex((t) => t.id === task.id);
        if (idx !== -1) {
          const updated = [...state.downloadTasks];
          updated[idx] = task;
          return { downloadTasks: updated };
        }
        return { downloadTasks: [task, ...state.downloadTasks] };
      });
    });
  };

  return {
  searchKeyword: '',
  platform: 'all',
  isSearching: false,
  searchError: null,
  searchResults: [],
  sourceStatus: null,
  downloadTasks: [],
  downloadDir: '',
  inited: false,

  init: async () => {
    if (get().inited) return;
    set({ inited: true });

    await get().refreshSourceStatus();
    if (get().sourceStatus?.enabled === true) {
      wireDownloadProgress();
      await Promise.allSettled([
        get().refreshDownloads(),
        get().refreshDownloadDir(),
      ]);
    }
  },

  setSearchKeyword: (keyword) => set({ searchKeyword: keyword }),
  setPlatform: (platform) => {
    set({ platform });
    if (get().searchKeyword.trim()) {
      void get().search(get().searchKeyword, platform);
    }
  },

  search: async (keyword, platform) => {
    const kw = keyword !== undefined ? keyword : get().searchKeyword;
    const pf = platform !== undefined ? platform : get().platform;
    if (!kw.trim()) {
      set({ searchResults: [], searchError: null });
      return;
    }

    set({ isSearching: true, searchError: null });
    try {
      const res = (await window.electronAPI.searchOnlineMusic(kw.trim(), pf, 30, 1)) as {
        ok: boolean;
        data?: OnlineMusicItem[];
        error?: { message: string };
      };
      if (res.ok && res.data) {
        set({ searchResults: res.data, isSearching: false });
      } else {
        set({
          searchResults: [],
          isSearching: false,
          searchError: res.error?.message ?? '搜索失败',
        });
      }
    } catch (e) {
      set({
        searchResults: [],
        isSearching: false,
        searchError: e instanceof Error ? e.message : '搜索失败',
      });
    }
  },

  refreshSourceStatus: async () => {
    try {
      const res = (await window.electronAPI.getLxSourceStatus()) as {
        ok: boolean;
        data?: LXSourceStatus;
      };
      if (res.ok && res.data) {
        set({ sourceStatus: res.data });
      }
    } catch (_) { /* ignore */ }
  },

  loadSource: async (urlOrScript, isUrl) => {
    try {
      const res = (await window.electronAPI.loadLxSource(urlOrScript, isUrl)) as {
        ok: boolean;
        data?: LXSourceStatus;
        error?: { message: string };
      };
      if (res.ok && res.data) {
        set({ sourceStatus: res.data });
        return { ok: true };
      }
      return { ok: false, message: res.error?.message ?? '导入音源失败' };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '导入音源失败' };
    }
  },

  setSourceEnabled: async (enabled) => {
    try {
      const res = (await window.electronAPI.setLxSourceEnabled(enabled)) as {
        ok: boolean;
        data?: LXSourceStatus;
      };
      if (res.ok && res.data) {
        set({ sourceStatus: res.data });
        if (res.data.enabled) {
          wireDownloadProgress();
          await Promise.allSettled([
            get().refreshDownloads(),
            get().refreshDownloadDir(),
          ]);
        } else {
          set({ searchResults: [], searchError: null, downloadTasks: [] });
        }
      }
    } catch (_) { /* ignore */ }
  },

  pickLocalSource: async () => {
    try {
      const res = (await window.electronAPI.pickLocalLxSource()) as {
        ok: boolean;
        data?: { canceled: boolean; status?: LXSourceStatus };
        error?: { message: string };
      };
      if (res.ok && res.data && !res.data.canceled && res.data.status) {
        set({ sourceStatus: res.data.status });
        return { ok: true };
      }
      if (res.error?.message) {
        return { ok: false, message: res.error.message };
      }
      return { ok: false };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '导入失败' };
    }
  },

  refreshDownloads: async () => {
    try {
      const res = (await window.electronAPI.getMusicDownloads()) as {
        ok: boolean;
        data?: DownloadTask[];
      };
      if (res.ok && res.data) {
        set({ downloadTasks: res.data });
      }
    } catch (_) { /* ignore */ }
  },

  startDownload: async (track, quality = '320k') => {
    try {
      const res = (await window.electronAPI.startMusicDownload(track, quality)) as {
        ok: boolean;
        data?: DownloadTask;
        error?: { message: string };
      };
      if (res.ok && res.data) {
        const task = res.data;
        set((state) => ({
          downloadTasks: [task, ...state.downloadTasks.filter((t) => t.id !== task.id)],
        }));
        return { ok: true };
      }
      return { ok: false, message: res.error?.message ?? '启动下载失败' };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : '启动下载失败' };
    }
  },

  cancelDownload: async (taskId) => {
    try {
      await window.electronAPI.cancelMusicDownload(taskId);
      set((state) => ({
        downloadTasks: state.downloadTasks.map((t) =>
          t.id === taskId ? { ...t, status: 'cancelled', speed: '0 KB/s' } : t
        ),
      }));
    } catch (_) { /* ignore */ }
  },

  removeDownload: async (taskId) => {
    try {
      await window.electronAPI.removeMusicDownload(taskId);
      set((state) => ({
        downloadTasks: state.downloadTasks.filter((t) => t.id !== taskId),
      }));
    } catch (_) { /* ignore */ }
  },

  clearFinishedDownloads: async () => {
    try {
      await window.electronAPI.clearFinishedMusicDownloads();
      set((state) => ({
        downloadTasks: state.downloadTasks.filter(
          (t) => t.status === 'pending' || t.status === 'downloading'
        ),
      }));
    } catch (_) { /* ignore */ }
  },

  showDownloadInFolder: async (filePath) => {
    try {
      await window.electronAPI.showMusicDownloadInFolder(filePath);
    } catch (_) { /* ignore */ }
  },

  refreshDownloadDir: async () => {
    try {
      const res = (await window.electronAPI.getMusicDownloadDir()) as {
        ok: boolean;
        data?: string;
      };
      if (res.ok && res.data) {
        set({ downloadDir: res.data });
      }
    } catch (_) { /* ignore */ }
  },

  pickDownloadDir: async () => {
    try {
      const res = (await window.electronAPI.pickMusicDownloadDir()) as {
        ok: boolean;
        data?: { canceled: boolean; dir?: string };
      };
      if (res.ok && res.data && !res.data.canceled && res.data.dir) {
        set({ downloadDir: res.data.dir });
      }
    } catch (_) { /* ignore */ }
  },

  openDownloadDir: async () => {
    try {
      await window.electronAPI.openMusicDownloadDir();
    } catch (_) { /* ignore */ }
  },
  };
});
