import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogItemRow, CatalogRepository } from '../../../src/main/modules/catalog/repository';
import { EpisodeNavigator } from '../../../src/main/modules/playback-state/episode-navigator';
import { PlayerCore } from '../../../src/main/modules/player-core';
import type { MpvIpcClient } from '../../../src/main/modules/player-core/mpv-ipc-client';

function makeRow(partial: Partial<CatalogItemRow> & Pick<CatalogItemRow, 'id' | 'kind' | 'parent_id'>): CatalogItemRow {
  return {
    source_id: 3,
    source_key: `key-${partial.id}`,
    title: `Item ${partial.id}`,
    year: null,
    season_number: null,
    episode_number: null,
    availability: 'online',
    metadata_revision: 1,
    updated_at: null,
    ...partial,
  };
}

function makeCatalogRepo(rows: CatalogItemRow[], fileMap: Record<string, number>): CatalogRepository {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    listSources: () => [{ id: 3, kind: 'local', root: '/media' }],
    getFileByPath: (sourceId: number, relativePath: string) => {
      const id = fileMap[`${sourceId}:${relativePath}`];
      return id !== undefined ? { item_id: id } : undefined;
    },
    listSubtitlesByItem: () => [],
    getItem: (id: number) => byId.get(id),
    listByParent: (parentId: number | null, sourceId?: number) =>
      rows.filter((r) => r.parent_id === parentId && (sourceId === undefined || r.source_id === sourceId)),
    listByParents: (parentIds: number[], sourceId: number) =>
      rows.filter((r) => r.parent_id !== null && parentIds.includes(r.parent_id) && r.source_id === sourceId),
  } as unknown as CatalogRepository;
}

