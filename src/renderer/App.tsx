import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Suspense, lazy } from 'react';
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
const RemoteBrowser = lazy(() => import('./pages/RemoteBrowser'));
import Navigation from './components/Navigation';
import TitleBar, { WindowResizeHandles } from './components/TitleBar';
import MusicMiniBar from './components/MusicMiniBar';
import CompactPlayer from './components/CompactPlayer';
import MusicToolbar from './components/MusicToolbar';
import ToastContainer from './components/Toast';
import StartingPlaybackHUD from './components/StartingPlaybackHUD';
import GlobalSearchModal from './components/GlobalSearchModal';
import AudioOnlyBanner from './components/AudioOnlyBanner';
import ShortcutCheatsheetModal from './components/ShortcutCheatsheetModal';
import LicenseModal from './components/LicenseModal';
import ErrorBoundary from './components/ErrorBoundary';
import { AppRuntimeHosts, AutoNextHost } from './components/AppRuntimeHosts';
import { useAppModeStore } from './stores/app-mode-store';
import { useCompactModeStore } from './stores/compact-mode-store';
import { useMusicPlaybackStore } from './stores/music-playback-store';

export { CompactModeHost } from './components/AppRuntimeHosts';

/**
 * 桌面歌词窗口（ADR-0008）复用同一个 renderer 打包产物，但独立成一个
 * BrowserWindow：不带导航栏/播放器外壳，只渲染歌词。
 */
function Shell() {
  const compact = useCompactModeStore((s) => s.compact);
  const mode = useAppModeStore((s) => s.mode);
  const musicSession = useMusicPlaybackStore((s) => s.engine !== null || s.restored);
  const isDeskLyrics = window.location.hash.includes('/desk-lyrics');
  if (isDeskLyrics) {
    return (
      <Suspense fallback={null}>
        <DeskLyrics />
      </Suspense>
    );
  }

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
      <WindowResizeHandles />
    </div>
  );
}

function App() {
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
        <AppRuntimeHosts />
        <Shell />
      </HashRouter>
    </ErrorBoundary>
  );
}

export default App;
