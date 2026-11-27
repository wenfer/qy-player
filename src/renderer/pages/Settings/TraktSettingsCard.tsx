import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Link2Off, Loader2, RefreshCw } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

interface TraktStatusState {
  enabled: boolean;
  connected: boolean;
  hasClientId: boolean;
  username?: string;
}

/**
 * Trakt 观影实时同步设置卡（QYP4-024）：
 * 支持设备码授权或直接填入 Client ID + OAuth Token（均加密存于主进程 SecretStore）。
 */
export default function TraktSettingsCard() {
  const addToast = useToastStore((s) => s.addToast);
  const [status, setStatus] = useState<TraktStatusState>({
    enabled: false,
    connected: false,
    hasClientId: false,
  });
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [devicePrompt, setDevicePrompt] = useState<{
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    if (typeof window.electronAPI?.getTraktStatus !== 'function') return;
    try {
      const res = (await window.electronAPI.getTraktStatus()) as {
        ok: boolean;
        data?: TraktStatusState;
      };
      if (res?.ok && res.data) setStatus(res.data);
    } catch {
      // ignore read errors
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleVerifySave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!clientId.trim() || !accessToken.trim()) {
      addToast('请填写 Trakt Client ID 与 Access Token', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = (await window.electronAPI.saveTraktCredentials?.({
        clientId: clientId.trim(),
        accessToken: accessToken.trim(),
        clientSecret: clientSecret.trim() || undefined,
      })) as { ok: boolean; data?: { username?: string }; error?: { message: string } };
      if (res?.ok) {
        setAccessToken('');
        setClientSecret('');
        addToast(`Trakt 已连接：${res.data?.username ?? '已授权'}`, 'success');
        await loadStatus();
      } else {
        addToast(res?.error?.message ?? 'Trakt 校验失败', 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartDeviceAuth = async (): Promise<void> => {
    if (!clientId.trim()) {
      addToast('请先输入 Trakt Client ID', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = (await window.electronAPI.startTraktDeviceAuth?.(clientId.trim())) as {
        ok: boolean;
        data?: { deviceCode: string; userCode: string; verificationUrl: string };
        error?: { message: string };
      };
      if (res?.ok && res.data) {
        setDevicePrompt(res.data);
      } else {
        addToast(res?.error?.message ?? '获取设备授权码失败', 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePollDevice = async (): Promise<void> => {
    if (!devicePrompt || !clientId.trim() || !clientSecret.trim()) {
      addToast('完成设备码授权需同时提供 Client ID 与 Client Secret', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = (await window.electronAPI.pollTraktDeviceToken?.({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        deviceCode: devicePrompt.deviceCode,
      })) as { ok: boolean; data?: { status: string; username?: string }; error?: { message: string } };
      if (res?.ok && res.data?.status === 'authorized') {
        setDevicePrompt(null);
        setClientSecret('');
        addToast(`Trakt 已完成授权：${res.data.username ?? ''}`, 'success');
        await loadStatus();
      } else if (res?.data?.status === 'expired') {
        setDevicePrompt(null);
        addToast('设备授权码已过期，请重新生成', 'warning');
      } else {
        addToast('尚未在网页端确认授权，请确认后再次点击检查', 'info');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async (): Promise<void> => {
    const next = !status.enabled;
    const res = (await window.electronAPI.setTraktEnabled?.(next)) as { ok: boolean; data?: TraktStatusState };
    if (res?.ok && res.data) {
      setStatus(res.data);
      addToast(next ? '已启用 Trakt 实时同步' : '已暂停 Trakt 实时同步', 'success');
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    const res = (await window.electronAPI.disconnectTrakt?.()) as { ok: boolean; data?: TraktStatusState };
    if (res?.ok && res.data) {
      setStatus(res.data);
      addToast('已断开 Trakt 账号并清除本地授权令牌', 'info');
    }
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="text-sm font-medium flex items-center gap-1.5">
            <KeyRound size={14} className="text-primary" />
            Trakt 观影记录同步
          </span>
          <p className="text-xs text-muted-foreground mt-0.5">
            非阻塞旁路实时同步（5s 超时静默容错），自动识别电影与剧集的 IMDb/TMDB/TVDB ID。
          </p>
        </div>
        {status.connected && (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs text-emerald-500 font-medium">
              <CheckCircle2 size={13} />
              {status.username ?? '已连接'}
            </span>
            <button
              type="button"
              onClick={() => void handleToggleEnabled()}
              className={`px-2.5 py-1 text-xs rounded-lg border focus-ring ${
                status.enabled
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-secondary border-border'
              }`}
            >
              {status.enabled ? '同步已开启' : '同步已暂停'}
            </button>
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              aria-label="断开 Trakt"
              className="p-1.5 text-xs text-muted-foreground hover:text-destructive border border-border rounded-lg focus-ring"
            >
              <Link2Off size={13} />
            </button>
          </div>
        )}
      </div>

      <form onSubmit={(e) => void handleVerifySave(e)} className="space-y-2 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Trakt Client ID"
            aria-label="Trakt Client ID"
            className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
          />
          <input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="Trakt Client Secret（设备码授权需要）"
            aria-label="Trakt Client Secret"
            className="px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
          />
        </div>
        <input
          type="password"
          value={accessToken}
          onChange={(e) => setAccessToken(e.target.value)}
          placeholder="OAuth Access Token（或使用下方设备码授权）"
          aria-label="Trakt Access Token"
          className="w-full px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
        />

        {devicePrompt && (
          <div className="p-3 bg-background border border-border rounded-lg flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium">
                请访问 <span className="text-primary">{devicePrompt.verificationUrl}</span> 输入授权码：
                <span className="ml-1.5 px-2 py-0.5 rounded bg-secondary font-mono font-bold">
                  {devicePrompt.userCode}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePollDevice()}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
            >
              <RefreshCw size={12} />
              我已授权
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1 px-3 py-1.5 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring disabled:opacity-50"
          >
            {busy && <Loader2 size={12} className="animate-spin" />}
            验证并保存令牌
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleStartDeviceAuth()}
            className="px-3 py-1.5 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring disabled:opacity-50"
          >
            获取设备码授权
          </button>
        </div>
      </form>
    </div>
  );
}
