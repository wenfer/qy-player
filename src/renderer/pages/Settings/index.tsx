import { useState } from 'react';
import { HardDrive, Keyboard, Music, Palette, SlidersHorizontal } from 'lucide-react';
import PlaybackSettings from './PlaybackSettings';
import LibraryAppearanceSettings from './LibraryAppearanceSettings';
import StorageAboutSettings from './StorageAboutSettings';
import MusicSettings from './MusicSettings';
import { ShortcutsContent } from '../Shortcuts';
import { useAppModeStore, type AppMode } from '../../stores/app-mode-store';

/**
 * 设置页：视频模式重构为 4 大分区（QYP4-011：播放与音画 / 片库与外观 / 快捷键 / 存储与关于），
 * 音乐模式保留独立配置域（音乐 / 快捷键）。
 */

type Tab = 'playback' | 'library' | 'music' | 'shortcuts' | 'storage';

const TABS_BY_MODE: Record<AppMode, Array<{ id: Tab; label: string; icon: typeof SlidersHorizontal }>> = {
  video: [
    { id: 'playback', label: '播放与音画', icon: SlidersHorizontal },
    { id: 'library', label: '片库与外观', icon: Palette },
    { id: 'shortcuts', label: '快捷键', icon: Keyboard },
    { id: 'storage', label: '存储与关于', icon: HardDrive },
  ],
  music: [
    { id: 'music', label: '音乐', icon: Music },
    { id: 'shortcuts', label: '快捷键', icon: Keyboard },
  ],
};

const HINT_BY_MODE: Record<AppMode, string> = {
  video: '播放、外观与存储偏好；媒体库请在「媒体源」页管理。',
  music: '音乐播放、在线音源（洛雪脚本）与外观偏好；本地与服务器曲库请在「媒体源」页管理。',
};

export default function Settings() {
  // 设置页仅保留软件配置（U-002：媒体服务器与媒体来源在「媒体库」页管理）。
  const mode = useAppModeStore((s) => s.mode);
  const isVideo = mode === 'video';
  const tabs = TABS_BY_MODE[mode];
  const [tab, setTab] = useState<Tab>(tabs[0].id);
  // 模式切换时页签重置为新模式的第一项（render 阶段状态调整；key 挂在
  // 自己返回的元素上重置不了自身 state）
  const [renderedMode, setRenderedMode] = useState(mode);
  if (renderedMode !== mode) {
    setRenderedMode(mode);
    setTab(tabs[0].id);
  }
  const activeTab = tabs.some((t) => t.id === tab) ? tab : tabs[0].id;

  return (
    <div className={isVideo ? 'max-w-5xl mx-auto px-6 py-6 lg:px-8 lg:py-7' : 'max-w-2xl mx-auto px-4 py-5'}>
      <h1 className="text-2xl font-bold tracking-tight mb-1.5">设置</h1>
      <p className="text-xs text-muted-foreground mb-6">{HINT_BY_MODE[mode]}</p>

      <div className={isVideo ? 'flex flex-col lg:flex-row lg:items-start gap-5 lg:gap-8' : 'flex flex-col gap-5'}>
        <div
          role="tablist"
          aria-label="设置分类"
          className={
            isVideo
              ? 'flex flex-wrap lg:flex-col gap-1 lg:w-52 lg:shrink-0 lg:sticky lg:top-6 p-1 lg:p-0 rounded-xl lg:rounded-none bg-secondary/60 lg:bg-transparent border border-border lg:border-0'
              : 'inline-flex flex-wrap gap-1 p-1 rounded-xl bg-secondary/60 border border-border self-start'
          }
        >
          {tabs.map((item) => {
            const active = activeTab === item.id;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`settings-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`settings-panel-${item.id}`}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors focus-ring ${
                  isVideo ? 'lg:w-full lg:px-3 lg:py-2 lg:justify-start' : ''
                } ${
                  active
                    ? 'bg-background lg:bg-secondary text-foreground shadow-xs lg:shadow-none border-border/80'
                    : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/60'
                }`}
              >
                <Icon size={15} className="shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`settings-panel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
          className={isVideo ? 'flex-1 min-w-0' : 'min-w-0'}
        >
          {activeTab === 'playback' && <PlaybackSettings />}
          {activeTab === 'library' && <LibraryAppearanceSettings />}
          {activeTab === 'music' && <MusicSettings />}
          {activeTab === 'shortcuts' && <ShortcutsContent />}
          {activeTab === 'storage' && <StorageAboutSettings />}
        </div>
      </div>
    </div>
  );
}
