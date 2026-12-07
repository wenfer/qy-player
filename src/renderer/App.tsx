import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Suspense, lazy, useEffect, useRef } from 'react';
import Home from './pages/Home';
const Detail = lazy(() => import('./pages/Detail'));
const Settings = lazy(() => import('./pages/Settings'));
const MediaSources = lazy(() => import('./pages/MediaSources'));
const MediaSourcesPage = lazy(() => import('./pages/MediaSources/MediaSourcesPage'));
const DownloadsPage = lazy(() => import('./pages/Downloads'));
const Local = lazy(() => import('./pages/Local'));
const MusicPage = lazy(() => import('./pages/Music'));
const PlaylistsPage = lazy(() => import('./pages/Playlists'));
const LibraryBrowse = lazy(() => import('./pages/LibraryBrowse'));
const History = lazy(() => import('./pages/History'));
const DeskLyrics = lazy(() => import('./pages/DeskLyrics'));
import Navigation from './components/Navigation';
import TitleBar, { WindowResizeHandles } from './components/TitleBar';
import MusicMiniBar from './components/MusicMiniBar';
import CompactPlayer from './components/CompactPlayer';
import MusicToolbar from './components/MusicToolbar';
import ToastContainer from './components/Toast';
import StartingPlaybackHUD from './components/StartingPlaybackHUD';
import WindowProfileHost from './components/WindowProfileHost';
import EpisodeShortcutHost from './components/EpisodeShortcutHost';
import GlobalSearchModal from './components/GlobalSearchModal';
import AudioOnlyBanner from './components/AudioOnlyBanner';
import ShortcutCheatsheetModal from './components/ShortcutCheatsheetModal';
const RemoteBrowser = lazy(() => import('./pages/RemoteBrowser'));
import { useAppModeStore } from './stores/app-mode-store';
import NextEpisodeCountdown from './components/NextEpisodeCountdown';
import { useSleepTimerStore } from './stores/sleep-timer-store';
import { useCompactModeStore } from './stores/compact-mode-store';
import { usePlayerStore } from './stores/player-store';
import { attachMusicMpvBridge, useMusicPlaybackStore } from './stores/music-playback-store';
import { MediaSessionHost } from './player/media-session-bridge';
import { playEpisodeChoice } from './utils/play-episode';
import type { NextEpisodeChoice } from './stores/auto-next-store';
import { useResourceStore } from './stores/resource-store';
import { useThemeStore } from './stores/theme-store';
import { useLicenseStore } from './stores/license-store';
import { useToastStore } from './stores/toast-store';
import LicenseModal from './components/LicenseModal';
import ErrorBoundary from './components/ErrorBoundary';

/**
 * Auto-next host (QYP2-035): the countdown overlay lives app-wide; firing
 * goes through the same resolvePlayback + loadFile path as manual play,
 * with explicit 0 (下一集从 0 开始, §12.2/§12.3).
 */
function AutoNextHost() {
  // 播下一集的实现与手动切集共用（QYP3-068q）：见 utils/play-episode
  const handlePlayNext = (choice: NextEpisodeChoice) => {
    void playEpisodeChoice(choice);
  };
  return <NextEpisodeCountdown onPlayNext={handlePlayNext} />;
}

/**
 * 睡眠定时宿主（P2）：权威状态在主进程，这里只负责在应用启动时同步一次
 * 并挂上「到点」事件桥（音乐/视频通用，不依赖任何页面是否打开）。
 */
