import { create } from 'zustand';
import { maskServerAddress } from '../../shared/mask-url';
import {
  getProviderCapabilities,
  isMediaProviderKind,
  resolveProviderRoute,
  type MediaProviderKind,
  type ProviderCapabilities,
} from '../../shared/source-capabilities';
import { readSetting } from '../utils/read-setting';
import type { SourceListEntry, SourcePingResult } from '../../shared/types';

export type SourceCategory = 'all' | 'server' | 'local' | 'webdav' | 'remote';
export type SourceNavigateFn = (to: string, options?: { state?: unknown }) => void;

export interface UnifiedSourceEntry {
  id: string; // 'all' | `server-${serverId}` | `source-${sourceId}` | `remote-${provider}-${sourceId}`
  type: SourceCategory;
  name: string; // 媒体源显示名称
  detail: string; // 描述，例如 "所有已连接服务器与本地目录" 或 "Jellyfin (192.168.1.100)" 或 "/data/movies"
  providerKind?: MediaProviderKind;
  capabilities?: ProviderCapabilities;
  serverId?: number;
  serverType?: string;
  sourceId?: number;
  sourceRoot?: string;
  remoteProvider?: 'openlist' | '115';
  itemCount?: number;
}

interface ServerInfo {
  id: number;
  name: string;
  type: string;
  base_url: string;
  is_active: number;
}

const STORAGE_ACTIVE_SOURCE_KEY = 'qy_active_media_source';
const HOME_SELECTED_SERVER_KEY = 'qy_home_selected_server';

interface SourceSwitcherState {
  sources: UnifiedSourceEntry[];
  activeId: string;
  loading: boolean;
  isOpen: boolean;
  pingMap: Record<string, SourcePingResult>;
  setIsOpen: (open: boolean) => void;
  loadSources: () => Promise<void>;
  pingSources: () => Promise<void>;
  selectSource: (entry: UnifiedSourceEntry, navigate?: SourceNavigateFn) => void;
  getActiveEntry: () => UnifiedSourceEntry;
}

const ALL_SOURCE_ENTRY: UnifiedSourceEntry = {
  id: 'all',
  type: 'all',
  name: '全部媒体源',
  detail: '聚合所有在线服务器与本地目录',
};

