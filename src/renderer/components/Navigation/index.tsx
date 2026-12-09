import { useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import {
  Home,
  FolderOpen,
  Library,
  Settings,
  History,
  Download,
  Music,
} from 'lucide-react';
import { useAppModeStore, MODE_HOME } from '../../stores/app-mode-store';
import { formatAppDisplayVersion } from '../../../shared/app-version';
import { useLicenseStore } from '../../stores/license-store';
import SourceSwitcher from '../SourceSwitcher';

interface NavItem {
  path: string;
  label: string;
  icon: typeof Home;
}

/** 视频模式导航（QYP3-040）：音乐模式使用顶部工具条（MusicToolbar），不再挂载侧栏。 */
const VIDEO_NAV: NavItem[] = [
  { path: '/', label: '首页', icon: Home },
  { path: '/local', label: '本地', icon: FolderOpen },
  { path: '/downloads', label: '下载中心', icon: Download },
  { path: '/history', label: '历史', icon: History },
  { path: '/media-sources', label: '媒体源', icon: Library },
  { path: '/settings', label: '设置', icon: Settings },
];

const EXTRA_PAGE_TITLES: Array<{ path: string; label: string }> = [
  { path: '/music', label: '音乐' },
  { path: '/playlists', label: '歌单' },
  { path: '/music-sources', label: '媒体源' },
];

/**
 * 窗口标题随页面内容变化（GNOME 任务栏可辨识当前所在页面）。
 * 音乐模式没有侧栏（QYP3-068i），标题维护由 MusicToolbar 复用这个函数。
 */
export function pageTitleFor(pathname: string): string {
  if (pathname.startsWith('/detail/')) return '详情';
  if (pathname.startsWith('/media-sources') || pathname.startsWith('/music-sources')) return '媒体源';
  if (pathname.startsWith('/library/') || pathname.startsWith('/browse/') || pathname.startsWith('/remote/')) {
    return '媒体库';
  }
  const all = [...VIDEO_NAV.map(({ path, label }) => ({ path, label })), ...EXTRA_PAGE_TITLES];
  const exact = all.find((item) => item.path === pathname);
  if (exact) return exact.label;
  const hit = all
    .filter((item) => item.path !== '/' && pathname.startsWith(item.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return hit?.label ?? '首页';
}

export default function Navigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const setMode = useAppModeStore((s) => s.setMode);
  const isPro = useLicenseStore((s) => s.status.isPro);
  const openLicenseModal = useLicenseStore((s) => s.openModal);

  useEffect(() => {
    const page = pageTitleFor(location.pathname);
    document.title = page === '首页' ? 'QY Player' : `${page} · QY Player`;
  }, [location.pathname]);

  const [appVersion, setAppVersion] = useState('');
  useEffect(() => {
    (async () => {
      try {
        const res = (await window.electronAPI.getAppVersion()) as { ok: boolean; data?: { version: string } };
        setAppVersion(res.ok && res.data?.version ? formatAppDisplayVersion(res.data.version) : '');
      } catch {
        // 版本号仅展示用
      }
    })();
  }, []);

  const handleEnterMusicMode = (): void => {
    setMode('music');
    navigate(MODE_HOME.music);
  };

  return (
    <nav
      className="fixed left-0 top-9 bottom-0 w-48 apple-glass-sidebar flex flex-col z-40 transition-colors select-none"
      aria-label="主导航"
    >
      <div className="px-2.5 pt-2.5 pb-1">
        <SourceSwitcher />
      </div>

      <div className="flex-1 py-2 space-y-0.5 px-2">
        {VIDEO_NAV.map((item) => {
          const isActive = location.pathname === item.path;
          const Icon = item.icon;
          return (
            <button
              key={item.path}
              onClick={() => navigate(item.path)}
              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 focus-ring ${
                isActive
                  ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent'
              }`}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon size={15} strokeWidth={isActive ? 2.4 : 1.8} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      <div className="px-2 pb-1.5">
        <button
          type="button"
          onClick={handleEnterMusicMode}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-ring border border-border"
          aria-label="音乐模式"
          title="音乐模式"
        >
          <Music size={13} />
          音乐模式
        </button>
      </div>

      <div className="px-3 flex items-center justify-between py-2 border-t border-border">
        <p className="text-[10px] text-muted-foreground/70">{appVersion ? `v${appVersion}` : ''}</p>
        <button
          type="button"
          onClick={() => openLicenseModal()}
          className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors focus-ring ${
            isPro
              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25'
              : 'bg-secondary text-muted-foreground hover:text-foreground hover:bg-accent'
          }`}
        >
          {isPro ? 'Pro' : '免费版'}
        </button>
      </div>
    </nav>
  );
}
