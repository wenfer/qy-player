import { useCallback, useEffect, useState } from 'react';
import { MessageSquare, Upload, RefreshCw } from 'lucide-react';
import {
  DEFAULT_DANMAKU_SETTINGS,
  normalizeDanmakuSettings,
  type DanmakuDisplayArea,
  type DanmakuSettings,
} from '../../../shared/danmaku-prefs';
import { useToastStore } from '../../stores/toast-store';

export default function DanmakuSettingsCard() {
  const addToast = useToastStore((s) => s.addToast);
  const [settings, setSettings] = useState<DanmakuSettings>(DEFAULT_DANMAKU_SETTINGS);
  const [status, setStatus] = useState<{ count: number; label: string | null }>({ count: 0, label: null });

  useEffect(() => {
    if (typeof window.electronAPI?.getDanmakuSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const res = (await window.electronAPI.getDanmakuSettings()) as {
          ok: boolean;
          data?: DanmakuSettings;
        };
        if (!cancelled && res?.ok && res.data) {
          setSettings(normalizeDanmakuSettings(res.data));
        }
        if (typeof window.electronAPI?.getDanmakuStatus === 'function') {
          const st = (await window.electronAPI.getDanmakuStatus()) as {
            ok: boolean;
            data?: { count: number; label: string | null };
          };
          if (!cancelled && st?.ok && st.data) setStatus(st.data);
        }
      } catch {
        // ignore defaults
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const updatePatch = useCallback(
    async (patch: Partial<DanmakuSettings>, toastMsg?: string) => {
      const next = normalizeDanmakuSettings({ ...settings, ...patch });
      setSettings(next);
      try {
        await window.electronAPI.setDanmakuSettings(patch);
        if (toastMsg) addToast(toastMsg, 'success');
      } catch {
        addToast('弹幕设置保存失败', 'error');
      }
    },
    [settings, addToast]
  );

  const handleImport = useCallback(async () => {
    if (typeof window.electronAPI?.importDanmakuFile !== 'function') return;
    try {
      const res = (await window.electronAPI.importDanmakuFile()) as {
        ok: boolean;
        data?: { count: number; label: string | null };
        error?: { message: string };
      };
      if (res?.ok && res.data) {
        setStatus(res.data);
        addToast(`已导入 ${res.data.count} 条弹幕`, 'success');
      } else if (res?.error) {
        addToast(res.error.message, 'error');
      }
    } catch {
      addToast('导入弹幕文件失败', 'error');
    }
  }, [addToast]);

  const handleMatchCurrent = useCallback(async () => {
    if (typeof window.electronAPI?.matchCurrentDanmaku !== 'function') return;
    try {
      const res = (await window.electronAPI.matchCurrentDanmaku()) as {
        ok: boolean;
        data?: { count: number; label: string | null };
        error?: { message: string };
      };
      if (res?.ok && res.data) {
        setStatus(res.data);
        addToast(
          res.data.count > 0 ? `已匹配并加载 ${res.data.count} 条弹幕` : '未找到匹配的在线弹幕',
          res.data.count > 0 ? 'success' : 'info'
        );
      } else {
        addToast(res?.error?.message ?? '匹配弹幕失败', 'error');
      }
    } catch {
      addToast('匹配弹幕失败', 'error');
    }
  }, [addToast]);

  return (
    <div className="bg-card border border-border rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <MessageSquare size={15} className="text-muted-foreground" />
          <div>
            <span className="text-sm font-medium">MPV 实时弹幕系统（libass OSD 无冲突共存）</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              独立叠加渲染，不占用主/副字幕轨道；播放时按 D 键开关，Alt+d 打开 MPV 内参数菜单。
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-secondary border border-border hover:bg-accent focus-ring"
          >
            <Upload size={12} />
            导入 XML/JSON 弹幕
          </button>
          <button
            type="button"
            onClick={() => void handleMatchCurrent()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-secondary border border-border hover:bg-accent focus-ring"
          >
            <RefreshCw size={12} />
            重新匹配当前视频
          </button>
        </div>
      </div>

      {status.count > 0 && (
        <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
          当前已加载 {status.count} 条弹幕{status.label ? `（${status.label}）` : ''}
        </div>
      )}

      <div className="flex flex-wrap gap-4 text-xs">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => void updatePatch({ enabled: e.target.checked }, e.target.checked ? '已开启弹幕' : '已关闭弹幕')}
            className="w-4 h-4 accent-primary"
          />
          <span>启用实时弹幕渲染</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.autoMatch}
            onChange={(e) => void updatePatch({ autoMatch: e.target.checked })}
            className="w-4 h-4 accent-primary"
          />
          <span>起播自动在线匹配弹幕</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.blockTopBottom}
            onChange={(e) => void updatePatch({ blockTopBottom: e.target.checked })}
            className="w-4 h-4 accent-primary"
          />
          <span>屏蔽顶部/底部固定弹幕</span>
        </label>
      </div>

      <div>
        <span className="text-xs text-muted-foreground block mb-1.5">显示区域</span>
        <div role="radiogroup" aria-label="弹幕显示区域" className="flex flex-wrap gap-1.5">
          {([
            { id: '1/4', label: '1/4 屏' },
            { id: '1/2', label: '半屏 (1/2)' },
            { id: '3/4', label: '3/4 屏' },
            { id: 'full', label: '全屏' },
          ] as Array<{ id: DanmakuDisplayArea; label: string }>).map((opt) => {
            const active = settings.displayArea === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void updatePatch({ displayArea: opt.id }, `弹幕区域: ${opt.label}`)}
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

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">不透明度 ({Math.round(settings.opacity * 100)}%)</span>
          <input
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={settings.opacity}
            onChange={(e) => void updatePatch({ opacity: Number(e.target.value) })}
            aria-label="弹幕不透明度"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">字号 ({settings.fontSize}px)</span>
          <input
            type="range"
            min={18}
            max={64}
            step={2}
            value={settings.fontSize}
            onChange={(e) => void updatePatch({ fontSize: Number(e.target.value) })}
            aria-label="弹幕字号"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">滚屏时长 ({settings.speed}s · 越大越慢)</span>
          <input
            type="range"
            min={5}
            max={20}
            step={1}
            value={settings.speed}
            onChange={(e) => void updatePatch({ speed: Number(e.target.value) })}
            aria-label="弹幕速度"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">时间偏移 ({settings.timeOffset >= 0 ? '+' : ''}{settings.timeOffset.toFixed(1)}s)</span>
          <input
            type="range"
            min={-30}
            max={30}
            step={0.5}
            value={settings.timeOffset}
            onChange={(e) => void updatePatch({ timeOffset: Number(e.target.value) })}
            aria-label="弹幕时间偏移"
          />
        </label>
      </div>
    </div>
  );
}
