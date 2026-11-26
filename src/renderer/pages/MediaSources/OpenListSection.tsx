import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Cloud, FolderTree, Plus, Trash2, CheckCircle2, Loader2 } from 'lucide-react';
import { maskServerAddress } from '../../../shared/mask-url';
import { useToastStore } from '../../stores/toast-store';

export interface OpenListMountEntry {
  id: number;
  kind: 'openlist' | '115';
  name: string;
  baseUrl: string;
  rootPath: string;
  username?: string;
  purpose: 'video' | 'music';
  enabled: boolean;
  hasSecret: boolean;
}

export default function OpenListSection({ maskServerUrl }: { maskServerUrl: boolean }) {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const [mounts, setMounts] = useState<OpenListMountEntry[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [rootPath, setRootPath] = useState('/');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadMounts = useCallback(async () => {
    if (typeof window.electronAPI?.listRemoteMounts !== 'function') return;
    try {
      const res = (await window.electronAPI.listRemoteMounts('openlist')) as {
        ok: boolean;
        data?: OpenListMountEntry[];
      };
      if (res?.ok && Array.isArray(res.data)) {
        setMounts(res.data);
      }
    } catch {
      setMounts([]);
    }
  }, []);

  useEffect(() => {
    void loadMounts();
  }, [loadMounts]);

  const handleTest = useCallback(async () => {
    if (!baseUrl.trim() || typeof window.electronAPI?.testOpenListMount !== 'function') return;
    setTesting(true);
    try {
      const res = (await window.electronAPI.testOpenListMount({
        baseUrl: baseUrl.trim(),
        rootPath: rootPath.trim() || '/',
        username: username.trim() || undefined,
        password: password || undefined,
        token: token.trim() || undefined,
      })) as { ok: boolean; data?: { count: number }; error?: { message: string } };
      if (res?.ok) {
        addToast(`OpenList 连接成功（根目录共 ${res.data?.count ?? 0} 项）`, 'success');
      } else {
        addToast(res?.error?.message ?? 'OpenList 连接测试失败', 'error');
      }
    } catch {
      addToast('OpenList 连接测试失败', 'error');
    } finally {
      setTesting(false);
    }
  }, [baseUrl, rootPath, username, password, token, addToast]);

  const handleSave = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!name.trim() || !baseUrl.trim()) {
        addToast('请填写名称与 OpenList 服务地址', 'error');
        return;
      }
      setSaving(true);
      try {
        const res = (await window.electronAPI.saveOpenListMount({
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          rootPath: rootPath.trim() || '/',
          username: username.trim() || undefined,
          password: password || undefined,
          token: token.trim() || undefined,
          purpose: 'video',
        })) as { ok: boolean; error?: { message: string } };
        if (res?.ok) {
          addToast('OpenList 挂载已保存（凭据已加密存储）', 'success');
          setShowForm(false);
          setName('');
          setBaseUrl('');
          setRootPath('/');
          setUsername('');
          setPassword('');
          setToken('');
          await loadMounts();
        } else {
          addToast(res?.error?.message ?? '保存 OpenList 挂载失败', 'error');
        }
      } catch {
        addToast('保存 OpenList 挂载失败', 'error');
      } finally {
        setSaving(false);
      }
    },
    [name, baseUrl, rootPath, username, password, token, addToast, loadMounts]
  );

  const handleRemove = useCallback(
    async (m: OpenListMountEntry) => {
      try {
        const res = (await window.electronAPI.removeRemoteMount(m.id)) as { ok: boolean };
        if (res?.ok) {
          setMounts((prev) => prev.filter((item) => item.id !== m.id));
          addToast(`已移除 OpenList 挂载「${m.name}」`, 'success');
        }
      } catch {
        addToast('移除挂载失败', 'error');
      }
    },
    [addToast]
  );

  return (
    <section className="mb-10" aria-label="OpenList / AList 云盘挂载">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-primary/10 text-primary">
            <Cloud size={18} />
          </div>
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2 text-foreground">
              OpenList / AList 挂载
              <span className="px-1.5 py-0.5 rounded-md bg-secondary text-secondary-foreground text-[10px] font-medium">
                {mounts.length}
              </span>
            </h2>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors text-xs font-medium focus-ring shadow-2xs ${
            showForm
              ? 'bg-secondary text-secondary-foreground hover:bg-accent'
              : 'bg-primary text-primary-foreground hover:bg-primary/90'
          }`}
        >
          <Plus size={13} />
          {showForm ? '取消' : '添加 OpenList'}
        </button>
      </div>

      {showForm && (
        <form onSubmit={(e) => void handleSave(e)} className="bg-card border border-border rounded-xl p-4 mb-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">显示名称</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：家庭 OpenList"
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">服务地址</span>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://192.168.1.10:5244"
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">初始根路径</span>
              <input
                type="text"
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="/"
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">用户名（可选）</span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">密码（与用户名配合自动登录）</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">直接 Token（可选）</span>
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="openlist JWT token"
                className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={testing}
              className="px-3 py-1.5 rounded-lg border border-border hover:bg-accent focus-ring disabled:opacity-50"
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 focus-ring disabled:opacity-50"
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              保存挂载
            </button>
          </div>
        </form>
      )}

      <div className="space-y-2">
        {mounts.map((m) => (
          <div
            key={m.id}
            className="flex items-center justify-between gap-3 p-4 bg-card border border-border rounded-xl"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-sm">{m.name}</span>
                {m.hasSecret && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-500">
                    <CheckCircle2 size={11} />
                    凭据已加密
                  </span>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5 truncate font-mono">
                {maskServerUrl ? maskServerAddress(m.baseUrl) : m.baseUrl} · {m.rootPath}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                type="button"
                onClick={() => navigate(`/remote/openlist/${m.id}?dir=${encodeURIComponent(m.rootPath)}`)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border hover:bg-accent text-xs focus-ring"
              >
                <FolderTree size={13} />
                目录直览
              </button>
              <button
                type="button"
                onClick={() => void handleRemove(m)}
                aria-label={`删除 ${m.name}`}
                className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg hover:bg-accent focus-ring"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
