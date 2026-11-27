import { useCallback, useEffect, useState } from 'react';
import { Disc3, ListMusic, ListPlus, Music2, Search, User, AlertCircle } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { formatDuration } from '../../utils/format';

export interface SubsonicServerSummary {
  id: number;
  name: string;
  baseUrl: string;
  username: string;
  enabled: boolean;
}

interface SubsonicAlbumItem {
  id: string;
  name: string;
  artist?: string;
  year?: number;
  songCount?: number;
  coverUrl?: string;
}

interface SubsonicArtistItem {
  id: string;
  name: string;
  albumCount?: number;
  coverUrl?: string;
}

interface SubsonicPlaylistItem {
  id: string;
  name: string;
  songCount?: number;
  duration?: number;
}

interface SubsonicSongItem {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  track?: number;
  suffix?: string;
  coverUrl?: string;
}

type SubsonicTab = 'albums' | 'artists' | 'playlists' | 'search';

const fmtDuration = (sec: number | null): string => formatDuration(sec, { forceMinutes: true });

/**
 * Subsonic / OpenSubsonic (Navidrome) 浏览器（QYP4-020）：
 * 支持专辑、歌手、歌单、search3 远程搜索与无损直通 WebAudioEngine（封面/音频全程走 qy-stream://）。
 */
