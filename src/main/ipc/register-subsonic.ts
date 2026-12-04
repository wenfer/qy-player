import { ipcMain } from 'electron';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok } from '../../shared/types';
import type { LicenseService } from '../modules/license';
import { createSubsonicStore, SubsonicClient } from '../modules/music-source/subsonic-client';
import { buildAssetStreamUrl } from '../modules/playback-engine/stream-protocol';
import type { SecretStore } from '../modules/security/secret-store';
import type { StreamRouteCache } from '../modules/security/stream-route-cache';

export interface RegisterSubsonicDeps {
  db: Database.Database;
  secretStore: SecretStore;
  licenseService: LicenseService;
  assetRoutes: StreamRouteCache;
}

/** 注册 Subsonic / OpenSubsonic (Navidrome) IPC 处理器。 */
export function registerSubsonicHandlers(deps: RegisterSubsonicDeps): void {
  const { db, secretStore, licenseService, assetRoutes } = deps;

  const subsonicStore = createSubsonicStore(db, secretStore);
  const subsonicCoverRouteIds = new Map<string, string>();
  const proxySubsonicCover = (serverId: number, client: SubsonicClient, coverId?: string): string | undefined => {
    const upstream = client.getCoverArtUrl(coverId, 320);
    if (!upstream) return undefined;
    const key = `${serverId}:${coverId ?? ''}`;
    let routeId = subsonicCoverRouteIds.get(key);
    if (!routeId) {
      if (subsonicCoverRouteIds.size >= 512) {
        const oldest = subsonicCoverRouteIds.keys().next().value;
        if (oldest !== undefined) subsonicCoverRouteIds.delete(oldest);
      }
      routeId = randomUUID();
      subsonicCoverRouteIds.set(key, routeId);
    }
    assetRoutes.put(routeId, { url: upstream, headers: {} });
    return buildAssetStreamUrl(routeId);
  };

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.LIST_SERVERS, () => {
    try {
      return ok(subsonicStore.list());
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '读取 Subsonic 服务器列表失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.SAVE_SERVER,
    (
      _event,
      input: {
        id?: number;
        name: string;
        baseUrl: string;
        username: string;
        password?: string;
        enabled?: boolean;
      }
    ) => {
      try {
        const gate = licenseService.requireFeature('subsonic-and-custom-music');
        if (!gate.ok) return gate;
        return ok(subsonicStore.save(input));
      } catch (e) {
        return err('VALIDATION_FAILED', e instanceof Error ? e.message : '保存 Subsonic 服务器失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.REMOVE_SERVER, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '服务器 ID 无效');
    try {
      subsonicStore.remove(id);
      return ok({ removed: true });
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '移除 Subsonic 服务器失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.TEST_CONNECTION,
    async (_event, input: { serverId?: number; baseUrl?: string; username?: string; password?: string }) => {
      try {
        let client: SubsonicClient;
        if (input?.serverId && Number.isInteger(input.serverId)) {
          client = subsonicStore.createClient(input.serverId);
        } else {
          if (!input?.baseUrl || !input?.username || !input?.password) {
            return err('VALIDATION_FAILED', '请填写完整的服务器地址、用户名与密码');
          }
          client = new SubsonicClient({
            baseUrl: input.baseUrl,
            username: input.username,
            password: input.password,
          });
        }
        await client.ping();
        return ok({ connected: true });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '连接 Subsonic 服务器失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ALBUMS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getAlbums();
      return ok(
        list.map((a) => ({
          ...a,
          coverUrl: proxySubsonicCover(serverId, client, a.coverArt ?? a.id),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载专辑失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ALBUM_SONGS, async (_event, serverId: number, albumId: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getAlbumSongs(albumId);
      return ok(
        list.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载专辑曲目失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ARTISTS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getArtists();
      return ok(
        list.map((ar) => ({
          ...ar,
          coverUrl: proxySubsonicCover(serverId, client, ar.coverArt ?? ar.id),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌手列表失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_ARTIST_SONGS, async (_event, serverId: number, artistId: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getArtistSongs(artistId);
      return ok(
        list.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        }))
      );
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌手曲目失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.GET_PLAYLISTS, async (_event, serverId: number) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const list = await client.getPlaylists();
      return ok(list);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌单失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.GET_PLAYLIST_SONGS,
    async (_event, serverId: number, playlistId: string) => {
      try {
        const client = subsonicStore.createClient(serverId);
        const list = await client.getPlaylistSongs(playlistId);
        return ok(
          list.map((s) => ({
            ...s,
            coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
          }))
        );
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '加载歌单曲目失败');
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.SUBSONIC.SEARCH, async (_event, serverId: number, query: string) => {
    try {
      const client = subsonicStore.createClient(serverId);
      const result = await client.search(query ?? '');
      return ok({
        songs: result.songs.map((s) => ({
          ...s,
          coverUrl: proxySubsonicCover(serverId, client, s.coverArt ?? s.albumId),
        })),
        albums: result.albums.map((a) => ({
          ...a,
          coverUrl: proxySubsonicCover(serverId, client, a.coverArt ?? a.id),
        })),
        artists: result.artists,
      });
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '搜索失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.SUBSONIC.SCROBBLE,
    async (_event, serverId: number, songId: string, submission = false) => {
      try {
        const client = subsonicStore.createClient(serverId);
        await client.scrobble(songId, Boolean(submission));
        return ok({ scrobbled: true });
      } catch {
        return ok({ scrobbled: false });
      }
    }
  );
}
