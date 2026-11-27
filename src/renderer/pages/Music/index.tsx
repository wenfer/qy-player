import { useCallback, useEffect, useState } from 'react';
import { Disc3, Heart, ListMusic, ListPlus, User, AlertTriangle } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import type { MusicAlbumRow, MusicArtistRow, MusicTrackRow } from '../../../shared/types/music';
import ServerMusicBrowser from './ServerMusicBrowser';
import SubsonicMusicBrowser, { type SubsonicServerSummary } from './SubsonicMusicBrowser';
import PosterSkeleton from '../../components/Skeleton/PosterSkeleton';
import { pickMusicLibraries, type MusicLibraryRef, type ServerLibraryGroup } from '../../utils/server-music';
import { formatDuration } from '../../utils/format';

/**
 * 音乐库页（三期 QYP3-008 / QYP3-008a）：专辑 / 歌手 / 全部曲目 / 收藏
 * 四个视图。来源 = 本地/WebDAV 音频（服务器音频查询三期未开放）。
 * 版式：拒绝横向滚动（1280×800 实测约束），网格自动换行。
 * 收藏标记在音轨行上（music_tracks.favorite，migration 008）。
 */

type View = 'albums' | 'artists' | 'all' | 'favorites';

const coverUrl = (trackId: number | null): string | null =>
  trackId ? `qy-file://covers/${trackId}.png` : null;

const fmtDuration = (sec: number | null): string => formatDuration(sec, { forceMinutes: true });

function TrackRow({
  track,
  showTrackNo,
  subtitle,
  onPlay,
  onEnqueueNext,
  onToggleFavorite,
}: {
  track: MusicTrackRow;
  showTrackNo?: boolean;
  subtitle?: string;
  onPlay: () => void;
  onEnqueueNext?: () => void;
  onToggleFavorite: () => void;
}) {
  const favorite = track.favorite === 1;
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-accent transition-colors">
      {showTrackNo && (
        <span className="text-xs text-muted-foreground w-6 text-right">{track.track_no ?? '–'}</span>
      )}
      <button
        type="button"
        onClick={onPlay}
        className="flex items-center flex-1 min-w-0 text-left focus-ring"
      >
        <span className="flex-1 min-w-0">
          <span className="block text-xs leading-tight truncate">{track.title}</span>
          <span className="block text-[10px] leading-tight text-muted-foreground truncate">
            {subtitle ?? ([track.artist, track.album].filter(Boolean).join(' · ') || '未知歌手')}
          </span>
        </span>
      </button>
      <span className="text-[10px] text-muted-foreground flex-shrink-0">{fmtDuration(track.duration)}</span>
      {track.has_lyrics ? <span className="text-[10px] text-muted-foreground flex-shrink-0">词</span> : null}
      {onEnqueueNext && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEnqueueNext();
          }}
          aria-label={`下一首播放 ${track.title}`}
          title="下一首播放"
          className="p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring flex-shrink-0"
        >
          <ListPlus size={13} />
        </button>
      )}
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? '取消收藏' : '收藏此曲'}
        aria-pressed={favorite}
        className="p-1 rounded-lg hover:bg-accent focus-ring flex-shrink-0"
      >
        <Heart size={13} className={favorite ? 'text-primary fill-primary' : 'text-muted-foreground'} />
      </button>
    </div>
  );
}

function AlbumGrid({
  albums,
  onOpen,
}: {
  albums: MusicAlbumRow[];
  onOpen: (albumartist: string, album: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2.5">
      {albums.map((album, i) => (
        <button
          key={`${album.albumartist}-${album.album}-${i}`}
          type="button"
          onClick={() => onOpen(album.albumartist ?? '', album.album ?? '')}
          className="w-28 sm:w-32 text-left group focus-ring"
        >
          <div className="aspect-square rounded-lg bg-muted border border-border overflow-hidden mb-2 flex items-center justify-center">
            {album.cover_track_id ? (
              <img
                src={coverUrl(album.cover_track_id) ?? ''}
                alt=""
                className="w-full h-full object-cover"
                loading="lazy"
              />
            ) : (
              <Disc3 size={28} className="text-muted-foreground opacity-40" />
            )}
          </div>
          <p className="text-xs truncate group-hover:text-foreground">{album.album || '未知专辑'}</p>
          <p className="text-[10px] text-muted-foreground truncate">
            {album.albumartist || '未知歌手'} · {album.track_count} 首
          </p>
        </button>
      ))}
    </div>
  );
}

function EmptyState({ icon, title, hint }: { icon: React.ReactNode; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
      {icon}
      <p className="text-xs mt-3">{title}</p>
      {hint && <p className="text-[11px] mt-1">{hint}</p>}
    </div>
  );
}

/**
 * 加载失败要显式呈现：此前失败只弹 Toast，页面拿 `?? []` 渲染出空网格，
 * 看着像"真的没有音乐"。
 */
function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center py-20 text-center">
      <AlertTriangle size={32} className="text-destructive mb-3 opacity-80" />
      <p className="text-sm mb-1">没能加载音乐库</p>
      <p className="text-[11px] text-muted-foreground mb-4">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
      >
        重试
      </button>
    </div>
  );
}

