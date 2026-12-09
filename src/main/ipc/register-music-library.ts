import { ipcMain } from 'electron';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { providerSupports } from '../../shared/source-capabilities';
import { err, ok } from '../../shared/types';
import type { Storage } from '../modules/storage/db';
import type { CatalogRepository } from '../modules/catalog/repository';
import type { SecretStore } from '../modules/security/secret-store';
import { resolveServerApiKey } from '../modules/security/secret-store';
import { bindServerById } from '../modules/player-core/playback-resolver';
import { createClient } from '../modules/online-connector';
import { lyricsToLrc } from '../modules/online-connector/lyrics';
import { createSubsonicStore } from '../modules/music-source/subsonic-client';
import {
  clearNowPlaying,
  parseNowPlaying,
  readNowPlaying,
  writeNowPlaying,
} from '../modules/playback-state/now-playing';
import { readWindowMemory } from '../modules/ui-shell/window-state';
import { setMusicEngineActive } from '../modules/playback-engine/music-active';
import {
  closeDeskLyrics,
  isDesktopLyricsSupported,
  isDeskLyricsOpen,
  openDeskLyrics,
  pushDeskLyricsState,
  setDeskLyricsPersistence,
  setDeskLyricsStyle,
} from '../modules/ui-shell/desk-lyrics';
import {
  exportM3u8,
  exportXspf,
  toExportInfo,
  type PlaylistTrackInfo,
} from '../modules/playback-engine/playlist-io';
import { readLyricsCache, saveLyricsFromTags } from '../modules/library-scanner/cover-service';
import type { SleepTimer } from '../modules/ui-shell/sleep-timer';
import type { MusicSpectrumService } from '../modules/music-spectrum';

/** 歌单条目引用校验（QYP3-015 契约）：music:<sourceId>:<trackId>。 */
function isPlaylistItemRef(value: unknown): value is string {
  return typeof value === 'string' && /^music:\d+:\d+$/.test(value);
}

async function gatherExportTracks(
  playlistId: number,
  catalogRepo: CatalogRepository
): Promise<PlaylistTrackInfo[]> {
  const items = catalogRepo.listPlaylistItems(playlistId);
  const sourceCache = new Map<number, ReturnType<CatalogRepository['getSource']>>();
  const rows: PlaylistTrackInfo[] = [];
  for (const item of items) {
    if (!item.track) continue;
    let source = sourceCache.get(item.track.source_id);
    if (source === undefined && !sourceCache.has(item.track.source_id)) {
      source = catalogRepo.getSource(item.track.source_id);
      sourceCache.set(item.track.source_id, source);
    }
    if (!source) continue;
    rows.push(
      toExportInfo({
        trackId: item.track.id,
        sourceId: item.track.source_id,
        sourceKind: source.kind,
        sourceRoot: source.root,
        title: item.track.title,
        artist: item.track.artist,
        duration: item.track.duration,
        path: item.track.path,
      })
    );
  }
  return rows;
}

