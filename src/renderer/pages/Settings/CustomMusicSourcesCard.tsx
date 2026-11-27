import { useCallback, useEffect, useState } from 'react';
import { Code2, Play, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

export interface CustomSourceItem {
  id: string;
  name: string;
  enabled: boolean;
  code: string;
  updatedAt: number;
}

const SAMPLE_SCRIPT = `module.exports = {
  async search(query) {
    return [{ id: '1', title: '示例曲目: ' + query, artist: 'Sandbox', duration: 180 }];
  },
  async resolveUrl(id) {
    return { url: 'https://example.com/' + encodeURIComponent(id) + '.mp3' };
  }
};`;

/**
 * 自定义音乐音源隔离沙箱管理卡（QYP4-026）：
 * 脚本默认关闭；执行完全隔离于 worker_threads + vm 白名单沙箱（5s 强杀 + SSRF 防护）。
 */
export default function CustomMusicSourcesCard() {
  const addToast = useToastStore((s) => s.addToast);
  const [sources, setSources] = useState<CustomSourceItem[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState(SAMPLE_SCRIPT);
  const [testQuery, setTestQuery] = useState('晴天');
  const [testingId, setTestingId] = useState<string | null>(null);

  const loadSources = useCallback(async () => {
    if (typeof window.electronAPI?.listCustomMusicSources !== 'function') return;
    try {
      const res = (await window.electronAPI.listCustomMusicSources()) as {
        ok: boolean;
        data?: CustomSourceItem[];
      };
      if (res?.ok && Array.isArray(res.data)) setSources(res.data);
    } catch {
      // ignore read failure
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!name.trim() || !code.trim()) {
      addToast('请填写音源名称与脚本内容', 'error');
      return;
    }
    const res = (await window.electronAPI.saveCustomMusicSource?.({
      name: name.trim(),
      code,
    })) as { ok: boolean; error?: { message: string } };
    if (res?.ok) {
      addToast('已保存自定义音源脚本（默认禁用，需手动开启）', 'success');
      setName('');
      setShowAdd(false);
      await loadSources();
    } else {
      addToast(res?.error?.message ?? '保存失败', 'error');
    }
  };

  const handleToggle = async (id: string, enabled: boolean): Promise<void> => {
    const res = (await window.electronAPI.toggleCustomMusicSource?.(id, enabled)) as { ok: boolean };
    if (res?.ok) {
      await loadSources();
      addToast(enabled ? '已启用沙箱音源' : '已禁用沙箱音源', 'info');
    }
  };

  const handleRemove = async (id: string): Promise<void> => {
    const res = (await window.electronAPI.removeCustomMusicSource?.(id)) as { ok: boolean };
    if (res?.ok) {
      await loadSources();
      addToast('已删除自定义音源脚本', 'info');
    }
  };

  const handleTestRun = async (id: string): Promise<void> => {
    setTestingId(id);
    try {
      const res = (await window.electronAPI.runCustomMusicSourceSearch?.(id, testQuery)) as {
        ok: boolean;
        data?: Array<{ title?: string }>;
        error?: { message: string };
      };
      if (res?.ok) {
        addToast(`沙箱测试通过，返回 ${res.data?.length ?? 0} 条结果`, 'success');
      } else {
        addToast(res?.error?.message ?? '沙箱执行失败', 'error');
      }
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="text-sm font-medium flex items-center gap-1.5">
            <Code2 size={14} className="text-primary" />
            自定义音乐音源脚本（受控沙箱）
          </span>
          <p className="text-xs text-muted-foreground mt-0.5">
            运行在独立 worker_threads + vm 最小白名单沙箱（禁用 fs/process/内网访问，超时 5s 强杀）。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
        >
          <Plus size={12} />
          导入脚本
        </button>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-amber-500">
        <ShieldAlert size={13} />
        <span>安全提示：仅导入信任来源的音源脚本；新导入脚本默认处于禁用状态。</span>
      </div>

      {showAdd && (
        <form onSubmit={(e) => void handleSave(e)} className="space-y-2 text-xs">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="音源脚本名称"
            aria-label="自定义音源名称"
            className="w-full px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
          />
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            rows={6}
            aria-label="自定义音源脚本代码"
            className="w-full px-2.5 py-1.5 bg-background border border-border rounded-lg font-mono text-[11px] focus-ring"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-3 py-1 border border-border rounded-lg hover:bg-accent focus-ring"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-3 py-1 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
            >
              保存脚本
            </button>
          </div>
        </form>
      )}

      {sources.length > 0 && (
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={testQuery}
              onChange={(e) => setTestQuery(e.target.value)}
              placeholder="测试关键词"
              aria-label="测试搜索关键词"
              className="px-2.5 py-1 bg-background border border-border rounded-lg focus-ring"
            />
          </div>
          {sources.map((src) => (
            <div
              key={src.id}
              className="flex items-center justify-between gap-2 px-3 py-2 bg-background border border-border rounded-lg"
            >
              <span className="font-medium truncate">{src.name}</span>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <button
                  type="button"
                  role="switch"
                  aria-checked={src.enabled}
                  onClick={() => void handleToggle(src.id, !src.enabled)}
                  className={`px-2 py-0.5 rounded border focus-ring ${
                    src.enabled
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary border-border'
                  }`}
                >
                  {src.enabled ? '已启用' : '已禁用'}
                </button>
                <button
                  type="button"
                  disabled={!src.enabled || testingId === src.id}
                  onClick={() => void handleTestRun(src.id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 border border-border rounded hover:bg-accent focus-ring disabled:opacity-50"
                >
                  <Play size={11} />
                  测试
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemove(src.id)}
                  aria-label={`删除 ${src.name}`}
                  className="p-1 text-muted-foreground hover:text-destructive rounded focus-ring"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
