import { useCallback, useEffect, useState } from 'react';
import { Disc3, ListPlus, Music2, Search } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { buildImageUrl, getServerMap, type ServerEntry } from '../../utils/server-images';
import {
  mapServerAlbums,
  mapServerTracks,
  type MusicLibraryRef,
  type ServerAlbum,
  type ServerTrack,
} from '../../utils/server-music';
import { formatDuration } from '../../utils/format';

/**
 * 服务器音乐浏览（QYP3-025 / QYP4-020）：专辑网格 + 远程搜索 → 曲目 → 播放。
 * 与本地音乐页同纪律：网格自动换行（拒绝横向滚动）、异步操作 Toast。
 */

const fmtDuration = (sec: number | null): string => formatDuration(sec, { forceMinutes: true });

export default function ServerMusicBrowser({ library }: { library: MusicLibraryRef }) {
  const addToast = useToastStore((s) => s.addToast);
  const playQueue = useMusicPlaybackStore((s) => s.playQueue);
  const enqueueNext = useMusicPlaybackStore((s) => s.enqueueNext);
  const [serverMap, setServerMap] = useState<Map<number, ServerEntry>>(new Map());
  const [albums, setAlbums] = useState<ServerAlbum[] | null>(null);
  const [openAlbum, setOpenAlbum] = useState<ServerAlbum | null>(null);
  const [tracks, setTracks] = useState<ServerTrack[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchTracks, setSearchTracks] = useState<ServerTrack[] | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    void getServerMap()
      .then(setServerMap)
      .catch(() => undefined);
  }, []);

  const loadAlbums = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getItems(
        library.viewId,
        { includeItemTypes: 'MusicAlbum', recursive: true, sortBy: 'SortName' },
        library.serverId
      )) as unknown as Array<Record<string, unknown>>;
      setAlbums(mapServerAlbums(Array.isArray(res) ? res : []));
    } catch {
      setAlbums(null);
      addToast('加载服务器专辑失败', 'error');
    }
  }, [library, addToast]);

  const loadTracks = useCallback(
    async (album: ServerAlbum): Promise<void> => {
      try {
        const res = (await window.electronAPI.getItems(
          album.id,
          { includeItemTypes: 'Audio', sortBy: 'ParentIndexNumber,IndexNumber' },
          library.serverId
        )) as unknown as Array<Record<string, unknown>>;
        setOpenAlbum(album);
        setTracks(mapServerTracks(Array.isArray(res) ? res : []));
      } catch {
        addToast('加载专辑曲目失败', 'error');
      }
    },
    [library, addToast]
  );

  useEffect(() => {
    setOpenAlbum(null);
    setTracks(null);
    setSearchTracks(null);
    setSearchQuery('');
    void loadAlbums();
  }, [loadAlbums]);

  const handleSearch = useCallback(
    async (e: React.FormEvent): Promise<void> => {
      e.preventDefault();
      const q = searchQuery.trim();
      if (!q) {
        setSearchTracks(null);
        return;
      }
      setSearching(true);
      try {
        const res = (await window.electronAPI.getItems(
          library.viewId,
          { includeItemTypes: 'Audio', recursive: true, searchTerm: q, limit: 80 },
          library.serverId
        )) as unknown as Array<Record<string, unknown>>;
        setOpenAlbum(null);
        setSearchTracks(mapServerTracks(Array.isArray(res) ? res : []));
      } catch {
        addToast('搜索服务器曲目失败', 'error');
      } finally {
        setSearching(false);
      }
    },
    [library, searchQuery, addToast]
  );

  const coverUrl = (album: ServerAlbum): string | undefined =>
    album.tag
      ? buildImageUrl(serverMap, library.serverId, library.serverType, album.imageId ?? album.id, 'Primary', album.tag, 300)
      : undefined;

  const playFrom = useCallback(
    async (list: ServerTrack[], trackId: string): Promise<void> => {
      const startIndex = list.findIndex((t) => t.id === trackId);
      if (startIndex === -1) return;
      await playQueue(
        list.map((t) => ({
          trackId: 0,
          sourceId: 0,
          serverId: library.serverId,
          provider: library.serverType === 'emby' ? ('emby' as const) : ('jellyfin' as const),
          itemId: t.id,
          title: t.name,
          artist: t.artist,
          albumartist: t.artist,
          duration: t.duration,
          path: '',
          codec: null,
        })),
        startIndex
      );
      // 实时 state（直接读 store 最新错误）
      const failed = useMusicPlaybackStore.getState().errorMessage;
      if (failed) addToast(failed, 'error');
    },
    [playQueue, library, addToast]
  );

  return (
    <div>
      <form onSubmit={(e) => void handleSearch(e)} className="flex items-center gap-1.5 mb-3">
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => {
            const val = e.target.value;
            setSearchQuery(val);
            if (!val.trim()) setSearchTracks(null);
          }}
          placeholder="搜索当前服务器音乐..."
          aria-label="搜索服务器音乐"
          className="flex-1 min-w-0 max-w-xs px-2.5 py-1 text-xs bg-card border border-border rounded-lg focus-ring"
        />
        <button
          type="submit"
          disabled={searching}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent focus-ring disabled:opacity-50"
        >
          <Search size={12} />
          搜索
        </button>
        {searchTracks !== null && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setSearchTracks(null);
            }}
            className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-ring"
          >
            清空
          </button>
        )}
      </form>

      {searchTracks !== null ? (
        <div>
          <p className="text-[11px] text-muted-foreground mb-2">
            搜索结果（{searchTracks.length} 首）
          </p>
          {searchTracks.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">未找到匹配的服务器曲目</div>
          ) : (
            <div className="flex flex-col gap-1">
              {searchTracks.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-accent transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => void playFrom(searchTracks, t.id)}
                    className="flex items-center gap-3 flex-1 min-w-0 text-left focus-ring rounded"
                  >
                    <Music2 size={14} className="text-muted-foreground flex-shrink-0" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs truncate">{t.name}</span>
                      {t.artist && <span className="block text-[10px] text-muted-foreground truncate">{t.artist}</span>}
                    </span>
                    <span className="text-[10px] text-muted-foreground flex-shrink-0">{fmtDuration(t.duration)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      enqueueNext({
                        trackId: 0,
                        sourceId: 0,
                        serverId: library.serverId,
                        provider: library.serverType === 'emby' ? 'emby' : 'jellyfin',
                        itemId: t.id,
                        title: t.name,
                        artist: t.artist,
                        albumartist: t.artist,
                        duration: t.duration,
                        path: '',
                        codec: null,
                      });
                      addToast('已加入下一首播放', 'info');
                    }}
                    aria-label={`下一首播放 ${t.name}`}
                    title="下一首播放"
                    className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
                  >
                    <ListPlus size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : openAlbum ? (
        <div>
          <button
            type="button"
            onClick={() => setOpenAlbum(null)}
            className="text-xs text-muted-foreground hover:text-foreground mb-4 focus-ring"
          >
            ← 返回专辑
          </button>
          <h2 className="text-sm font-semibold mb-1">{openAlbum.name}</h2>
          <p className="text-[11px] text-muted-foreground mb-4">
            {openAlbum.artist ?? '未知歌手'}
            {openAlbum.year ? ` · ${openAlbum.year}` : ''} · {tracks?.length ?? 0} 首
          </p>
          <div className="flex flex-col gap-1">
            {(tracks ?? []).map((t) => (
              <div
                key={t.id}
                className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-accent transition-colors"
              >
                <button
                  type="button"
                  onClick={() => void playFrom(tracks ?? [], t.id)}
                  className="flex items-center gap-3 flex-1 min-w-0 text-left focus-ring rounded"
                >
                  <span className="text-xs text-muted-foreground w-6 text-right flex-shrink-0">{t.index ?? '–'}</span>
                  <Music2 size={14} className="text-muted-foreground flex-shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs truncate">{t.name}</span>
                    {t.artist && <span className="block text-[10px] text-muted-foreground truncate">{t.artist}</span>}
                  </span>
                  <span className="text-[10px] text-muted-foreground flex-shrink-0">{fmtDuration(t.duration)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    enqueueNext({
                      trackId: 0,
                      sourceId: 0,
                      serverId: library.serverId,
                      provider: library.serverType === 'emby' ? 'emby' : 'jellyfin',
                      itemId: t.id,
                      title: t.name,
                      artist: t.artist,
                      albumartist: t.artist,
                      duration: t.duration,
                      path: '',
                      codec: null,
                    });
                    addToast('已加入下一首播放', 'info');
                  }}
                  aria-label={`下一首播放 ${t.name}`}
                  title="下一首播放"
                  className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
                >
                  <ListPlus size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : albums && albums.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
          <Disc3 size={32} className="mb-3 opacity-40" />
          <p className="text-xs">这个音乐库还没有专辑</p>
        </div>
      ) : (
        <div className="flex flex-wrap gap-4">
          {(albums ?? []).map((album) => {
            const cover = coverUrl(album);
            return (
              <button
                key={album.id}
                type="button"
                onClick={() => void loadTracks(album)}
                className="w-40 text-left group focus-ring"
              >
                <div className="aspect-square rounded-lg bg-muted border border-border overflow-hidden mb-2 flex items-center justify-center">
                  {cover ? (
                    <img src={cover} alt="" className="w-full h-full object-cover" loading="lazy" />
                  ) : (
                    <Disc3 size={28} className="text-muted-foreground opacity-40" />
                  )}
                </div>
                <p className="text-xs truncate group-hover:text-foreground">{album.name}</p>
                <p className="text-[10px] text-muted-foreground truncate">
                  {album.artist ?? '未知歌手'}
                  {album.year ? ` · ${album.year}` : ''}
                </p>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