/** 曲目列表的骨架（曲目行是竖排列表，不能复用海报网格的骨架）。 */
function TrackListSkeleton() {
  return (
    <div className="flex flex-col gap-1" aria-busy="true" aria-label="加载曲目">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-2">
          <div className="w-8 h-8 rounded bg-muted animate-pulse flex-shrink-0" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3 bg-muted rounded animate-pulse w-1/3" />
            <div className="h-2.5 bg-muted rounded animate-pulse w-1/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function MusicPage() {
  const addToast = useToastStore((s) => s.addToast);
  const playQueue = useMusicPlaybackStore((s) => s.playQueue);

  // 默认「全部曲目」：进音乐模式先看到曲目列表，而不是专辑网格（QYP3-045）
  const [view, setView] = useState<View>('all');
  const [albums, setAlbums] = useState<MusicAlbumRow[] | null>(null);
  const [artists, setArtists] = useState<MusicArtistRow[] | null>(null);
  const [artistAlbums, setArtistAlbums] = useState<MusicAlbumRow[] | null>(null);
  const [tracks, setTracks] = useState<MusicTrackRow[] | null>(null);
  const [favorites, setFavorites] = useState<MusicTrackRow[] | null>(null);
  const [openAlbum, setOpenAlbum] = useState<{ albumartist: string; album: string } | null>(null);
  const [albumTracks, setAlbumTracks] = useState<MusicTrackRow[] | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  /** 当前视图的加载失败信息（null = 正常）。 */
  const [loadError, setLoadError] = useState<string | null>(null);
  // 服务器音乐库（QYP3-025）：null = 本地库
  const [serverLibs, setServerLibs] = useState<MusicLibraryRef[]>([]);
  const [activeLib, setActiveLib] = useState<MusicLibraryRef | null>(null);
  // Subsonic / Navidrome（QYP4-020）
  const [subsonicServers, setSubsonicServers] = useState<SubsonicServerSummary[]>([]);
  const [activeSubsonic, setActiveSubsonic] = useState<SubsonicServerSummary | null>(null);
  const [showSubsonicModal, setShowSubsonicModal] = useState(false);
  const [subName, setSubName] = useState('Navidrome');
  const [subUrl, setSubUrl] = useState('');
  const [subUser, setSubUser] = useState('');
  const [subPass, setSubPass] = useState('');
  const [subSaving, setSubSaving] = useState(false);

  const playFromList = useCallback(
    async (list: MusicTrackRow[], trackId: number) => {
      const startIndex = list.findIndex((t) => t.id === trackId);
      if (startIndex === -1) return;
      await playQueue(
        list.map((t) => ({
          trackId: t.id,
          sourceId: t.source_id,
          title: t.title,
          artist: t.artist,
          albumartist: t.albumartist,
          duration: t.duration,
          path: t.path,
          codec: t.codec,
        })),
        startIndex
      );
      // 读实时 state：await 之后直接读 store 最新状态
      const failed = useMusicPlaybackStore.getState().errorMessage;
      if (failed) addToast(failed, 'error');
    },
    [playQueue, addToast]
  );

  /** 收藏切换：乐观更新 + 失败回滚（列表操作统一纪律）。 */
  const toggleFavorite = useCallback(
    async (track: MusicTrackRow) => {
      const next = track.favorite === 1 ? 0 : 1;
      const patch = (list: MusicTrackRow[] | null): MusicTrackRow[] | null =>
        list ? list.map((t) => (t.id === track.id ? { ...t, favorite: next } : t)) : list;
      const prev = { tracks, albumTracks, favorites };
      setTracks(patch(tracks));
      setAlbumTracks(patch(albumTracks));
      setFavorites(
        favorites
          ? next === 1
            ? favorites.some((t) => t.id === track.id)
              ? patch(favorites)
              : [...favorites, { ...track, favorite: next }]
            : favorites.filter((t) => t.id !== track.id)
          : favorites
      );
      try {
        const res = (await window.electronAPI.setMusicFavorite(track.id, next === 1)) as {
          ok?: boolean;
        };
        if (res?.ok === false) throw new Error('收藏失败');
      } catch {
        setTracks(prev.tracks);
        setAlbumTracks(prev.albumTracks);
        setFavorites(prev.favorites);
        addToast('收藏失败，请重试', 'error');
      }
    },
    [tracks, albumTracks, favorites, addToast]
  );

  const loadAlbums = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getMusicAlbums(200)) as {
        ok: boolean;
        data?: { albums: MusicAlbumRow[] };
      };
      setAlbums(res.ok ? res.data?.albums ?? [] : null);
      setLoadError(res.ok ? null : '加载专辑失败');
      if (!res.ok) addToast('加载专辑失败', 'error');
    } catch {
      setAlbums(null);
      setLoadError('加载专辑失败');
      addToast('加载专辑失败', 'error');
    }
  }, [addToast]);

  const loadArtists = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getMusicArtists(200)) as {
        ok: boolean;
        data?: { artists: MusicArtistRow[] };
      };
      setArtists(res.ok ? res.data?.artists ?? [] : null);
      setLoadError(res.ok ? null : '加载歌手失败');
      if (!res.ok) addToast('加载歌手失败', 'error');
    } catch {
      setArtists(null);
      setLoadError('加载歌手失败');
      addToast('加载歌手失败', 'error');
    }
  }, [addToast]);

  const loadArtistAlbums = useCallback(
    async (artist: string): Promise<void> => {
      try {
        const res = (await window.electronAPI.getArtistAlbums(artist)) as {
          ok: boolean;
          data?: { albums: MusicAlbumRow[] };
        };
        setArtistAlbums(res.ok ? res.data?.albums ?? [] : null);
        setLoadError(res.ok ? null : '加载专辑失败');
        if (!res.ok) addToast('加载专辑失败', 'error');
      } catch {
        setArtistAlbums(null);
        setLoadError('加载专辑失败');
        addToast('加载专辑失败', 'error');
      }
    },
    [addToast]
  );

  const loadAllTracks = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getMusicTracks(0, 200)) as {
        ok: boolean;
        data?: { tracks: MusicTrackRow[] };
      };
      setTracks(res.ok ? res.data?.tracks ?? [] : null);
      setLoadError(res.ok ? null : '加载曲目失败');
      if (!res.ok) addToast('加载曲目失败', 'error');
    } catch {
      setTracks(null);
      setLoadError('加载曲目失败');
      addToast('加载曲目失败', 'error');
    }
  }, [addToast]);

  const loadFavorites = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getMusicFavorites(200)) as {
        ok: boolean;
        data?: { tracks: MusicTrackRow[] };
      };
      setFavorites(res.ok ? res.data?.tracks ?? [] : null);
      setLoadError(res.ok ? null : '加载收藏失败');
      if (!res.ok) addToast('加载收藏失败', 'error');
    } catch {
      setFavorites(null);
      setLoadError('加载收藏失败');
      addToast('加载收藏失败', 'error');
    }
  }, [addToast]);

  const openAlbumTracks = useCallback(
    async (albumartist: string, album: string): Promise<void> => {
      try {
        const res = (await window.electronAPI.getAlbumTracks(albumartist, album)) as {
          ok: boolean;
          data?: { tracks: MusicTrackRow[] };
        };
        if (res.ok && res.data) {
          setOpenAlbum({ albumartist, album });
          setAlbumTracks(res.data.tracks);
        } else {
          addToast('加载专辑曲目失败', 'error');
        }
      } catch {
        addToast('加载专辑曲目失败', 'error');
      }
    },
    [addToast]
  );

  const refreshSubsonicServers = useCallback(() => {
    void window.electronAPI
      .listSubsonicServers?.()
      .then((res) => {
        const typed = res as { ok?: boolean; data?: SubsonicServerSummary[] };
        if (typed?.ok && Array.isArray(typed.data)) {
          setSubsonicServers(typed.data.filter((s) => s.enabled));
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    // 服务器音乐库入口（QYP3-025）：未登录/无音乐库的服务器不出现
    void window.electronAPI
      .getLibraries()
      .then((res) => {
        const groups = (res as unknown as ServerLibraryGroup[]) ?? [];
        setServerLibs(pickMusicLibraries(Array.isArray(groups) ? groups : []));
      })
      .catch(() => undefined);
    refreshSubsonicServers();
  }, [refreshSubsonicServers]);

  useEffect(() => {
    if (activeLib || activeSubsonic) return; // 服务器/Subsonic 库由各自组件加载
    if (view === 'albums') void loadAlbums();
    else if (view === 'artists') {
      if (selectedArtist) void loadArtistAlbums(selectedArtist);
      else void loadArtists();
    } else if (view === 'all') void loadAllTracks();
    else void loadFavorites();
  }, [
    view,
    selectedArtist,
    activeLib,
    activeSubsonic,
    loadAlbums,
    loadArtists,
    loadArtistAlbums,
    loadAllTracks,
    loadFavorites,
  ]);

  /** 错误态的「重试」：重跑当前视图那一个加载器。 */
  const reloadCurrent = useCallback(async (): Promise<void> => {
    if (activeLib || activeSubsonic) return;
    if (view === 'albums') await loadAlbums();
    else if (view === 'artists') {
      if (selectedArtist) await loadArtistAlbums(selectedArtist);
      else await loadArtists();
    } else if (view === 'all') await loadAllTracks();
    else await loadFavorites();
  }, [
    activeLib,
    activeSubsonic,
    view,
    selectedArtist,
    loadAlbums,
    loadArtists,
    loadArtistAlbums,
    loadAllTracks,
    loadFavorites,
  ]);

  const tabClass = (active: boolean): string =>
    `px-3 py-1.5 text-xs rounded-lg border transition-colors focus-ring flex items-center gap-1.5 ${
      active ? 'bg-secondary border-border text-foreground' : 'border-border text-muted-foreground hover:bg-accent'
    }`;

  const switchView = (next: View): void => {
    setView(next);
    setOpenAlbum(null);
    setSelectedArtist(null);
  };

  const trackList = (list: MusicTrackRow[], showTrackNo?: boolean, subtitleFor?: (t: MusicTrackRow) => string) => (
    // QYP3-068j：竖窄屏里行距收紧（去掉左侧音符图标、间距与内边距都压小）
    <div className="flex flex-col">
      {list.map((t) => (
        <TrackRow
          key={t.id}
          track={t}
          {...(showTrackNo ? { showTrackNo } : {})}
          {...(subtitleFor ? { subtitle: subtitleFor(t) } : {})}
          onPlay={() => void playFromList(list, t.id)}
          onEnqueueNext={() => {
            useMusicPlaybackStore.getState().enqueueNext({
              trackId: t.id,
              sourceId: t.source_id,
              title: t.title,
              artist: t.artist,
              albumartist: t.albumartist,
              duration: t.duration,
              path: t.path,
              codec: t.codec,
            });
            addToast('已加入下一首播放', 'info');
          }}
          onToggleFavorite={() => void toggleFavorite(t)}
        />
      ))}
    </div>
  );

  return (
    // QYP3-068m：去掉占一整行的大标题（音乐模式顶部工具条已经有「音乐」页签），
    // 右侧内边距比左侧小——窄屏里滚动条也在右边，两侧留一样宽会显得右边空。
    <div className="h-full overflow-y-auto pl-4 pr-2 pt-3 pb-4">
      {/* 标题不再可见，但页面仍需一个 h1 供屏幕阅读器与标题层级（AGENTS.md UI 约定） */}
      <h1 className="sr-only">音乐</h1>

      {/* 来源切换（QYP3-025 / QYP4-020）：本地库 / Jellyfin·Emby / Subsonic (Navidrome) */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {(serverLibs.length > 0 || subsonicServers.length > 0) && (
          <>
            <span className="text-[11px] text-muted-foreground">来源</span>
            <button
              type="button"
              onClick={() => {
                setActiveLib(null);
                setActiveSubsonic(null);
              }}
              className={tabClass(activeLib === null && activeSubsonic === null)}
            >
              本地 / WebDAV
            </button>
          </>
        )}
        {serverLibs.map((lib) => (
          <button
            key={`${lib.serverId}-${lib.viewId}`}
            type="button"
            onClick={() => {
              setActiveSubsonic(null);
              setActiveLib(lib);
            }}
            className={tabClass(
              activeSubsonic === null &&
                activeLib?.serverId === lib.serverId &&
                activeLib?.viewId === lib.viewId
            )}
          >
            {lib.serverName} · {lib.viewName}
          </button>
        ))}
        {subsonicServers.map((srv) => (
          <button
            key={`sub-${srv.id}`}
            type="button"
            onClick={() => {
              setActiveLib(null);
              setActiveSubsonic(srv);
            }}
            className={tabClass(activeSubsonic?.id === srv.id)}
          >
            {srv.name} (Subsonic)
          </button>
        ))}
        <button
          type="button"
          onClick={() => setShowSubsonicModal((v) => !v)}
          className="px-2.5 py-1 text-[11px] rounded-lg border border-dashed border-border text-muted-foreground hover:text-foreground hover:bg-accent focus-ring"
        >
          + Subsonic / Navidrome
        </button>
      </div>

      {showSubsonicModal && (
        <div className="mb-4 p-3 bg-card border border-border rounded-xl space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium">连接 Subsonic / OpenSubsonic (Navidrome)</span>
            <button
              type="button"
              onClick={() => setShowSubsonicModal(false)}
              className="text-muted-foreground hover:text-foreground focus-ring"
            >
              关闭
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              placeholder="名称（如 Navidrome）"
              aria-label="Subsonic 名称"
              className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
            <input
              type="url"
              value={subUrl}
              onChange={(e) => setSubUrl(e.target.value)}
              placeholder="服务器地址（https://music.example.com）"
              aria-label="Subsonic 地址"
              className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
            <input
              type="text"
              value={subUser}
              onChange={(e) => setSubUser(e.target.value)}
              placeholder="用户名"
              aria-label="Subsonic 用户名"
              className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
            <input
              type="password"
              value={subPass}
              onChange={(e) => setSubPass(e.target.value)}
              placeholder="密码（加密存本地 SecretStore）"
              aria-label="Subsonic 密码"
              className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={subSaving}
              onClick={async () => {
                setSubSaving(true);
                try {
                  const testRes = (await window.electronAPI.testSubsonicConnection?.({
                    baseUrl: subUrl,
                    username: subUser,
                    password: subPass,
                  })) as { ok?: boolean; error?: { message: string } };
                  if (!testRes?.ok) {
                    addToast(testRes?.error?.message ?? '连接校验失败', 'error');
                    return;
                  }
                  const saveRes = (await window.electronAPI.saveSubsonicServer?.({
                    name: subName || 'Subsonic',
                    baseUrl: subUrl,
                    username: subUser,
                    password: subPass,
                  })) as { ok?: boolean; data?: SubsonicServerSummary; error?: { message: string } };
                  if (saveRes?.ok && saveRes.data) {
                    addToast('已保存 Subsonic 音乐源', 'success');
                    setSubPass('');
                    setShowSubsonicModal(false);
                    refreshSubsonicServers();
                    setActiveLib(null);
                    setActiveSubsonic(saveRes.data);
                  } else {
                    addToast(saveRes?.error?.message ?? '保存失败', 'error');
                  }
                } finally {
                  setSubSaving(false);
                }
              }}
              className="px-3 py-1 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring disabled:opacity-50"
            >
              测试并保存
            </button>
            {subsonicServers.map((s) => (
              <button
                key={`del-${s.id}`}
                type="button"
                onClick={async () => {
                  await window.electronAPI.removeSubsonicServer?.(s.id);
                  if (activeSubsonic?.id === s.id) setActiveSubsonic(null);
                  refreshSubsonicServers();
                  addToast(`已移除 ${s.name}`, 'info');
                }}
                className="px-2 py-1 text-[11px] text-destructive border border-border rounded-lg hover:bg-accent focus-ring"
              >
                移除 {s.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {activeSubsonic ? (
        <SubsonicMusicBrowser server={activeSubsonic} />
      ) : activeLib ? (
        <ServerMusicBrowser library={activeLib} />
      ) : (
      <>
      {/* 视图切换 */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <button type="button" onClick={() => switchView('all')} className={tabClass(view === 'all')}>
          <ListMusic size={14} /> 全部曲目
        </button>
        <button type="button" onClick={() => switchView('albums')} className={tabClass(view === 'albums')}>
          <Disc3 size={14} /> 专辑
        </button>
        <button type="button" onClick={() => switchView('artists')} className={tabClass(view === 'artists')}>
          <User size={14} /> 歌手
        </button>
        <button type="button" onClick={() => switchView('favorites')} className={tabClass(view === 'favorites')}>
          <Heart size={14} /> 收藏
        </button>
      </div>

      {loadError ? (
        <LoadError message={loadError} onRetry={() => void reloadCurrent()} />
      ) : openAlbum ? (
        /* 专辑详情（曲目列表） */
        <div>
          <button
            type="button"
            onClick={() => setOpenAlbum(null)}
            className="text-xs text-muted-foreground hover:text-foreground mb-4 focus-ring"
          >
            ← 返回{selectedArtist ? '歌手' : '专辑'}
          </button>
          <h2 className="text-base font-semibold mb-1 text-foreground">{openAlbum.album || '未知专辑'}</h2>
          <p className="text-[11px] text-muted-foreground mb-4">
            {openAlbum.albumartist || '未知歌手'} · {albumTracks?.length ?? 0} 首
          </p>
          {trackList(albumTracks ?? [], true, (t) =>
            t.artist && t.artist !== openAlbum.albumartist ? t.artist : ''
          )}
        </div>
      ) : view === 'albums' ? (
        albums && albums.length === 0 ? (
          <EmptyState
            icon={<Disc3 size={32} className="opacity-40" />}
            title="没有音乐"
            hint="在媒体库页添加音乐目录后扫描"
          />
        ) : albums === null ? (
          <PosterSkeleton count={10} />
        ) : (
          <AlbumGrid albums={albums} onOpen={(a, b) => void openAlbumTracks(a, b)} />
        )
      ) : view === 'artists' && selectedArtist ? (
        <div>
          <button
            type="button"
            onClick={() => setSelectedArtist(null)}
            className="text-xs text-muted-foreground hover:text-foreground mb-4 focus-ring"
          >
            ← 返回歌手
          </button>
          <h2 className="text-base font-semibold mb-4 text-foreground">{selectedArtist || '未知歌手'}</h2>
          {artistAlbums === null ? (
            <PosterSkeleton count={6} />
          ) : artistAlbums.length === 0 ? (
            <EmptyState icon={<Disc3 size={32} className="opacity-40" />} title="该歌手没有专辑" />
          ) : (
            <AlbumGrid albums={artistAlbums} onOpen={(a, b) => void openAlbumTracks(a, b)} />
          )}
        </div>
      ) : view === 'artists' ? (
        artists && artists.length === 0 ? (
          <EmptyState
            icon={<User size={32} className="opacity-40" />}
            title="没有歌手"
            hint="在媒体库页添加音乐目录后扫描"
          />
        ) : (
          <div className="flex flex-wrap gap-2.5">
            {(artists ?? []).map((artist, i) => (
              <button
                key={`${artist.albumartist}-${i}`}
                type="button"
                onClick={() => setSelectedArtist(artist.albumartist ?? '')}
                className="w-28 sm:w-32 text-left group focus-ring"
              >
                <div className="aspect-square rounded-full bg-muted border border-border overflow-hidden mb-2 flex items-center justify-center">
                  {artist.cover_track_id ? (
                    <img
                      src={coverUrl(artist.cover_track_id) ?? ''}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <User size={28} className="text-muted-foreground opacity-40" />
                  )}
                </div>
                <p className="text-xs truncate group-hover:text-foreground">
                  {artist.albumartist || '未知歌手'}
                </p>
                <p className="text-[10px] text-muted-foreground truncate">
                  {artist.album_count} 张专辑 · {artist.track_count} 首
                </p>
              </button>
            ))}
          </div>
        )
      ) : view === 'all' ? (
        tracks === null ? (
          <TrackListSkeleton />
        ) : tracks.length === 0 ? (
          <EmptyState icon={<ListMusic size={32} className="opacity-40" />} title="没有曲目" />
        ) : (
          trackList(tracks)
        )
      ) : favorites === null ? (
        <TrackListSkeleton />
      ) : favorites.length === 0 ? (
        <EmptyState
          icon={<Heart size={32} className="opacity-40" />}
          title="还没有收藏"
          hint="在曲目列表点爱心即可收藏"
        />
      ) : (
        trackList(favorites)
      )}
      </>
      )}
    </div>
  );
}