function SleepTimerHost() {
  const init = useSleepTimerStore((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);
  return null;
}

/**
 * 精简模式宿主（QYP3-035）：手动进入由按钮触发；这里负责「播放音频时自动进入」
 * （设置项 `playback.autoCompact`）与「音乐会话结束后自动还原」。
 *
 * QYP3-051：精简态可以跨重启恢复（主进程按记忆把窗口开成浮窗，回填后
 * `compact` 直接是 true 而 `engine` 还是 null）。所以还原条件必须是
 * **会话真正结束**（engine 由非 null → null），不能写成 `compact && engine === null`
 * ——那会在冷启动的第一帧就把恢复出来的浮窗撤销掉。两个副作用因此合并成一个
 * effect：分开写的话"进入"那个会先把 `prevEngine` 写成新值，退出判断就失效了。
 */
export function CompactModeHost() {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const prevEngine = useRef<string | null>(null);

  useEffect(() => {
    const was = prevEngine.current;
    prevEngine.current = engine;

    // 会话刚开始（null → 有引擎）：按设置自动进入精简模式
    if (engine && !was) {
      if (useCompactModeStore.getState().compact) return;
      void Promise.resolve(window.electronAPI.getSettings?.('playback.autoCompact'))
        .then((v) => {
          // GET 直接返回解码后的值（不包 {ok,data}）——读 `?.data` 的话这个
          // 开关永远不会生效（QYP3-068v 修）
          if (v === true || v === 'true') useCompactModeStore.getState().enter();
        })
        .catch(() => undefined);
      return;
    }

    // 会话结束（或视频接管 mpv）：自动还原，别把用户困在空的小窗里
    if (!engine && was && useCompactModeStore.getState().compact) {
      useCompactModeStore.getState().exit();
    }
  }, [engine]);

  return null;
}

/**
 * 当前播放的音乐宿主（QYP3-053）：启动时读回上次的曲目与进度，把播放条
 * 恢复出来（不自动出声，点播放才继续）。
 *
 * 挂在 `Shell` **之外**：精简浮窗里渲染的是 `CompactPlayer`，音乐条的宿主
 * 若放在 `MusicMiniBar` 里就永远不跑。恢复态**不算音乐会话**（engine 仍为
 * null），所以不会误触自动精简，也不会抢走全局媒体键。
 *
 * 顺带把 mpv 桥也挂上（幂等，与 `MusicMiniBar` 里那次重复调用无害）：浮窗
 * 分支不渲染音乐条，而 QYP3-051 起冷启动就可能直接是浮窗——那种情况下没有
 * 这个桥，mpv 引擎的曲目进度就永远不更新（内置引擎不受影响）。
 */
function NowPlayingHost() {
  const init = useMusicPlaybackStore((s) => s.initNowPlaying);
  useEffect(() => {
    attachMusicMpvBridge();
    void init();
  }, [init]);
  return null;
}

/**
 * 音乐会话按模式收尾（QYP3-068p）：回到影视模式就**结束**音乐会话——停引擎、
 * 清恢复态、作废落盘的待播记录，播放条随之消失（此前是跨模式保留，影视界面
 * 上会一直挂着一条音乐条）。
 *
 * 依赖里带上 `hasSession` 而不是只看 mode：冷启动时 mode 已经是 video，恢复
 * 出来的待播条目是异步到达的（主进程在 GET_NOW_PLAYING 里已按记忆的模式挡过
 * 一道，这里再兜一次）。
 */
function MusicSessionModeHost() {
  const mode = useAppModeStore((s) => s.mode);
  const hasSession = useMusicPlaybackStore((s) => s.engine !== null || s.restored);
  useEffect(() => {
    if (mode === 'video' && hasSession) useMusicPlaybackStore.getState().endSession();
  }, [mode, hasSession]);
  return null;
}

/**
 * 桌面歌词窗口（ADR-0008）复用同一个 renderer 打包产物，但独立成一个
 * BrowserWindow：不带导航栏/播放器外壳，只渲染歌词。
 */
function Shell() {
  const compact = useCompactModeStore((s) => s.compact);
  // 音乐模式侧栏收成图标轨（QYP3-044），内容区的左边距跟着变
  const mode = useAppModeStore((s) => s.mode);
  // 音乐模式下播放条停靠窗口底部（QYP3-045），内容区留出它的高度。
  // QYP3-053：恢复态（上次的音乐，未起播）同样要占位，否则重启后内容区
  // 会盖住恢复出来的播放条。
  const musicSession = useMusicPlaybackStore((s) => s.engine !== null || s.restored);
  const isDeskLyrics = window.location.hash.includes('/desk-lyrics');
  if (isDeskLyrics) {
    return (
      <Suspense fallback={null}>
        <DeskLyrics />
      </Suspense>
    );
  }

  // 精简模式（QYP3-035）：整个窗口只渲染浮窗界面（无边框后仍需一条自绘
  // 标题栏来拖动/还原，QYP3-042）
  if (compact) {
    return (
      <div className="h-screen flex flex-col bg-background text-foreground">
        <TitleBar compact />
        <div className="flex-1 min-h-0">
          <CompactPlayer />
        </div>
        <ToastContainer />
      <StartingPlaybackHUD />
      </div>
    );
  }

  return (
    <div className="h-screen apple-ambient-backdrop text-foreground flex flex-col selection:bg-primary/30">
      <TitleBar />
      {/* 音乐模式没有侧栏（QYP3-068i）：竖窄屏的宽度全部让给内容，必要的
          导航/入口收进这条 32px 的顶部工具条 */}
      {mode === 'music' && <MusicToolbar />}
      <div className="flex-1 min-h-0 flex">
        {mode === 'video' && <Navigation />}
        <main
          className={`flex-1 min-h-0 overflow-y-auto ${
            mode === 'video' ? 'ml-48' : ''
          } ${mode === 'music' && musicSession ? 'pb-40' : ''}`}
        >
          {mode === 'video' && <AudioOnlyBanner />}
          <ErrorBoundary scope="page">
            <Suspense fallback={<div className="flex items-center justify-center py-20 text-xs text-muted-foreground">加载中...</div>}>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/detail/:type/:serverId/:id" element={<Detail />} />
                <Route path="/library/:serverId/:viewId" element={<LibraryBrowse />} />
                <Route path="/browse/:sourceId" element={<LibraryBrowse />} />
                <Route path="/browse/:sourceId/item/:itemId" element={<LibraryBrowse />} />
                <Route path="/remote/:provider/:sourceId" element={<RemoteBrowser />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/media-sources" element={<MediaSources />} />
                {/* 音乐模式媒体库（QYP3-040/041）：只显示音乐来源 */}
                <Route path="/music-sources" element={<MediaSourcesPage mode="music" />} />
                <Route path="/search" element={<Navigate to="/" replace />} />
                <Route path="/local" element={<Local />} />
                <Route path="/downloads" element={<DownloadsPage />} />
                <Route path="/music" element={<MusicPage />} />
                <Route path="/playlists" element={<PlaylistsPage />} />
                <Route path="/history" element={<History />} />
                <Route path="/shortcuts" element={<Navigate to="/settings" replace />} />
                <Route path="/desk-lyrics" element={<DeskLyrics />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <MusicMiniBar />
      <GlobalSearchModal />
      <LicenseModal />
      <ShortcutCheatsheetModal />
      <ToastContainer />
      <StartingPlaybackHUD />
      <AutoNextHost />
      {/* 无边框窗口的缩放热区（QYP3-042） */}
      <WindowResizeHandles />
    </div>
  );
}

/**
 * 资源保护宿主（QYP3-036）：订阅主进程的系统压力采样并读回「性能保护」开关，
 * 供可视化按压力降帧。与页面无关，始终挂载。
 */
function ResourceHost() {
  useEffect(() => {
    useResourceStore.getState().init();
  }, []);
  return null;
}

/**
 * 外观主题宿主（QYP4-001b）：读回 ui.theme 与系统深浅色并订阅系统主题变更。
 */
function ThemeHost() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void useThemeStore.getState().init().then((off) => {
      if (active) cleanup = off;
      else off();
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);
  return null;
}

function LicenseHost() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void useLicenseStore.getState().init().then((off) => {
      if (active) cleanup = off;
      else off();
    });
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);
  return null;
}

/**
 * 同步 mpv 播放进度与播放状态到 usePlayerStore（供详情页“服务端转码播放”读取当前进度）。
 */
function PlayerStateHost() {
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onPlayerStateChange?.((state: unknown) => {
      const s = state as Record<string, unknown>;
      const store = usePlayerStore.getState();
      if (typeof s.currentTime === 'number') store.setCurrentTime(s.currentTime);
      if (typeof s.isPlaying === 'boolean') store.setPlaying(s.isPlaying);
      if (typeof s.eof === 'boolean' && s.eof) store.setPlaying(false);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);
  return null;
}

function MusicCommandHost() {
  useEffect(() => {
    const off = window.electronAPI.onMusicCommand?.((command: string) => {
      const s = useMusicPlaybackStore.getState();
      if (command === 'toggle') {
        if (s.engine) {
          if (s.isPlaying) s.pause();
          else s.resume();
        } else if (s.restored) {
          void s.resumeRestored();
        }
      } else if (command === 'next') {
        void s.next();
      } else if (command === 'prev') {
        void s.prev();
      } else if (command === 'favorite') {
        if (!s.current || s.current.id <= 0) return;
        const trackId = s.current.id;
        void (async () => {
          try {
            const favRes = (await window.electronAPI.getMusicFavorites(200)) as {
              ok?: boolean;
              data?: { tracks?: Array<{ id: number }> };
            };
            const currentlyFav = (favRes?.data?.tracks ?? []).some((t) => t.id === trackId);
            const nextFav = !currentlyFav;
            const res = (await window.electronAPI.setMusicFavorite(trackId, nextFav)) as {
              ok?: boolean;
            };
            if (res?.ok === false) throw new Error('failed');
            window.dispatchEvent(
              new CustomEvent('qy:music-favorite-changed', {
                detail: { trackId, isFavorite: nextFav },
              })
            );
            useToastStore.getState().addToast(nextFav ? '已收藏' : '已取消收藏', 'success');
          } catch {
            useToastStore.getState().addToast('收藏失败，请重试', 'error');
          }
        })();
      }
    });
    return () => {
      if (typeof off === 'function') off();
    };
  }, []);
  return null;
}

function App() {
  // 桌面歌词独立透明窗口无需挂载主窗口 Hosts（避免启动多余监听与状态请求）
  if (window.location.hash.includes('/desk-lyrics')) {
    return (
      <ErrorBoundary scope="app">
        <Suspense fallback={null}>
          <DeskLyrics />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary scope="app">
      <HashRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true } as object}
      >
        <CompactModeHost />
        <WindowProfileHost />
        <ResourceHost />
        <ThemeHost />
        <LicenseHost />
        <PlayerStateHost />
        <NowPlayingHost />
        <SleepTimerHost />
        <MediaSessionHost />
        <MusicSessionModeHost />
        <EpisodeShortcutHost />
        <MusicCommandHost />
        <Shell />
      </HashRouter>
    </ErrorBoundary>
  );
}

export default App;
