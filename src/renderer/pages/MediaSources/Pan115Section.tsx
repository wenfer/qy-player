import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Cloud, FolderTree, Plus, QrCode, Trash2, Loader2 } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

export interface Pan115MountEntry {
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

/**
 * 115 云盘挂载区（QYP4-022）：支持官方扫码登录（自动提取 Cookie 加密落库）或手动粘贴 Cookie。
 */
export default function Pan115Section() {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const [mounts, setMounts] = useState<Pan115MountEntry[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('115 云盘');
  const [cookies, setCookies] = useState('');
  const [saving, setSaving] = useState(false);

  const [qrState, setQrState] = useState<{
    uid: string;
    sign: string;
    time: number;
    qrcodeUrl: string;
    status: string;
  } | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const loadMounts = useCallback(async () => {
    if (typeof window.electronAPI?.listRemoteMounts !== 'function') return;
    try {
      const res = (await window.electronAPI.listRemoteMounts('115')) as {
        ok: boolean;
        data?: Pan115MountEntry[];
      };
      if (res?.ok && Array.isArray(res.data)) setMounts(res.data);
    } catch {
      setMounts([]);
    }
  }, []);

  useEffect(() => {
    void loadMounts();
  }, [loadMounts]);

  const startQrLogin = useCallback(async () => {
    stopPolling();
    try {
      const res = (await window.electronAPI.start115QrLogin?.()) as {
        ok: boolean;
        data?: { uid: string; sign: string; time: number; qrcodeUrl: string };
        error?: { message: string };
      };
      if (!res?.ok || !res.data) {
        addToast(res?.error?.message ?? '获取 115 二维码失败', 'error');
        return;
      }
      const token = res.data;
      setQrState({ ...token, status: '等待手机 115 App 扫码...' });

      pollTimerRef.current = setInterval(() => {
        void (async () => {
          const poll = (await window.electronAPI.poll115QrLogin?.({
            uid: token.uid,
            sign: token.sign,
            time: token.time,
            mountName: name.trim() || '115 云盘',
          })) as {
            ok: boolean;
            data?: { status: string; userName?: string; savedMount?: Pan115MountEntry };
          };
          const status = poll?.data?.status;
          if (status === 'scanned') {
            setQrState((prev) => (prev ? { ...prev, status: '已扫码，请在手机上确认登录...' } : null));
          } else if (status === 'success') {
            stopPolling();
            setQrState(null);
            setShowForm(false);
            addToast(`115 登录成功：${poll.data?.userName ?? '用户'}`, 'success');
            void loadMounts();
          } else if (status === 'expired' || status === 'cancelled') {
            stopPolling();
            setQrState((prev) =>
              prev ? { ...prev, status: status === 'expired' ? '二维码已过期，请刷新' : '扫码已取消' } : null
            );
          }
        })();
      }, 2200);
    } catch {
      addToast('获取 115 二维码失败', 'error');
    }
  }, [name, stopPolling, addToast, loadMounts]);

  const handleSaveCookie = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!cookies.trim()) {
        addToast('请输入 115 Cookie（至少包含 UID/CID/SEID）', 'error');
        return;
      }
      setSaving(true);
      try {
        const res = (await window.electronAPI.save115Mount?.({
          name: name.trim() || '115 云盘',
          cookies: cookies.trim(),
        })) as { ok: boolean; error?: { message: string } };
        if (res?.ok) {
          addToast('115 云盘已保存（Cookie 已加密存 SecretStore）', 'success');
          setCookies('');
          setShowForm(false);
          void loadMounts();
        } else {
          addToast(res?.error?.message ?? '保存 115 云盘失败', 'error');
        }
      } finally {
        setSaving(false);
      }
    },
    [name, cookies, addToast, loadMounts]
  );

  const handleRemove = useCallback(
    async (id: number, mountName: string) => {
      const res = (await window.electronAPI.removeRemoteMount?.(id)) as { ok: boolean };
      if (res?.ok) {
        addToast(`已移除 115 挂载：${mountName}`, 'info');
        void loadMounts();
      }
    },
    [addToast, loadMounts]
  );

  return (
    <section className="mb-10" aria-label="115 云盘">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Cloud size={17} className="text-primary" />
          <h2 className="text-base font-semibold">115 云盘</h2>
          <span className="text-xs text-muted-foreground">({mounts.length})</span>
        </div>
        <button
          type="button"
          onClick={() => {
            stopPolling();
            setQrState(null);
            setShowForm((v) => !v);
          }}
          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-card border border-border rounded-lg hover:bg-accent focus-ring"
        >
          <Plus size={13} />
          添加 115 云盘
        </button>
      </div>

      {showForm && (
        <form onSubmit={(e) => void handleSaveCookie(e)} className="mb-4 p-4 bg-card border border-border rounded-xl space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="挂载名称（如 115 云盘）"
              aria-label="115 挂载名称"
              className="flex-1 min-w-[160px] px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
            <button
              type="button"
              onClick={() => void startQrLogin()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-secondary text-foreground border border-border rounded-lg hover:bg-accent focus-ring"
            >
              <QrCode size={13} />
              官方扫码登录
            </button>
          </div>

          {qrState && (
            <div className="flex items-center gap-3 p-3 bg-background border border-border rounded-lg">
              <img src={qrState.qrcodeUrl} alt="115 登录二维码" className="w-24 h-24 rounded bg-white p-1" />
              <div className="space-y-1">
                <p className="font-medium text-foreground">{qrState.status}</p>
                <p className="text-[11px] text-muted-foreground">扫码确认后 Cookie 将自动加密写入本地安全存储</p>
              </div>
            </div>
          )}

          <div>
            <input
              type="password"
              value={cookies}
              onChange={(e) => setCookies(e.target.value)}
              placeholder="或手动粘贴 115 Cookie（UID=...; CID=...; SEID=...）"
              aria-label="115 Cookie"
              className="w-full px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                stopPolling();
                setQrState(null);
                setShowForm(false);
              }}
              className="px-3 py-1.5 border border-border rounded-lg hover:bg-accent focus-ring"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring disabled:opacity-50"
            >
              {saving && <Loader2 size={12} className="animate-spin" />}
              保存 Cookie
            </button>
          </div>
        </form>
      )}

      {mounts.length > 0 && (
        <div className="space-y-2">
          {mounts.map((mount) => (
            <div
              key={mount.id}
              className="flex items-center justify-between gap-3 p-3 bg-card border border-border rounded-xl text-xs"
            >
              <div className="min-w-0">
                <p className="font-medium truncate">{mount.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {mount.username ? `账号：${mount.username}` : '115 云盘直览'} · {mount.hasSecret ? '已授权' : '未授权'}
                </p>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => navigate(`/remote/115/${mount.id}`)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
                >
                  <FolderTree size={12} />
                  浏览目录
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemove(mount.id, mount.name)}
                  aria-label={`移除 ${mount.name}`}
                  className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg hover:bg-accent focus-ring"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