describe('EpisodeNavigator', () => {
  const seriesRows: CatalogItemRow[] = [
    makeRow({ id: 1, kind: 'series', parent_id: null, title: 'My Show' }),
    makeRow({ id: 10, kind: 'season', parent_id: 1, season_number: 1, title: 'Season 1' }),
    makeRow({ id: 20, kind: 'season', parent_id: 1, season_number: 2, title: 'Season 2' }),
    makeRow({ id: 101, kind: 'episode', parent_id: 10, season_number: 1, episode_number: 1, title: 'S1E1' }),
    makeRow({ id: 102, kind: 'episode', parent_id: 10, season_number: 1, episode_number: 2, title: 'S1E2' }),
    makeRow({ id: 201, kind: 'episode', parent_id: 20, season_number: 2, episode_number: 1, title: 'S2E1' }),
    makeRow({
      id: 202,
      kind: 'episode',
      parent_id: 20,
      season_number: 2,
      episode_number: 2,
      title: 'S2E2 missing',
      availability: 'missing',
    }),
    makeRow({ id: 900, kind: 'movie', parent_id: null, title: 'A Movie' }),
  ];

  const fileMap: Record<string, number> = {
    '3:Show/S1E1.mkv': 101,
    '3:Show/S1E2.mkv': 102,
    '3:Show/S2E1.mkv': 201,
    '3:Movie.mkv': 900,
    '3:webdav/S1E1.mkv': 101,
  };

  it('resolves first, middle, and cross-season last local catalog episodes and excludes missing items', () => {
    const repo = makeCatalogRepo(seriesRows, fileMap);
    const nav = new EpisodeNavigator();

    expect(nav.resolveCatalogEpisode(repo, 'local', '/media/Show/S1E1.mkv')).toEqual({
      isEpisode: true,
      hasPrev: false,
      hasNext: true,
    });
    expect(nav.getAdjacent('prev')).toEqual({ isEpisode: true, target: null });
    expect(nav.getAdjacent('next')).toEqual({
      isEpisode: true,
      target: {
        provider: 'catalog',
        sourceId: 3,
        itemId: '102',
        title: 'S1E2',
        seasonNumber: 1,
        episodeNumber: 2,
      },
    });

    // Cross-season: S1E2 -> prev S1E1, next S2E1
    expect(nav.resolveCatalogEpisode(repo, 'local', '/media/Show/S1E2.mkv')).toEqual({
      isEpisode: true,
      hasPrev: true,
      hasNext: true,
    });
    expect(nav.getAdjacent('next').target?.itemId).toBe('201');
    expect(nav.getAdjacent('prev').target?.itemId).toBe('101');

    // S2E1 is last playable because S2E2 is missing
    expect(nav.resolveCatalogEpisode(repo, 'local', '/media/Show/S2E1.mkv')).toEqual({
      isEpisode: true,
      hasPrev: true,
      hasNext: false,
    });
    expect(nav.getAdjacent('prev').target?.itemId).toBe('102');
    expect(nav.getAdjacent('next')).toEqual({ isEpisode: true, target: null });
  });

  it('resolves webdav catalog episodes and returns null for movies', () => {
    const repo = makeCatalogRepo(seriesRows, fileMap);
    const nav = new EpisodeNavigator();

    expect(nav.resolveCatalogEpisode(repo, 'webdav', '3:webdav/S1E1.mkv')).toEqual({
      isEpisode: true,
      hasPrev: false,
      hasNext: true,
    });
    expect(nav.resolveCatalogEpisode(repo, 'local', '/media/Movie.mkv')).toBeNull();
  });

  it('caches online episode lists, supports cross-season navigation, TTL expiry, and clear()', () => {
    let clock = 1000;
    const nav = new EpisodeNavigator(() => clock);

    expect(
      nav.resolveOnlineFromCache({
        provider: 'jellyfin',
        serverId: 7,
        seriesId: 'ser-1',
        seasonNumber: 1,
        episodeNumber: 2,
      })
    ).toBeNull();

    const state = nav.setOnlineEpisodesAndResolve({
      provider: 'jellyfin',
      serverId: 7,
      seriesId: 'ser-1',
      seasonNumber: 1,
      episodeNumber: 2,
      episodes: [
        { itemId: 'ep-1', title: 'E1', seasonNumber: 1, episodeNumber: 1 },
        { itemId: 'ep-2', title: 'E2', seasonNumber: 1, episodeNumber: 2 },
        { itemId: 'ep-3', title: 'S2E1', seasonNumber: 2, episodeNumber: 1 },
      ],
    });
    expect(state).toEqual({ isEpisode: true, hasPrev: true, hasNext: true });
    expect(nav.getAdjacent('prev').target).toMatchObject({ provider: 'jellyfin', serverId: 7, itemId: 'ep-1' });
    expect(nav.getAdjacent('next').target).toMatchObject({ provider: 'jellyfin', serverId: 7, itemId: 'ep-3' });

    // Cache hit for S2E1
    expect(
      nav.resolveOnlineFromCache({
        provider: 'jellyfin',
        serverId: 7,
        seriesId: 'ser-1',
        seasonNumber: 2,
        episodeNumber: 1,
      })
    ).toEqual({ isEpisode: true, hasPrev: true, hasNext: false });

    // Clear resets active episode state
    nav.clear();
    expect(nav.getAdjacent('next')).toEqual({ isEpisode: false, target: null });

    // TTL expires after 5 minutes
    clock += 5 * 60 * 1000 + 1;
    expect(
      nav.resolveOnlineFromCache({
        provider: 'jellyfin',
        serverId: 7,
        seriesId: 'ser-1',
        seasonNumber: 1,
        episodeNumber: 2,
      })
    ).toBeNull();
  });

  it('guards async online fetch with isCurrent so stale loads do not overwrite buttons', async () => {
    const nav = new EpisodeNavigator();
    const updateEpisodeButtons = vi.fn().mockResolvedValue(undefined);
    const client = {
      getItems: vi.fn().mockResolvedValue([
        { Id: 'ep-1', Name: 'E1', ParentIndexNumber: 1, IndexNumber: 1 },
        { Id: 'ep-2', Name: 'E2', ParentIndexNumber: 1, IndexNumber: 2 },
      ]),
    };

    const result = await nav.resolveOnlineWithClientAndApply({
      client,
      provider: 'emby',
      serverId: 2,
      seriesId: 's-1',
      seasonNumber: 1,
      episodeNumber: 1,
      isCurrent: () => false,
      player: { updateEpisodeButtons },
    });

    expect(result).toBeNull();
    expect(updateEpisodeButtons).not.toHaveBeenCalled();
    expect(nav.getAdjacent('next')).toEqual({ isEpisode: false, target: null });
  });
});

