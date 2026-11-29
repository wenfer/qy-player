import { useCallback, useEffect, useState } from 'react';
import { readSetting } from '../../utils/read-setting';
import { useToastStore } from '../../stores/toast-store';
import ThemeSettings from './ThemeSettings';
import TraktSettingsCard from './TraktSettingsCard';
import DoubanExperimentalCard from './DoubanExperimentalCard';
import AdvancedSection from './AdvancedSection';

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
    <div className="flex flex-col gap-3">
      <ThemeSettings />
      <div className="bg-card border border-border rounded-xl divide-y divide-border/60">
        <div className="px-4 py-3">
          <span className="text-sm font-medium">本地媒体信息识别</span>
          <p className="text-xs text-muted-foreground mt-0.5">
            扫描本地或网盘目录时自动读取片名、简介和海报封面。
          </p>
        </div>
        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer">
          <div>
            <span className="text-sm">启用 NFO 元数据解析</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              读取影片同目录下的 NFO 信息文件；关闭后按文件名识别。
            </p>
          </div>
          <input
            type="checkbox"
            checked={enableNfo}
            onChange={() => void toggleScraperSetting('scraper.enableNfo')}
            disabled={saving}
            className="w-4 h-4 accent-primary flex-shrink-0"
          />
        </label>
        <label
          className={`flex items-center justify-between gap-4 px-4 py-3 ${
            enableNfo ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
          }`}
        >
          <div>
            <span className="text-sm">优先使用 NFO 指定的海报封面</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              关闭后优先使用同目录 poster/folder 海报图片。
            </p>
          </div>
          <input
            type="checkbox"
            checked={preferNfoPoster}
            onChange={() => void toggleScraperSetting('scraper.preferNfoPoster')}
            disabled={saving || !enableNfo}
            className="w-4 h-4 accent-primary flex-shrink-0"
          />
        </label>
      </div>
      <AdvancedSection
        title="扩展与观影同步"
        summary="Trakt 观影记录同步、豆瓣评分联动（实验性）"
      >
        <TraktSettingsCard />
        <DoubanExperimentalCard />
      </AdvancedSection>
    </div>
  );
}
