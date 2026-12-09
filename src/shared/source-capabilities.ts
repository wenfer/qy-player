import type { FeatureId } from './license';

export type MediaProviderKind =
  | 'jellyfin'
  | 'emby'
  | 'subsonic'
  | 'local'
  | 'webdav'
  | 'openlist'
  | '115';

export type ProviderDomain = 'video' | 'music';

export type ProviderBrowseMode =
  | 'server-library'
  | 'catalog-scan'
  | 'remote-tree'
  | 'music-server';

export type ProviderCapabilityFlag =
  | 'canSearch'
  | 'canSyncProgress'
  | 'canTranscode'
  | 'canRemoteSubtitles'
  | 'canServerLyrics'
  | 'canSidecarProbe';

export interface ProviderCapabilities {
  kind: MediaProviderKind;
  label: string;
  domains: readonly ProviderDomain[];
  browseMode: ProviderBrowseMode;
  canSearch: boolean;
  canSyncProgress: boolean;
  canTranscode: boolean;
  canRemoteSubtitles: boolean;
  canServerLyrics: boolean;
  canSidecarProbe: boolean;
  requiresPro: FeatureId | null;
}

export const PROVIDER_CAPABILITIES: Readonly<Record<MediaProviderKind, ProviderCapabilities>> = {
  jellyfin: {
    kind: 'jellyfin',
    label: 'Jellyfin',
    domains: ['video', 'music'],
    browseMode: 'server-library',
    canSearch: true,
    canSyncProgress: true,
    canTranscode: true,
    canRemoteSubtitles: true,
    canServerLyrics: true,
    canSidecarProbe: false,
    requiresPro: null,
  },
  emby: {
    kind: 'emby',
    label: 'Emby',
    domains: ['video', 'music'],
    browseMode: 'server-library',
    canSearch: true,
    canSyncProgress: true,
    canTranscode: true,
    canRemoteSubtitles: true,
    canServerLyrics: false,
    canSidecarProbe: false,
    requiresPro: null,
  },
  subsonic: {
    kind: 'subsonic',
    label: 'Subsonic / Navidrome',
    domains: ['music'],
    browseMode: 'music-server',
    canSearch: true,
    canSyncProgress: false,
    canTranscode: false,
    canRemoteSubtitles: false,
    canServerLyrics: true,
    canSidecarProbe: false,
    requiresPro: 'subsonic',
  },
  local: {
    kind: 'local',
    label: '本地目录',
    domains: ['video', 'music'],
    browseMode: 'catalog-scan',
    canSearch: true,
    canSyncProgress: false,
    canTranscode: false,
    canRemoteSubtitles: false,
    canServerLyrics: false,
    canSidecarProbe: true,
    requiresPro: null,
  },
  webdav: {
    kind: 'webdav',
    label: 'WebDAV',
    domains: ['video', 'music'],
    browseMode: 'catalog-scan',
    canSearch: true,
    canSyncProgress: false,
    canTranscode: false,
    canRemoteSubtitles: false,
    canServerLyrics: false,
    canSidecarProbe: true,
    requiresPro: 'remote-mounts',
  },
  openlist: {
    kind: 'openlist',
    label: 'OpenList',
    domains: ['video', 'music'],
    browseMode: 'remote-tree',
    canSearch: true,
    canSyncProgress: false,
    canTranscode: false,
    canRemoteSubtitles: false,
    canServerLyrics: false,
    canSidecarProbe: true,
    requiresPro: 'remote-mounts',
  },
  '115': {
    kind: '115',
    label: '115 云盘',
    domains: ['video', 'music'],
    browseMode: 'remote-tree',
    canSearch: false,
    canSyncProgress: false,
    canTranscode: false,
    canRemoteSubtitles: false,
    canServerLyrics: false,
    canSidecarProbe: true,
    requiresPro: 'remote-mounts',
  },
};

export function isMediaProviderKind(value: unknown): value is MediaProviderKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(PROVIDER_CAPABILITIES, value)
  );
}

export function getProviderCapabilities(kind: MediaProviderKind): ProviderCapabilities {
  return PROVIDER_CAPABILITIES[kind];
}

export function providerSupports(kind: unknown, flag: ProviderCapabilityFlag): boolean {
  if (!isMediaProviderKind(kind)) return false;
  return PROVIDER_CAPABILITIES[kind][flag];
}

export function resolveProviderRoute(kind: MediaProviderKind, id: number): string {
  switch (kind) {
    case 'jellyfin':
    case 'emby':
      return '/';
    case 'subsonic':
      return '/music';
    case 'local':
    case 'webdav':
      return `/browse/${id}`;
    case 'openlist':
    case '115':
      return `/remote/${kind}/${id}`;
  }
}

export function listProvidersForDomain(domain: ProviderDomain): MediaProviderKind[] {
  return (Object.keys(PROVIDER_CAPABILITIES) as MediaProviderKind[]).filter((kind) =>
    PROVIDER_CAPABILITIES[kind].domains.includes(domain)
  );
}

export function isServerLibraryProvider(kind: unknown): kind is 'jellyfin' | 'emby' {
  return isMediaProviderKind(kind) && PROVIDER_CAPABILITIES[kind].browseMode === 'server-library';
}

export function isRemoteTreeProvider(kind: unknown): kind is 'openlist' | '115' {
  return isMediaProviderKind(kind) && PROVIDER_CAPABILITIES[kind].browseMode === 'remote-tree';
}