describe('PlayerCore episode button messaging and replay', () => {
  function attachFakeIpc(player: PlayerCore) {
    const emitter = new EventEmitter();
    const command = vi.fn().mockResolvedValue(undefined);
    const setProperty = vi.fn().mockResolvedValue(undefined);
    const ipc = Object.assign(emitter, {
      connect: vi.fn().mockResolvedValue(undefined),
      observeProperty: vi.fn(),
      command,
      setProperty,
      disconnect: vi.fn(),
    });
    (player as unknown as { ipc: MpvIpcClient | null }).ipc = ipc as unknown as MpvIpcClient;
    return { ipc, command, setProperty };
  }

  it('targets uosc directly with script-message-to when updating buttons', async () => {
    const player = new PlayerCore();
    const { command } = attachFakeIpc(player);

    await player.updateEpisodeButtons({ isEpisode: true, hasPrev: false, hasNext: true });

    expect(command).toHaveBeenCalledWith(
      'script-message-to',
      'uosc',
      'set-button',
      'prev-episode',
      JSON.stringify({
        icon: 'skip_previous',
        tooltip: '已经是第一集',
        hide: false,
      })
    );
    expect(command).toHaveBeenCalledWith(
      'script-message-to',
      'uosc',
      'set-button',
      'next-episode',
      JSON.stringify({
        icon: 'skip_next',
        tooltip: '下一集',
        command: 'script-message qy-next-episode',
        hide: false,
      })
    );
  });

  it('replays lastEpisodeNav on qy-uosc-ready and file-loaded, and clears it on disconnect', async () => {
    const player = new PlayerCore();
    // Simulate cold start before IPC is attached
    await player.updateEpisodeButtons({ isEpisode: true, hasPrev: true, hasNext: true });

    const { ipc, command } = attachFakeIpc(player);
    // Attach listeners by invoking private setup through prototype or direct ipc wiring:
    // Re-bind via start-free path by calling emit on the wired ipc via a helper subclass check:
    const startMock = vi.spyOn(
      (player as unknown as { processManager: { start: () => Promise<string> } }).processManager,
      'start'
    ).mockResolvedValue('/tmp/fake-mpv.sock');
    const OrigClient = await import('../../../src/main/modules/player-core/mpv-ipc-client');
    const origConnect = OrigClient.MpvIpcClient.prototype.connect;
    const origObserve = OrigClient.MpvIpcClient.prototype.observeProperty;
    const origCommand = OrigClient.MpvIpcClient.prototype.command;
    const sent: unknown[][] = [];
    OrigClient.MpvIpcClient.prototype.connect = vi.fn().mockResolvedValue(undefined);
    OrigClient.MpvIpcClient.prototype.observeProperty = vi.fn();
    OrigClient.MpvIpcClient.prototype.command = vi.fn(async (...args: unknown[]) => {
      sent.push(args);
      return undefined;
    });

    try {
      await player.start();
      const liveIpc = (player as unknown as { ipc: EventEmitter }).ipc;
      await player.updateEpisodeButtons({ isEpisode: true, hasPrev: true, hasNext: false });
      sent.length = 0;

      const clientMessageSpy = vi.fn();
      player.on('client-message', clientMessageSpy);
      liveIpc.emit('event', { event: 'client-message', args: ['qy-uosc-ready'] });
      await new Promise((r) => setTimeout(r, 0));
      expect(clientMessageSpy).not.toHaveBeenCalled();
      expect(sent.filter((args) => args[0] === 'script-message-to' && args[1] === 'uosc')).toHaveLength(2);

      sent.length = 0;
      liveIpc.emit('event', { event: 'file-loaded' });
      await new Promise((r) => setTimeout(r, 0));
      expect(sent.filter((args) => args[0] === 'script-message-to' && args[1] === 'uosc')).toHaveLength(2);

      // Disconnect clears cached state so a subsequent event won't replay old buttons
      liveIpc.emit('disconnect');
      expect((player as unknown as { lastEpisodeNav: unknown }).lastEpisodeNav).toBeNull();
    } finally {
      startMock.mockRestore();
      OrigClient.MpvIpcClient.prototype.connect = origConnect;
      OrigClient.MpvIpcClient.prototype.observeProperty = origObserve;
      OrigClient.MpvIpcClient.prototype.command = origCommand;
      ipc.removeAllListeners();
      command.mockReset();
    }
  });
});
