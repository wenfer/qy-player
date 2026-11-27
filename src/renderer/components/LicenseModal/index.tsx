import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileKey2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Unlink2,
  X,
} from 'lucide-react';
import { PRO_FEATURES, getFeatureMeta } from '../../../shared/license';
import { useLicenseStore } from '../../stores/license-store';
import { useToastStore } from '../../stores/toast-store';
import { BrandMark } from '../BrandMark';
import heroUnlockedImg from '../../assets/brand/hero-unlocked.jpg';
import stateLicenseKeyImg from '../../assets/brand/state-license-key.jpg';
import stateDevicesImg from '../../assets/brand/state-devices.jpg';
import stateExpiredImg from '../../assets/brand/state-expired.jpg';

function formatUnixSec(sec?: number | null): string {
  if (sec === null || sec === undefined) return '永久买断有效';
  const d = new Date(sec * 1000);
  return Number.isNaN(d.getTime()) ? '未知' : d.toLocaleDateString('zh-CN');
}

export default function LicenseModal() {
  const modalOpen = useLicenseStore((s) => s.modalOpen);
  const pendingFeature = useLicenseStore((s) => s.pendingFeature);
  const status = useLicenseStore((s) => s.status);
  const busy = useLicenseStore((s) => s.busy);
  const closeModal = useLicenseStore((s) => s.closeModal);
  const activateOnline = useLicenseStore((s) => s.activateOnline);
  const activateOffline = useLicenseStore((s) => s.activateOffline);
  const importLicenseFile = useLicenseStore((s) => s.importLicenseFile);
  const deactivate = useLicenseStore((s) => s.deactivate);
  const checkStatus = useLicenseStore((s) => s.checkStatus);
  const addToast = useToastStore((s) => s.addToast);

  const [tab, setTab] = useState<'online' | 'offline'>('online');
  const [licenseKey, setLicenseKey] = useState('');
  const [serverUrl, setServerUrl] = useState(status.serverUrl || '');
  const [showServerInput, setShowServerInput] = useState(false);
  const [offlineToken, setOfflineToken] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showFeatures, setShowFeatures] = useState(false);
  const [showForceLocal, setShowForceLocal] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    setErrorMsg(null);
    setShowForceLocal(false);
    setServerUrl(status.serverUrl || '');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, status.serverUrl, closeModal]);

  if (!modalOpen) return null;

  const pendingMeta = pendingFeature ? getFeatureMeta(pendingFeature) : null;
  const heroImage = status.isPro
    ? heroUnlockedImg
    : errorMsg?.includes('上限')
      ? stateDevicesImg
      : status.warning
        ? stateExpiredImg
        : stateLicenseKeyImg;

  const handleCopyMachineCode = async () => {
    try {
      await navigator.clipboard?.writeText(status.machineCode);
      addToast('已复制本机机器码', 'success');
    } catch {
      addToast('复制失败，请手动选中复制', 'error');
    }
  };

  const handleOnlineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await activateOnline(licenseKey, showServerInput ? serverUrl : undefined);
    if (!res.ok) {
      setErrorMsg(res.error.message);
      return;
    }
    setLicenseKey('');
    addToast('Pro 授权已激活，全功能已解锁', 'success');
  };

  const handleOfflineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const res = await activateOffline(offlineToken);
    if (!res.ok) {
      setErrorMsg(res.error.message);
      return;
    }
    setOfflineToken('');
    addToast('离线授权激活成功', 'success');
  };

  const handleImportFile = async () => {
    setErrorMsg(null);
    const res = await importLicenseFile();
    if (!res.ok) {
      if (res.error.code !== 'CANCELLED') {
        setErrorMsg(res.error.message);
      }
      return;
    }
    addToast('已导入授权文件并解锁 Pro 功能', 'success');
  };

  const handleDeactivate = async (forceLocal = false) => {
    setErrorMsg(null);
    const res = await deactivate(forceLocal);
    if (!res.ok) {
      setErrorMsg(res.error.message);
      setShowForceLocal(true);
      return;
    }
    setShowForceLocal(false);
    addToast('已解除本机授权', 'success');
  };

  const handleCheckStatus = async () => {
    setErrorMsg(null);
    const res = await checkStatus();
    if (!res.ok) {
      setErrorMsg(res.error.message);
      return;
    }
    addToast(res.data.isPro ? '授权状态有效' : '当前为免费基础版', 'info');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="license-modal-title"
    >
      <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto bg-card border border-border rounded-2xl shadow-2xl p-5 space-y-4 text-foreground">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BrandMark size={20} variant="icon" className="rounded-[5px]" />
            <h2 id="license-modal-title" className="text-base font-semibold">
              {status.isPro ? 'QY Player Pro 授权管理' : '激活 QY Player Pro'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeModal}
            aria-label="关闭授权弹窗"
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent focus-ring"
          >
            <X size={16} />
          </button>
        </div>

        {/* Brand Kit 规范：插画置于深色圆角面板中，只做情绪装饰、不叠文字 */}
        <div className="relative h-28 rounded-xl overflow-hidden bg-[#0B0E14] border border-border/60">
          <img
            src={heroImage}
            alt=""
            draggable={false}
            className="w-full h-full object-cover select-none"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#0B0E14]/90 to-transparent"
          />
        </div>

        {status.isPro && (
          <div className="flex justify-center -mt-1">
            <div className="w-14 h-14 rounded-full flex items-center justify-center bg-[#0B0E14] border border-primary/30 shadow-md">
              <BrandMark size={32} variant="on-dark" />
            </div>
          </div>
        )}

        {pendingMeta && !status.isPro && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs space-y-0.5">
            <div className="font-medium text-amber-600 dark:text-amber-400">
              「{pendingMeta.name}」为 Pro 专属功能
            </div>
            <p className="text-muted-foreground">
              {pendingMeta.description} 激活一次即可解锁全部 Pro 权益（单码支持最多 {status.maxDevices} 台设备）。
            </p>
          </div>
        )}

        {status.warning && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            {status.warning}
          </div>
        )}

        {/* 本机机器码 */}
        <div className="rounded-xl border border-border bg-secondary/40 px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">本机机器码（离线激活 / 设备绑定用）</div>
            <div className="text-xs font-mono font-medium truncate mt-0.5">{status.machineCode}</div>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyMachineCode()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-accent focus-ring flex-shrink-0"
          >
            <Copy size={12} />
            复制
          </button>
        </div>

        {status.isPro ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 space-y-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-semibold">
                <CheckCircle2 size={15} />
                <span>Pro 全功能已解锁</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-muted-foreground pt-1">
                <div>
                  授权码：<span className="text-foreground font-mono">{status.keyHint || '已激活'}</span>
                </div>
                <div>
                  激活方式：<span className="text-foreground">{status.source === 'online' ? '在线激活' : '离线凭证'}</span>
                </div>
                <div>
                  有效期：<span className="text-foreground">{formatUnixSec(status.expiresAt)}</span>
                </div>
                <div>
                  设备上限：<span className="text-foreground">最多 {status.maxDevices} 台设备</span>
                </div>
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {errorMsg}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {status.source === 'online' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCheckStatus()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent focus-ring disabled:opacity-50"
                >
                  <RefreshCw size={13} />
                  刷新状态
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeactivate(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-destructive/40 text-destructive rounded-lg hover:bg-destructive/10 focus-ring disabled:opacity-50"
              >
                <Unlink2 size={13} />
                {status.source === 'online' ? '在本机解绑' : '移除本机授权'}
              </button>
              {showForceLocal && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDeactivate(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-destructive text-destructive-foreground rounded-lg hover:opacity-90 focus-ring disabled:opacity-50"
                >
                  仅清除本机授权
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div role="tablist" aria-label="激活方式" className="flex gap-1.5">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'online'}
                onClick={() => {
                  setTab('online');
                  setErrorMsg(null);
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs rounded-lg border transition-colors focus-ring ${
                  tab === 'online'
                    ? 'bg-secondary border-border text-foreground font-medium'
                    : 'border-border text-muted-foreground hover:bg-accent'
                }`}
              >
                <KeyRound size={13} />
                在线激活
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'offline'}
                onClick={() => {
                  setTab('offline');
                  setErrorMsg(null);
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs rounded-lg border transition-colors focus-ring ${
                  tab === 'offline'
                    ? 'bg-secondary border-border text-foreground font-medium'
                    : 'border-border text-muted-foreground hover:bg-accent'
                }`}
              >
                <FileKey2 size={13} />
                离线激活
              </button>
            </div>

            {tab === 'online' ? (
              <form onSubmit={(e) => void handleOnlineSubmit(e)} className="space-y-3">
                <div>
                  <label htmlFor="license-key-input" className="block text-xs text-muted-foreground mb-1">
                    输入激活码（单码支持最多 {status.maxDevices} 台设备，激活后日常可完全离线使用）
                  </label>
                  <input
                    id="license-key-input"
                    type="text"
                    value={licenseKey}
                    onChange={(e) => setLicenseKey(e.target.value)}
                    placeholder="QYP-XXXX-XXXX-XXXX"
                    className="w-full px-3 py-2 text-xs font-mono bg-background border border-border rounded-lg focus-ring"
                  />
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setShowServerInput((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {showServerInput ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    高级：自定义激活服务器地址
                  </button>
                  {showServerInput && (
                    <input
                      type="url"
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      placeholder="https://license.example.com"
                      aria-label="激活服务器地址"
                      className="mt-1.5 w-full px-3 py-1.5 text-xs bg-background border border-border rounded-lg focus-ring"
                    />
                  )}
                </div>

                {errorMsg && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy || !licenseKey.trim()}
                  className="w-full py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity focus-ring disabled:opacity-50"
                >
                  {busy ? '正在激活...' : '立即在线激活'}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handleOfflineSubmit(e)} className="space-y-3">
                <div>
                  <label htmlFor="offline-token-input" className="block text-xs text-muted-foreground mb-1">
                    粘贴离线激活凭证（<code className="font-mono">lic1...</code>）或直接导入 <code className="font-mono">.lic</code> 文件
                  </label>
                  <textarea
                    id="offline-token-input"
                    rows={3}
                    value={offlineToken}
                    onChange={(e) => setOfflineToken(e.target.value)}
                    placeholder="lic1.eyJ2IjoxLC..."
                    className="w-full px-3 py-2 text-xs font-mono bg-background border border-border rounded-lg focus-ring resize-none"
                  />
                </div>

                {errorMsg && (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {errorMsg}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleImportFile()}
                    className="px-3 py-2 text-xs border border-border rounded-lg hover:bg-accent focus-ring disabled:opacity-50"
                  >
                    导入 .lic 文件
                  </button>
                  <button
                    type="submit"
                    disabled={busy || !offlineToken.trim()}
                    className="flex-1 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity focus-ring disabled:opacity-50"
                  >
                    {busy ? '正在验证...' : '验证并离线激活'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* Pro 权益说明折叠区 */}
        <div className="pt-2 border-t border-border/60">
          <button
            type="button"
            onClick={() => setShowFeatures((v) => !v)}
            className="w-full flex items-center justify-between text-xs text-muted-foreground hover:text-foreground py-1"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck size={13} />
              查看 Pro 全部解锁权益（共 {Object.keys(PRO_FEATURES).length} 项）
            </span>
            {showFeatures ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showFeatures && (
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-1">
              {Object.values(PRO_FEATURES).map((feat) => (
                <div
                  key={feat.id}
                  className="rounded-lg border border-border bg-secondary/30 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="font-medium text-foreground">{feat.name}</div>
                  <div className="text-muted-foreground line-clamp-2">{feat.description}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