export default function SubsonicMusicBrowser({ server }: { server: SubsonicServerSummary }) {
  const addToast = useToastStore((s) => s.addToast);
  const playQueue = useMusicPlaybackStore((s) => s.playQueue);
  const enqueueNext = useMusicPlaybackStore((s) => s.enqueueNext);

  const [tab, setTab] = useState<SubsonicTab>('albums');
  const [albums, setAlbums] = useState<SubsonicAlbumItem[]>([]);
  const [artists, setArtists] = useState<SubsonicArtistItem[]>([]);
  const [playlists, setPlaylists] = useState<SubsonicPlaylistItem[]>([]);
  const [searchResults, setSearchResults] = useState<SubsonicSongItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [openTitle, setOpenTitle] = useState<string | null>(null);
  const [songs, setSongs] = useState<SubsonicSongItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTabData = useCallback(async (activeTab: SubsonicTab): Promise<void> => {
    if (activeTab === 'search') return;
    setLoading(true);
    setError(null);
    setOpenTitle(null);
    setSongs(null);
    try {
      if (activeTab === 'albums') {
        const res = (await window.electronAPI.getSubsonicAlbums(server.id)) as {
          ok: boolean;
          data?: SubsonicAlbumItem[];
          error?: { message: string };
        };
        if (!res.ok) throw new Error(res.error?.message ?? '加载专辑失败');
        setAlbums(res.data ?? []);
      } else if (activeTab === 'artists') {
        const res = (await window.electronAPI.getSubsonicArtists(server.id)) as {
          ok: boolean;
          data?: SubsonicArtistItem[];
          error?: { message: string };
        };
        if (!res.ok) throw new Error(res.error?.message ?? '加载歌手失败');
        setArtists(res.data ?? []);
      } else {
        const res = (await window.electronAPI.getSubsonicPlaylists(server.id)) as {
          ok: boolean;
          data?: SubsonicPlaylistItem[];
          error?: { message: string };
        };
        if (!res.ok) throw new Error(res.error?.message ?? '加载歌单失败');
        setPlaylists(res.data ?? []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '请求失败');
    } finally {
      setLoading(false);
    }
  }, [server.id]);

  useEffect(() => {
    void loadTabData(tab);
  }, [tab, loadTabData]);

  const handleSearch = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      setTab('search');
      setOpenTitle(null);
      setSongs(null);
      setLoading(true);
      setError(null);
      try {
        const res = (await window.electronAPI.searchSubsonic(server.id, searchQuery)) as {
          ok: boolean;
          data?: { songs: SubsonicSongItem[] };
          error?: { message: string };
        };
        if (!res.ok) throw new Error(res.error?.message ?? '搜索失败');
        setSearchResults(res.data?.songs ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '搜索失败');
      } finally {
        setLoading(false);
      }
    },
    [server.id, searchQuery]
  );

  const openCollection = useCallback(
    async (kind: 'album' | 'artist' | 'playlist', id: string, title: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = (
          kind === 'album'
            ? await window.electronAPI.getSubsonicAlbumSongs(server.id, id)
            : kind === 'artist'
              ? await window.electronAPI.getSubsonicArtistSongs(server.id, id)
              : await window.electronAPI.getSubsonicPlaylistSongs(server.id, id)
        ) as { ok: boolean; data?: SubsonicSongItem[]; error?: { message: string } };
        if (!res.ok) throw new Error(res.error?.message ?? '加载曲目失败');
        setOpenTitle(title);
        setSongs(res.data ?? []);
      } catch (e) {
        addToast(e instanceof Error ? e.message : '加载曲目失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [server.id, addToast]
  );

  const playSongList = useCallback(
    async (list: SubsonicSongItem[], songId: string) => {
      const idx = list.findIndex((s) => s.id === songId);
      if (idx === -1) return;
      await playQueue(
        list.map((s) => ({
          trackId: 0,
          sourceId: 0,
          serverId: server.id,
          provider: 'subsonic' as const,
          itemId: s.id,
          title: s.title,
          artist: s.artist ?? null,
          albumartist: s.artist ?? null,
          duration: s.duration ?? null,
          path: '',
          codec: s.suffix ?? null,
          ...(s.coverUrl ? { coverUrl: s.coverUrl } : {}),
        })),
        idx
      );
      const failed = useMusicPlaybackStore.getState().errorMessage;
      if (failed) addToast(failed, 'error');
    },
    [server.id, playQueue, addToast]
  );

  const tabClass = (active: boolean): string =>
    `px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring flex items-center gap-1 ${
      active ? 'bg-secondary border-border text-foreground' : 'border-border text-muted-foreground hover:bg-accent'
    }`;

  const renderSongRows = (list: SubsonicSongItem[]) => (
    <div className="flex flex-col gap-0.5">
      {list.map((song, idx) => (
        <div
          key={song.id}
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-accent transition-colors"
        >
          <button
            type="button"
            onClick={() => void playSongList(list, song.id)}
            className="flex items-center gap-2.5 flex-1 min-w-0 text-left focus-ring rounded"
          >
            <span className="text-xs text-muted-foreground w-5 text-right flex-shrink-0">{song.track ?? idx + 1}</span>
            <Music2 size={13} className="text-muted-foreground flex-shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-xs truncate">{song.title}</span>
              <span className="block text-[10px] text-muted-foreground truncate">
                {[song.artist, song.album].filter(Boolean).join(' · ') || '未知歌手'}
              </span>
            </span>
            <span className="text-[10px] text-muted-foreground flex-shrink-0">
              {fmtDuration(typeof song.duration === 'number' ? song.duration : null)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              enqueueNext({
                trackId: 0,
                sourceId: 0,
                serverId: server.id,
                provider: 'subsonic',
                itemId: song.id,
                title: song.title,
                artist: song.artist ?? null,
                albumartist: song.artist ?? null,
                duration: song.duration ?? null,
                path: '',
                codec: song.suffix ?? null,
                ...(song.coverUrl ? { coverUrl: song.coverUrl } : {}),
              });
              addToast('已加入下一首播放', 'info');
            }}
            aria-label={`下一首播放 ${song.title}`}
            title="下一首播放"
            className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
          >
            <ListPlus size={13} />
          </button>
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => setTab('albums')} className={tabClass(tab === 'albums')}>
            <Disc3 size={13} /> 专辑
          </button>
          <button type="button" onClick={() => setTab('artists')} className={tabClass(tab === 'artists')}>
            <User size={13} /> 歌手
          </button>
          <button type="button" onClick={() => setTab('playlists')} className={tabClass(tab === 'playlists')}>
            <ListMusic size={13} /> 歌单
          </button>
        </div>

        <form onSubmit={(e) => void handleSearch(e)} className="flex items-center gap-1.5 flex-1 min-w-[180px] max-w-xs">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索 Subsonic 曲目..."
            aria-label="搜索 Subsonic 曲库"
            className="flex-1 min-w-0 px-2.5 py-1 text-xs bg-card border border-border rounded-lg focus-ring"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
          >
            <Search size={12} />
            搜索
          </button>
        </form>
      </div>

      {loading && <div className="py-12 text-center text-xs text-muted-foreground">正在加载 {server.name}...</div>}

      {!loading && error && (
        <div role="alert" className="flex flex-col items-center justify-center py-12 gap-2 text-destructive text-xs">
          <AlertCircle size={24} />
          <span>{error}</span>
          <button
            type="button"
            onClick={() => (tab === 'search' ? void handleSearch() : void loadTabData(tab))}
            className="px-3 py-1 bg-secondary text-foreground rounded-lg border border-border hover:bg-accent focus-ring"
          >
            重试
          </button>
        </div>
      )}

      {!loading && !error && openTitle && songs !== null && (
        <div>
          <button
            type="button"
            onClick={() => {
              setOpenTitle(null);
              setSongs(null);
            }}
            className="text-xs text-muted-foreground hover:text-foreground mb-3 focus-ring"
          >
            ← 返回
          </button>
          <h2 className="text-sm font-semibold mb-2">{openTitle}</h2>
          {songs.length === 0 ? (
            <p className="text-xs text-muted-foreground py-8 text-center">暂无曲目</p>
          ) : (
            renderSongRows(songs)
          )}
        </div>
      )}

      {!loading && !error && !openTitle && tab === 'search' && (
        searchResults.length === 0 ? (
          <p className="text-xs text-muted-foreground py-12 text-center">未找到匹配的 Subsonic 曲目</p>
        ) : (
          renderSongRows(searchResults)
        )
      )}

      {!loading && !error && !openTitle && tab === 'albums' && (
        albums.length === 0 ? (
          <p className="text-xs text-muted-foreground py-12 text-center">该服务器暂无专辑</p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {albums.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => void openCollection('album', a.id, a.name)}
                className="w-32 text-left group focus-ring"
              >
                <div className="aspect-square rounded-lg bg-muted border border-border overflow-hidden mb-1.5 flex items-center justify-center">
                  {a.coverUrl ? (
                    <img src={a.coverUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                  ) : (
                    <Disc3 size={26} className="text-muted-foreground opacity-40" />
                  )}
                </div>
                <p className="text-xs truncate">{a.name}</p>
                <p className="text-[10px] text-muted-foreground truncate">
                  {a.artist ?? '未知歌手'}
                  {a.year ? ` · ${a.year}` : ''}
                </p>
              </button>
            ))}
          </div>
        )
      )}

      {!loading && !error && !openTitle && tab === 'artists' && (
        artists.length === 0 ? (
          <p className="text-xs text-muted-foreground py-12 text-center">暂无歌手</p>
        ) : (
          <div className="flex flex-col gap-1">
            {artists.map((ar) => (
              <button
                key={ar.id}
                type="button"
                onClick={() => void openCollection('artist', ar.id, ar.name)}
                className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-accent text-left text-xs focus-ring"
              >
                <span className="truncate">{ar.name}</span>
                {typeof ar.albumCount === 'number' && (
                  <span className="text-[10px] text-muted-foreground">{ar.albumCount} 张专辑</span>
                )}
              </button>
            ))}
          </div>
        )
      )}

      {!loading && !error && !openTitle && tab === 'playlists' && (
        playlists.length === 0 ? (
          <p className="text-xs text-muted-foreground py-12 text-center">暂无歌单</p>
        ) : (
          <div className="flex flex-col gap-1">
            {playlists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => void openCollection('playlist', pl.id, pl.name)}
                className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-accent text-left text-xs focus-ring"
              >
                <span className="truncate">{pl.name}</span>
                {typeof pl.songCount === 'number' && (
                  <span className="text-[10px] text-muted-foreground">{pl.songCount} 首</span>
                )}
              </button>
            ))}
          </div>
        )
      )}
    </div>
  );
}
