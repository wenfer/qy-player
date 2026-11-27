import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

interface DoubanStatusState {
  enabled: boolean;
  experimental: boolean;
  trippedReason: string | null;
  cacheEntries: number;
}

/**
 * 豆瓣评分与短评实验插件设置卡（QYP4-025 · ADR-0006）：默认关闭并明确标注实验性。
 */
export default function DoubanExperimentalCard() {
  const addToast = useToastStore((s) => s.addToast);
  const [status, setStatus] = useState<DoubanStatusState>({
    enabled: false,
    experimental: true,
    trippedReason: null,
    cacheEntries: 0,
  });

  const loadStatus = useCallback(async () => {
    if (typeof window.electronAPI?.getDoubanStatus !== 'function') return;
    try {
      const res = (await window.electronAPI.getDoubanStatus()) as {
        ok: boolean;
        data?: DoubanStatusState;
      };
      if (res?.ok && res.data) setStatus(res.data);
    } catch {
      // ignore initial errors
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleToggle = async (): Promise<void> => {
    const next = !status.enabled;
    const res = (await window.electronAPI.setDoubanEnabled?.(next)) as {
      ok: boolean;
      data?: DoubanStatusState;
    };
    if (res?.ok && res.data) {
      setStatus(res.data);
      addToast(next ? '已开启豆瓣实验性扩展' : '已关闭豆瓣实验性扩展', 'info');
    }
  };

  const handleResetBreaker = async (): Promise<void> => {
    const res = (await window.electronAPI.resetDoubanBreaker?.()) as {
      ok: boolean;
      data?: DoubanStatusState;
    };
    if (res?.ok && res.data) {
      setStatus(res.data);
      addToast('已重置豆瓣契约熔断器', 'success');
    }
  };

  const handleClearCache = async (): Promise<void> => {
    const res = (await window.electronAPI.clearDoubanCache?.()) as {
      ok: boolean;
      data?: DoubanStatusState;
    };
    if (res?.ok && res.data) {
      setStatus(res.data);
      addToast('已清空豆瓣 30 天强缓存', 'info');
    }
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">豆瓣评分与短评联动</span>
            <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-500/15 text-amber-500 border border-amber-500/30 font-medium">
              实验性 · 默认关闭
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
            遵循 ADR-0006 契约：仅无 Cookie 只读公开页，串行节流 ≥3s，30 天强缓存，页面结构变更自动熔断。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={status.enabled}
          aria-label="启用豆瓣实验性插件"
          onClick={() => void handleToggle()}
          className={`px-3 py-1 text-xs rounded-lg border flex-shrink-0 focus-ring ${
            status.enabled
              ? 'bg-primary text-primary-foreground border-primary'
              : 'bg-secondary border-border text-foreground hover:bg-accent'
          }`}
        >
          {status.enabled ? '已开启' : '已关闭'}
        </button>
      </div>

      {status.trippedReason && (
        <div role="alert" className="p-2.5 rounded-lg bg-destructive/10 border border-destructive/30 text-xs text-destructive flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <AlertTriangle size={13} />
            自动熔断中（UPSTREAM_CHANGED）：{status.trippedReason}
          </span>
          <button
            type="button"
            onClick={() => void handleResetBreaker()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-card border border-border text-foreground focus-ring"
          >
            <RefreshCw size={11} />
            重置熔断
          </button>
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>已缓存条目：{status.cacheEntries} 项（30 天有效期）</span>
        <button
          type="button"
          onClick={() => void handleClearCache()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border hover:bg-accent text-foreground focus-ring"
        >
          <Trash2 size={11} />
          清空缓存
        </button>
      </div>
    </div>
  );
}
