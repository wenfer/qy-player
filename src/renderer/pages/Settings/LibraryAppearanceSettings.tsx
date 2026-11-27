import { useCallback, useEffect, useState } from 'react';
import { readSetting } from '../../utils/read-setting';
import { useToastStore } from '../../stores/toast-store';
import ThemeSettings from './ThemeSettings';
import TraktSettingsCard from './TraktSettingsCard';
import DoubanExperimentalCard from './DoubanExperimentalCard';

/**
 *片库与外观（QYP4-011）：外观主题切换 + 本地刮削与 NFO 元数据开关。
 */
export default function LibraryAppearanceSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [enableNfo, setEnableNfo] = useState(true);
  const [preferNfoPoster, setPreferNfoPoster] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const [nfo, prefer] = await Promise.all([
          readSetting<unknown>('scraper.enableNfo'),
          readSetting<unknown>('scraper.preferNfoPoster'),
        ]);
        if (cancelled) return;
        setEnableNfo(nfo === false ? false : true);
        setPreferNfoPoster(prefer === false ? false : true);
      } catch {
        // keep defaults
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleScraperSetting = useCallback(
    async (key: 'scraper.enableNfo' | 'scraper.preferNfoPoster') => {
      const next = !(key === 'scraper.enableNfo' ? enableNfo : preferNfoPoster);
      setSaving(true);
      try {
        await window.electronAPI.setSettings(key, next);
        if (key === 'scraper.enableNfo') setEnableNfo(next);
        else setPreferNfoPoster(next);
        addToast(next ? '已开启' : '已关闭', 'success');
      } catch {
        addToast('设置保存失败，请重试', 'error');
      } finally {
        setSaving(false);
      }
    },
    [enableNfo, preferNfoPoster, addToast]
  );

  return (
    <div className="mt-8">
      <h2 className="text-base font-semibold mb-3">片库与外观</h2>
      <div className="flex flex-col gap-3">
        <ThemeSettings />
        <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
          <div>
            <span className="text-sm font-medium">本地刮削与 NFO 元数据</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              控制扫描本地目录与 WebDAV 时是否解析同目录 NFO 及海报封面优先级。
            </p>
          </div>
          <label className="flex flex-wrap items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={enableNfo}
              onChange={() => void toggleScraperSetting('scraper.enableNfo')}
              disabled={saving}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-sm">启用 NFO 元数据解析</span>
            <span className="text-xs text-muted-foreground w-full">
              关闭后仅按文件名解析标题、年份与季集号，但仍读取同目录海报图片。
            </span>
          </label>
          <label
            className={`flex flex-wrap items-center gap-3 ${enableNfo ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'}`}
          >
            <input
              type="checkbox"
              checked={preferNfoPoster}
              onChange={() => void toggleScraperSetting('scraper.preferNfoPoster')}
              disabled={saving || !enableNfo}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-sm">优先使用 NFO 指定的海报封面</span>
            <span className="text-xs text-muted-foreground w-full">
              开启时优先使用 NFO 内指定的本地缩略图；关闭后优先使用同目录 poster/folder 图片。
            </span>
          </label>
        </div>
        <TraktSettingsCard />
        <DoubanExperimentalCard />
      </div>
    </div>
  );
}