async function exportPlaylistFile(
  playlistId: number,
  format: 'm3u8',
  catalogRepo: CatalogRepository
): Promise<{ ok: true; data: { canceled?: boolean; saved?: string; count?: number } }> {
  const { dialog } = await import('electron');
  const { writeFile } = await import('fs/promises');
  const result = await dialog.showSaveDialog({
    defaultPath: `playlist.${format}`,
    filters: [{ name: '播放列表', extensions: [format] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: true, data: { canceled: true } };
  }
  const tracks = await gatherExportTracks(playlistId, catalogRepo);
  const baseDir = result.filePath.split(/[\\/]/).slice(0, -1).join('/');
  const content = exportM3u8(tracks, baseDir);
  await writeFile(result.filePath, content, 'utf8');
  return { ok: true, data: { saved: result.filePath, count: tracks.length } };
}

async function exportPlaylistXspf(
  playlistId: number,
  catalogRepo: CatalogRepository,
  playlistName: string
): Promise<{ canceled?: boolean; saved?: string; count?: number }> {
  const { dialog } = await import('electron');
  const { writeFile } = await import('fs/promises');
  const result = await dialog.showSaveDialog({
    defaultPath: `${playlistName}.xspf`,
    filters: [{ name: 'XSPF 播放列表', extensions: ['xspf'] }],
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }
  const tracks = await gatherExportTracks(playlistId, catalogRepo);
  await writeFile(result.filePath, exportXspf(tracks, playlistName), 'utf8');
  return { saved: result.filePath, count: tracks.length };
}

export interface RegisterMusicLibraryDeps {
  db: Database.Database;
  storage: Storage;
  secretStore: SecretStore;
  licenseService?: unknown;
  catalogRepo: CatalogRepository;
  lyricsDir: string;
  sleepTimer: SleepTimer;
  getMusicSpectrum: () => MusicSpectrumService | null;
}

/** 注册音乐曲库浏览、待播恢复、服务器进度上报、歌单、歌词、桌面歌词与睡眠定时 IPC。 */
export function registerMusicLibraryHandlers(deps: RegisterMusicLibraryDeps): void {
  const {
    db,
    storage,
    secretStore,
    catalogRepo,
    lyricsDir,
    sleepTimer,
    getMusicSpectrum,
  } = deps;

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_ALBUMS, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    return ok({ albums: catalogRepo.listMusicAlbums(catalogRepo.listMusicSourceIds(), limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_ALBUM_TRACKS,
    (_event, args: { albumartist: string; album: string }) => {
      return ok({
        tracks: catalogRepo.listAlbumTracks(
          catalogRepo.listMusicSourceIds(),
          args.albumartist,
          args.album
        ),
      });
    }
  );

  ipcMain.handle(IPC_CHANNELS.MUSIC.SET_NOW_PLAYING, (_event, args: unknown) => {
    const candidate =
      args && typeof args === 'object'
        ? { ...(args as Record<string, unknown>), updatedAt: Date.now() }
        : args;
    const record = parseNowPlaying(JSON.stringify(candidate));
    if (!record) return err('VALIDATION_FAILED', '音乐状态参数不合法');
    writeNowPlaying(storage, record);
    return ok({ saved: true });
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.CLEAR_NOW_PLAYING, () => {
    clearNowPlaying(storage);
    return ok({ cleared: true });
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_NOW_PLAYING, () => {
    const record = readNowPlaying(storage);
    if (!record) return ok({ record: null });
    if (readWindowMemory(storage)?.music !== true) {
      clearNowPlaying(storage);
      return ok({ record: null });
    }
    if (record.type === 'server') {
      const provider = record.provider ?? 'jellyfin';
      const alive = storage
        .getServers()
        .some((s) => s.id === record.serverId && s.type === provider);
      if (!alive) {
        clearNowPlaying(storage);
        return ok({ record: null });
      }
      return ok({
        record: {
          type: 'server',
          position: record.position,
          duration: record.duration ?? null,
          updatedAt: record.updatedAt,
          input: {
            trackId: 0,
            sourceId: 0,
            serverId: record.serverId,
            provider,
            itemId: record.itemId,
            title: record.title,
            artist: record.artist ?? null,
            albumartist: record.albumartist ?? null,
            duration: record.duration ?? null,
            path: '',
            codec: null,
          },
        },
      });
    }
    const track = catalogRepo.getMusicTrack(record.sourceId!, record.trackId!);
    const source = track
      ? catalogRepo
          .listSources()
          .find((s) => s.id === record.sourceId && s.purpose === 'music')
      : undefined;
    if (!track || !source) {
      clearNowPlaying(storage);
      return ok({ record: null });
    }
    return ok({
      record: {
        type: 'track',
        position: record.position,
        duration: record.duration ?? track.duration ?? null,
        updatedAt: record.updatedAt,
        input: {
          trackId: track.id,
          sourceId: track.source_id,
          title: track.title,
          artist: track.artist,
          albumartist: track.albumartist,
          duration: record.duration ?? track.duration ?? null,
          path: track.path,
          codec: track.codec,
        },
      },
    });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.START_SERVER_SESSION,
    (_event, args: {
      serverId?: number;
      provider?: 'jellyfin' | 'emby';
      itemId?: string;
      mediaSourceId?: string;
      title?: string;
    }) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' && args.itemId ? args.itemId : null;
      const provider = args?.provider === 'emby' ? 'emby' : 'jellyfin';
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '服务器音乐会话参数不合法');
      }
      const server = storage
        .getServers()
        .find((s) => s.id === serverId && s.type === provider && s.is_active && s.user_id);
      if (!server) return err('NOT_FOUND', '服务器不存在或未激活');
      const apiKey = resolveServerApiKey(server, secretStore);
      if (!apiKey) return err('AUTH_REQUIRED', '服务器未登录，请先在媒体库中完成登录');
      const playSessionId = randomUUID();
      const client = createClient({
        type: server.type as 'jellyfin' | 'emby',
        baseUrl: server.base_url,
        apiKey,
        userId: server.user_id,
      });
      void client
        .reportPlayingStart(itemId, args?.mediaSourceId || itemId, playSessionId, 'DirectPlay')
        .catch(() => undefined);
      return ok({ playSessionId });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.REPORT_SERVER_PROGRESS,
    (_event, args: {
      serverId?: number;
      provider?: 'jellyfin' | 'emby';
      itemId?: string;
      mediaSourceId?: string;
      title?: string;
      position: number;
      duration?: number;
      isFinished?: boolean;
      isStopped?: boolean;
      playSessionId?: string;
    }) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' && args.itemId ? args.itemId : null;
      const provider = args?.provider === 'emby' ? 'emby' : 'jellyfin';
      const position = Number(args?.position);
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '服务器音乐进度参数不合法');
      }
      if (!Number.isFinite(position) || position < 0) {
        return err('VALIDATION_FAILED', '进度参数不合法');
      }
      const duration = Number(args?.duration);
      const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : undefined;
      const isFinished =
        args?.isFinished === true ||
        (safeDuration !== undefined && safeDuration > 0 && position / safeDuration > 0.9);
      const server = storage
        .getServers()
        .find((s) => s.id === serverId && s.type === provider && s.is_active && s.user_id);
      if (server) {
        const apiKey = resolveServerApiKey(server, secretStore);
        if (apiKey) {
          const client = createClient({
            type: server.type as 'jellyfin' | 'emby',
            baseUrl: server.base_url,
            apiKey,
            userId: server.user_id,
          });
          void client
            .reportProgress(
              itemId,
              args?.mediaSourceId || itemId,
              Math.floor(position * 10000000),
              isFinished || args?.isStopped === true,
              false,
              'DirectPlay',
              args?.playSessionId
            )
            .catch(() => undefined);
        }
      }
      return ok({ saved: true });
    }
  );

  ipcMain.handle(IPC_CHANNELS.SLEEP.GET_STATE, () => ok(sleepTimer.state()));

  ipcMain.handle(IPC_CHANNELS.SLEEP.SET, (_event, args: { minutes?: number | 'end-of-item' }) => {
    sleepTimer.set(args?.minutes);
    return ok(sleepTimer.state());
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.LIST, () => ok({ playlists: catalogRepo.listPlaylists() }));

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.CREATE, (_event, args: { name: string }) => {
    const name = typeof args?.name === 'string' ? args.name.trim().slice(0, 128) : '';
    if (!name) return err('VALIDATION_FAILED', '歌单名不能为空');
    return ok({ id: catalogRepo.createPlaylist(name) });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.RENAME, (_event, args: { id: number; name: string }) => {
    const id = Number(args?.id);
    const name = typeof args?.name === 'string' ? args.name.trim().slice(0, 128) : '';
    if (!Number.isInteger(id) || id <= 0 || !name) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    return ok({ updated: catalogRepo.renamePlaylist(id, name) });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.DELETE, (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    catalogRepo.deletePlaylist(id);
    return ok({ deleted: true });
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.GET_ITEMS, (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return ok({ items: catalogRepo.listPlaylistItems(id) });
  });

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.ADD_ITEMS,
    (_event, args: { id: number; refs: string[] }) => {
      const id = Number(args?.id);
      const refs = Array.isArray(args?.refs)
        ? args.refs.filter((r): r is string => isPlaylistItemRef(r))
        : [];
      if (!Number.isInteger(id) || id <= 0 || refs.length === 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const added = catalogRepo.addManyToPlaylist(id, refs);
      return ok({ added });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.REMOVE_ITEM,
    (_event, args: { id: number; position: number }) => {
      const id = Number(args?.id);
      const position = Number(args?.position);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(position) || position < 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      return ok({ removed: catalogRepo.removeFromPlaylist(id, position) });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.PLAYLIST.REORDER,
    (_event, args: { id: number; from: number; to: number }) => {
      const id = Number(args?.id);
      const from = Number(args?.from);
      const to = Number(args?.to);
      if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
      return ok({ reordered: catalogRepo.reorderPlaylistItem(id, from, to) });
    }
  );

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.EXPORT_M3U8, async (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return exportPlaylistFile(id, 'm3u8', catalogRepo);
  });

  ipcMain.handle(IPC_CHANNELS.PLAYLIST.EXPORT_XSPF, async (_event, args: { id: number }) => {
    const id = Number(args?.id);
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '参数不合法');
    return ok(await exportPlaylistXspf(id, catalogRepo, catalogRepo.listPlaylists().find((p) => p.id === id)?.name ?? 'playlist'));
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_LYRICS, async (_event, args: { trackId: number }) => {
    const trackId = Number(args?.trackId);
    if (!Number.isInteger(trackId) || trackId <= 0) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    const content = await readLyricsCache(trackId, lyricsDir);
    return ok({ hasLyrics: content !== null, content });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_SERVER_LYRICS,
    async (
      _event,
      args: {
        serverId: number;
        itemId: string;
        provider?: 'jellyfin' | 'emby' | 'subsonic';
        artist?: string;
        title?: string;
      }
    ) => {
      const serverId = Number(args?.serverId);
      const itemId = typeof args?.itemId === 'string' ? args.itemId.trim() : '';
      if (!Number.isInteger(serverId) || serverId <= 0 || !itemId) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      try {
        if (args?.provider === 'subsonic') {
          const client = createSubsonicStore(db, secretStore).createClient(serverId);
          const content = await client.getLyrics({
            songId: itemId,
            artist: typeof args.artist === 'string' ? args.artist : undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
          });
          return ok({ hasLyrics: content !== null, content });
        }
        const binding = bindServerById(storage, secretStore, serverId);
        if (!providerSupports(binding.type, 'canServerLyrics')) {
          return ok({ hasLyrics: false, content: null });
        }
        const client = createClient({
          type: binding.type,
          baseUrl: binding.baseUrl,
          apiKey: binding.apiKey,
          userId: binding.userId,
        });
        const lyrics = await client.getLyrics(itemId);
        const content = lyricsToLrc(lyrics);
        return ok({ hasLyrics: content !== null, content });
      } catch (e) {
        console.error('[LYRICS] 服务器歌词获取失败:', e instanceof Error ? e.message : e);
        return ok({ hasLyrics: false, content: null });
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.MUSIC.IMPORT_LYRICS, async (_event, args: { trackId: number }) => {
    const trackId = Number(args?.trackId);
    if (!Number.isInteger(trackId) || trackId <= 0) {
      return err('VALIDATION_FAILED', '参数不合法');
    }
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: '歌词', extensions: ['lrc', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return ok({ imported: false, content: null });
    }
    const { readFile } = await import('node:fs/promises');
    let content: string;
    try {
      content = await readFile(result.filePaths[0], 'utf8');
    } catch {
      return err('INTERNAL', '读取歌词文件失败');
    }
    if (content.trim().length === 0) {
      return err('VALIDATION_FAILED', '歌词文件为空');
    }
    const saved = await saveLyricsFromTags(trackId, lyricsDir, content);
    if (!saved) {
      return err('INTERNAL', '保存歌词失败');
    }
    return ok({ imported: true, content });
  });

  const DESKLYRICS_KEY = {
    fontSize: 'deskLyrics.fontSize',
    locked: 'deskLyrics.locked',
    pos: 'deskLyrics.pos',
  };
  function readDeskLyricsConfig(): { fontSize: number; locked: boolean; pos: { x: number; y: number } | null } {
    let pos: { x: number; y: number } | null = null;
    try {
      const raw = storage.getConfig(DESKLYRICS_KEY.pos);
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: number; y?: number };
        if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          pos = { x: Number(parsed.x), y: Number(parsed.y) };
        }
      }
    } catch {
      pos = null;
    }
    const fontSize = Number(storage.getConfig(DESKLYRICS_KEY.fontSize));
    return {
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 28,
      locked: storage.getConfig(DESKLYRICS_KEY.locked) !== 'false',
      pos,
    };
  }
  setDeskLyricsPersistence({
    onMove: (pos) => {
      try {
        storage.setConfig(DESKLYRICS_KEY.pos, JSON.stringify(pos));
      } catch {
        // 位置丢失不影响功能
      }
    },
  });

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.SHOW, () => {
    if (!isDesktopLyricsSupported()) {
      return err('UNAVAILABLE', '当前会话不支持透明置顶窗口（Wayland 会话下不可用）');
    }
    const cfg = readDeskLyricsConfig();
    openDeskLyrics({ ...(cfg.pos ?? {}), style: { fontSize: cfg.fontSize, locked: cfg.locked } });
    setDeskLyricsStyle({ fontSize: cfg.fontSize, locked: cfg.locked });
    return ok({ open: true, ...cfg });
  });

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.HIDE, () => {
    closeDeskLyrics();
    return ok({ open: false });
  });

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.STATUS, () => {
    const cfg = readDeskLyricsConfig();
    return ok({ open: isDeskLyricsOpen(), fontSize: cfg.fontSize, locked: cfg.locked });
  });

  ipcMain.handle(
    IPC_CHANNELS.DESKLYRICS.STATE,
    (_event, args: { title?: string; content?: string | null; position?: number; isPlaying?: boolean }) => {
      pushDeskLyricsState({
        title: typeof args?.title === 'string' ? args.title : '',
        content: typeof args?.content === 'string' ? args.content : null,
        position: Number(args?.position) || 0,
        isPlaying: args?.isPlaying === true,
      });
      return ok({ delivered: isDeskLyricsOpen() });
    }
  );

  ipcMain.handle(IPC_CHANNELS.DESKLYRICS.SET_STYLE, (_event, args: { fontSize?: number; locked?: boolean }) => {
    const current = readDeskLyricsConfig();
    const fontSize = Number(args?.fontSize);
    const next = {
      fontSize: Number.isFinite(fontSize) && fontSize > 0 ? Math.round(fontSize) : current.fontSize,
      locked: typeof args?.locked === 'boolean' ? args.locked : current.locked,
    };
    try {
      storage.setConfig(DESKLYRICS_KEY.fontSize, String(next.fontSize));
      storage.setConfig(DESKLYRICS_KEY.locked, next.locked ? 'true' : 'false');
    } catch {
      // 持久化失败不阻断当次生效
    }
    setDeskLyricsStyle(next);
    return ok(next);
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.SET_ENGINE_ACTIVE, (_event, value: unknown) => {
    setMusicEngineActive(value === true);
    return ok({ value: Boolean(value) });
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_TRACKS, (_event, args: { offset?: number; limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    const offset = Math.max(Number(args?.offset) || 0, 0);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ tracks: catalogRepo.listMusicTracksPaged(sourceIds, offset, limit) });
  });

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_ARTISTS, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ artists: catalogRepo.listMusicArtists(sourceIds, limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.GET_ARTIST_ALBUMS,
    (_event, args: { albumartist: string; limit?: number }) => {
      const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
      if (typeof args?.albumartist !== 'string') {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const sourceIds = catalogRepo.listMusicSourceIds();
      return ok({ albums: catalogRepo.listArtistAlbums(sourceIds, args.albumartist, limit) });
    }
  );

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_FAVORITES, (_event, args: { limit?: number }) => {
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 200);
    const sourceIds = catalogRepo.listMusicSourceIds();
    return ok({ tracks: catalogRepo.listFavoriteMusicTracks(sourceIds, limit) });
  });

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.SET_FAVORITE,
    (_event, args: { trackId: number; favorite: boolean }) => {
      const trackId = Number(args?.trackId);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      const favorite = args?.favorite === true;
      catalogRepo.setMusicFavorite(trackId, favorite);
      return ok({ trackId, favorite });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.MUSIC.SET_TRACK_DURATION,
    (_event, args: { trackId: number; duration: number }) => {
      const trackId = Number(args?.trackId);
      const duration = Number(args?.duration);
      if (!Number.isInteger(trackId) || trackId <= 0) {
        return err('VALIDATION_FAILED', '参数不合法');
      }
      if (!Number.isFinite(duration) || duration <= 0 || duration > 24 * 3600) {
        return err('VALIDATION_FAILED', '时长不合法');
      }
      catalogRepo.setMusicTrackDuration(trackId, duration);
      return ok({ trackId, duration });
    }
  );

  ipcMain.handle(IPC_CHANNELS.MUSIC.GET_SPECTRUM, () => {
    return ok(getMusicSpectrum()?.get() ?? { status: 'none' });
  });
}