export const useSourceSwitcherStore = create<SourceSwitcherState>((set, get) => ({
  sources: [ALL_SOURCE_ENTRY],
  activeId: (() => {
    try {
      return localStorage.getItem(STORAGE_ACTIVE_SOURCE_KEY) || 'all';
    } catch {
      return 'all';
    }
  })(),
  loading: false,
  isOpen: false,
  pingMap: {},

  setIsOpen: (open: boolean) => set({ isOpen: open }),

  pingSources: async () => {
    if (typeof window.electronAPI?.pingSources !== 'function') return;
    try {
      const res = (await window.electronAPI.pingSources()) as {
        ok: boolean;
        data?: Record<string, SourcePingResult>;
      };
      if (res?.ok && res.data) {
        set({ pingMap: res.data });
      }
    } catch {
      // ignore ping failure
    }
  },

  loadSources: async () => {
    set({ loading: true });
    try {
      const items: UnifiedSourceEntry[] = [ALL_SOURCE_ENTRY];
      let maskUrl = false;
      try {
        maskUrl = (await readSetting<unknown>('security.maskServerUrl')) === true;
      } catch {
        maskUrl = false;
      }

      // 1. 获取已配置的在线媒体服务器实体
      if (window.electronAPI?.getServers) {
        try {
          const rawServers = await window.electronAPI.getServers();
          const activeServers = ((rawServers as ServerInfo[]) || []).filter((s) => s.is_active);
          for (const srv of activeServers) {
            const displayUrl = maskUrl ? maskServerAddress(srv.base_url) : srv.base_url;
            const providerKind = isMediaProviderKind(srv.type) ? srv.type : undefined;
            items.push({
              id: `server-${srv.id}`,
              type: 'server',
              name: srv.name,
              detail: `${srv.type === 'jellyfin' ? 'Jellyfin' : 'Emby'} 服务器 · ${displayUrl}`,
              ...(providerKind ? { providerKind, capabilities: getProviderCapabilities(providerKind) } : {}),
              serverId: srv.id,
              serverType: srv.type,
            });
          }
        } catch {
          // ignore server fetch error
        }
      }

      // 2. 获取本地和 WebDAV 媒体源实体
      if (window.electronAPI?.listSources) {
        try {
          const sourcesList = (await window.electronAPI.listSources()) as SourceListEntry[];
          for (const src of sourcesList || []) {
            if (src.purpose === 'music') continue;
            const isWebdav = src.kind === 'webdav';
            const providerKind: MediaProviderKind = isWebdav ? 'webdav' : 'local';
            items.push({
              id: `source-${src.id}`,
              type: isWebdav ? 'webdav' : 'local',
              name: src.name || (isWebdav ? 'WebDAV 云端' : '本地目录'),
              detail: isWebdav ? 'WebDAV 云端媒体源' : src.root || '本地存储目录',
              providerKind,
              capabilities: getProviderCapabilities(providerKind),
              sourceId: src.id,
              sourceRoot: src.root,
              itemCount: src.lastRun?.total,
            });
          }
        } catch {
          // ignore source fetch error
        }
      }

      // 3. 获取 OpenList / 115 远程网盘挂载
      if (typeof window.electronAPI?.listRemoteMounts === 'function') {
        try {
          const res = (await window.electronAPI.listRemoteMounts()) as {
            ok?: boolean;
            data?: Array<{
              id: number;
              kind: 'openlist' | '115';
              name: string;
              baseUrl: string;
              username?: string;
              purpose: 'video' | 'music';
              enabled: boolean;
            }>;
          };
          if (res?.ok && Array.isArray(res.data)) {
            for (const m of res.data) {
              if (!m.enabled || m.purpose === 'music') continue;
              const detail =
                m.kind === 'openlist'
                  ? `OpenList · ${maskUrl ? maskServerAddress(m.baseUrl) : m.baseUrl}`
                  : m.username
                    ? `115 云盘 · ${m.username}`
                    : '115 云盘';
              items.push({
                id: `remote-${m.kind}-${m.id}`,
                type: 'remote',
                name: m.name,
                detail,
                providerKind: m.kind,
                capabilities: getProviderCapabilities(m.kind),
                sourceId: m.id,
                remoteProvider: m.kind,
              });
            }
          }
        } catch {
          // ignore remote mounts fetch error
        }
      }

      set({ sources: items });
    } finally {
      set({ loading: false });
    }
  },

  selectSource: (entry: UnifiedSourceEntry, navigate?: SourceNavigateFn) => {
    set({ activeId: entry.id, isOpen: false });
    try {
      localStorage.setItem(STORAGE_ACTIVE_SOURCE_KEY, entry.id);
    } catch {
      // ignore
    }

    if (entry.type === 'all') {
      try {
        localStorage.setItem(HOME_SELECTED_SERVER_KEY, 'all');
      } catch {
        // ignore
      }
      if (navigate) navigate('/');
    } else if (entry.type === 'server' && entry.serverId != null) {
      try {
        localStorage.setItem(HOME_SELECTED_SERVER_KEY, String(entry.serverId));
      } catch {
        // ignore
      }
      if (navigate) navigate('/');
    } else if ((entry.type === 'local' || entry.type === 'webdav') && entry.sourceId != null) {
      const kind: MediaProviderKind = entry.providerKind ?? (entry.type === 'webdav' ? 'webdav' : 'local');
      if (navigate) navigate(resolveProviderRoute(kind, entry.sourceId));
    } else if (entry.type === 'remote' && entry.remoteProvider && entry.sourceId != null) {
      if (navigate) navigate(resolveProviderRoute(entry.remoteProvider, entry.sourceId));
    }
  },

  getActiveEntry: () => {
    const { sources, activeId } = get();
    return sources.find((s) => s.id === activeId) || ALL_SOURCE_ENTRY;
  },
}));
