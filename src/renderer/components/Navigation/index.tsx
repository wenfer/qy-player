import { useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import {
  Home, FolderOpen, Library, Settings, History, Download,
  Music, ListMusic, Clapperboard,
} from 'lucide-react';
import { useAppModeStore, MODE_HOME, type AppMode } from '../../stores/app-mode-store';
import { formatAppDisplayVersion } from '../../../shared/app-version';
import { useLicenseStore } from '../../stores/license-store';
import SourceSwitcher from '../SourceSwitcher';

interface NavItem {
  path: string;
  label: string;
  icon: typeof Home;
}

/** 视频模式导航（QYP3-040）：影视域页面 + 视频侧媒体源/设置。 */
const VIDEO_NAV: NavItem[] = [
  { path: '/', label: '首页', icon: Home },
  { path: '/local', label: '本地', icon: FolderOpen },
  { path: '/downloads', label: '下载中心', icon: Download },
  { path: '/history', label: '历史', icon: History },
  { path: '/media-sources', label: '媒体源', icon: Library },
  { path: '/settings', label: '设置', icon: Settings },
];

/** 音乐模式导航（QYP3-040）：音乐域页面 + 音乐侧媒体源/设置。 */
const MUSIC_NAV: NavItem[] = [
  { path: '/music', label: '音乐', icon: Music },
  { path: '/playlists', label: '歌单', icon: ListMusic },
  { path: '/music-sources', label: '媒体源', icon: Library },
  { path: '/settings', label: '设置', icon: Settings },
];

const NAV_BY_MODE: Record<AppMode, NavItem[]> = { video: VIDEO_NAV, music: MUSIC_NAV };

/** 窗口标题随页面内容变化（GNOME 任务栏可辨识当前所在页面）。
 *  音乐模式没有侧栏（QYP3-068i），标题维护由 MusicToolbar 复用这个函数。 */
export function pageTitleFor(pathname: string): string {
  if (pathname.startsWith('/detail/')) return '详情';
  if (pathname.startsWith('/media-sources') || pathname.startsWith('/music-sources')) return '媒体源';
  if (pathname.startsWith('/library/') || pathname.startsWith('/browse/')) return '媒体库';
  // 精确匹配优先，其次最长前缀（/music-sources 不能被 /music 前缀抢走）
  const all = [...VIDEO_NAV, ...MUSIC_NAV];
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
  const mode = useAppModeStore((s) => s.mode);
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

  const handleModeChange = (next: AppMode): void => {
    if (next === mode) return;
    setMode(next);
    // 总是跳到该模式的默认页（QYP3-040）：离开另一模式的页面是切换语义
    // 的一部分，无需额外的路由守卫
    navigate(MODE_HOME[next]);
  };

  // 音乐模式是竖窄屏（QYP3-044）：侧栏收成图标轨，把宽度让给内容
  const rail = mode === 'music';

  return (
    <nav
      className={`fixed left-0 top-9 bottom-0 ${
        rail ? 'w-14' : 'w-48'
      } apple-glass-sidebar flex flex-col z-40 transition-colors select-none`}
      aria-label="主导航"
    >
      {/* 媒体源一级直达切换器（左上角显眼位置，点击即开毛玻璃菜单） */}
      {!rail && (
        <div className="px-2.5 pt-2.5 pb-1">
          <SourceSwitcher />
        </div>
      )}

      {/* Nav Items（按当前模式切换，QYP3-040，苹果风格视觉） */}
      <div className={`flex-1 py-2 space-y-0.5 ${rail ? 'px-2' : 'px-2'}`}>
        {NAV_BY_MODE[mode].map((item) => {
          const isActive = location.pathname === item.path;
          const Icon = item.icon;
          return (
            <button
              key={item.path}
              onClick={() => navigate(item.path)}
              className={`w-full flex items-center ${
                rail ? 'justify-center px-0 py-2' : 'gap-2.5 px-2.5 py-1.5'
              } rounded-lg text-xs font-medium transition-colors duration-150 focus-ring ${
                isActive
                  ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground hover:bg-accent border border-transparent'
              }`}
              aria-current={isActive ? 'page' : undefined}
              // 图标轨没有可见文字，必须给无障碍名称（title 兜住鼠标提示）
              aria-label={rail ? item.label : undefined}
              title={rail ? item.label : undefined}
            >
              <Icon size={15} strokeWidth={isActive ? 2.4 : 1.8} />
              {!rail && <span>{item.label}</span>}
            </button>
          );
        })}
      </div>

      {/* 模式入口（QYP3-041）：影视是主场景，音乐属于可选功能——苹果风格弱化胶囊 */}
      <div className={rail ? 'px-2 pb-2' : 'px-2 pb-1.5'}>
        <button
          type="button"
          onClick={() => handleModeChange(mode === 'video' ? 'music' : 'video')}
          className={`w-full flex items-center ${
            rail ? 'justify-center px-0 py-2' : 'gap-2 px-2.5 py-1.5'
          } rounded-lg text-xs text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-ring border border-border`}
          aria-label={mode === 'video' ? '音乐模式' : '返回影视'}
          title={mode === 'video' ? '音乐模式' : '返回影视'}
        >
          {mode === 'video' ? <Music size={rail ? 15 : 13} /> : <Clapperboard size={rail ? 15 : 13} />}
          {!rail && (mode === 'video' ? '音乐模式' : '返回影视')}
        </button>
      </div>

      {/* Footer */}
      <div className={`${rail ? 'px-1 text-center' : 'px-3 flex items-center justify-between'} py-2 border-t border-border`}>
        <p className="text-[10px] text-muted-foreground/70">{appVersion ? `v${appVersion}` : ''}</p>
        {!rail && (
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
        )}
      </div>
    </nav>
  );
}
