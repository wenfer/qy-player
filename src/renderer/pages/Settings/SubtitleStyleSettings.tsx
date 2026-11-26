import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SUBTITLE_STYLE,
  normalizeSubtitleStyle,
  type AssOverrideMode,
  type SubtitleStyleSettings as StyleState,
} from '../../../shared/subtitle-style';
import { readSetting } from '../../utils/read-setting';
import { useToastStore } from '../../stores/toast-store';

export default function SubtitleStyleSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [style, setStyle] = useState<StyleState>(DEFAULT_SUBTITLE_STYLE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    readSetting<Partial<StyleState>>('subtitle.style')
      .then((saved) => {
        if (!cancelled && saved && typeof saved === 'object') {
          setStyle(normalizeSubtitleStyle(saved));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const applyUpdate = useCallback(
    async (patch: Partial<StyleState>) => {
      const next = normalizeSubtitleStyle({ ...style, ...patch });
      setStyle(next);
      setSaving(true);
      try {
        if (typeof window.electronAPI?.setSubtitleStyle === 'function') {
          await window.electronAPI.setSubtitleStyle(next as unknown as Record<string, unknown>);
        } else if (typeof window.electronAPI?.setSettings === 'function') {
          await window.electronAPI.setSettings('subtitle.style', next);
        }
      } catch {
        addToast('字幕样式保存失败', 'error');
      } finally {
        setSaving(false);
      }
    },
    [style, addToast]
  );

  return (
    <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <span className="text-sm font-medium">字幕外观定制</span>
          <p className="text-xs text-muted-foreground mt-0.5">
            调整字号、距底位置、透明度与黑底框，正在播放时实时生效。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void applyUpdate(DEFAULT_SUBTITLE_STYLE)}
          disabled={saving}
          className="px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
        >
          恢复默认
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">字体大小（{style.fontSize}）</span>
          <input
            type="range"
            aria-label="字幕字号"
            min={20}
            max={80}
            step={2}
            value={style.fontSize}
            onChange={(e) => void applyUpdate({ fontSize: Number(e.target.value) })}
            className="accent-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">垂直位置（{style.pos}%）</span>
          <input
            type="range"
            aria-label="字幕位置"
            min={40}
            max={100}
            step={2}
            value={style.pos}
            onChange={(e) => void applyUpdate({ pos: Number(e.target.value) })}
            className="accent-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">文字不透明度（{Math.round(style.opacity * 100)}%）</span>
          <input
            type="range"
            aria-label="字幕不透明度"
            min={0.2}
            max={1}
            step={0.1}
            value={style.opacity}
            onChange={(e) => void applyUpdate({ opacity: Number(e.target.value) })}
            className="accent-primary"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-5 pt-1">
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={style.bgBox}
            onChange={() => void applyUpdate({ bgBox: !style.bgBox })}
            className="w-4 h-4 accent-primary"
          />
          <span>半透明黑底框（opaque-box）</span>
        </label>
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={style.scaleWithWindow}
            onChange={() => void applyUpdate({ scaleWithWindow: !style.scaleWithWindow })}
            className="w-4 h-4 accent-primary"
          />
          <span>字幕随窗口比例自动缩放</span>
        </label>
      </div>

      <div className="flex items-center justify-between gap-4 flex-wrap pt-1">
        <span className="text-xs text-muted-foreground">ASS 特效字幕样式覆盖</span>
        <div role="radiogroup" aria-label="ASS 样式覆盖模式" className="flex flex-wrap gap-1.5">
          {([
            { value: 'no', label: '保留特效' },
            { value: 'scale', label: '仅调字号' },
            { value: 'yes', label: '覆盖样式' },
            { value: 'force', label: '强制统一' },
          ] as Array<{ value: AssOverrideMode; label: string }>).map((opt) => {
            const active = style.assOverride === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={saving}
                onClick={() => void applyUpdate({ assOverride: opt.value })}
                className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                  active
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-secondary text-foreground border-border hover:bg-accent'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
