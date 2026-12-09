import { describe, expect, it } from 'vitest';
import {
  PROVIDER_CAPABILITIES,
  getProviderCapabilities,
  isMediaProviderKind,
  isRemoteTreeProvider,
  isServerLibraryProvider,
  listProvidersForDomain,
  providerSupports,
  resolveProviderRoute,
  type MediaProviderKind,
} from '../../src/shared/source-capabilities';

const ALL_PROVIDERS: MediaProviderKind[] = [
  'jellyfin',
  'emby',
  'subsonic',
  'local',
  'webdav',
  'openlist',
  '115',
];

describe('L1 source capability contract (ADR-0011)', () => {
  it('defines complete capability specs for all 7 media providers', () => {
    expect(Object.keys(PROVIDER_CAPABILITIES).sort()).toEqual([...ALL_PROVIDERS].sort());
    for (const kind of ALL_PROVIDERS) {
      expect(isMediaProviderKind(kind)).toBe(true);
      const cap = getProviderCapabilities(kind);
      expect(cap.kind).toBe(kind);
      expect(cap.domains.length).toBeGreaterThan(0);
    }
  });

  it('captures key provider capability distinctions accurately', () => {
    expect(providerSupports('jellyfin', 'canServerLyrics')).toBe(true);
    expect(providerSupports('subsonic', 'canServerLyrics')).toBe(true);
    expect(providerSupports('emby', 'canServerLyrics')).toBe(false);

    expect(isServerLibraryProvider('jellyfin')).toBe(true);
    expect(isServerLibraryProvider('emby')).toBe(true);
    expect(isServerLibraryProvider('local')).toBe(false);
    expect(isRemoteTreeProvider('openlist')).toBe(true);
    expect(isRemoteTreeProvider('115')).toBe(true);
    expect(isRemoteTreeProvider('webdav')).toBe(false);

    expect(providerSupports('jellyfin', 'canTranscode')).toBe(true);
    expect(providerSupports('emby', 'canSyncProgress')).toBe(true);
    expect(providerSupports('local', 'canTranscode')).toBe(false);
    expect(providerSupports('115', 'canSearch')).toBe(false);
    expect(providerSupports('openlist', 'canSidecarProbe')).toBe(true);

    expect(getProviderCapabilities('subsonic').requiresPro).toBe('subsonic');
    expect(getProviderCapabilities('jellyfin').requiresPro).toBeNull();
    expect(getProviderCapabilities('115').requiresPro).toBe('remote-mounts');
  });

  it('returns false safely for unknown or non-string provider kinds', () => {
    expect(isMediaProviderKind('unknown')).toBe(false);
    expect(isMediaProviderKind(null)).toBe(false);
    expect(providerSupports('unknown', 'canTranscode')).toBe(false);
    expect(providerSupports(undefined, 'canSyncProgress')).toBe(false);
  });

  it('resolves canonical browse routes and domain provider lists', () => {
    expect(resolveProviderRoute('jellyfin', 1)).toBe('/');
    expect(resolveProviderRoute('emby', 2)).toBe('/');
    expect(resolveProviderRoute('subsonic', 3)).toBe('/music');
    expect(resolveProviderRoute('local', 4)).toBe('/browse/4');
    expect(resolveProviderRoute('webdav', 5)).toBe('/browse/5');
    expect(resolveProviderRoute('openlist', 6)).toBe('/remote/openlist/6');
    expect(resolveProviderRoute('115', 7)).toBe('/remote/115/7');

    expect(listProvidersForDomain('video')).not.toContain('subsonic');
    expect(listProvidersForDomain('music')).toContain('subsonic');
    expect(listProvidersForDomain('music')).toContain('jellyfin');
  });
});
