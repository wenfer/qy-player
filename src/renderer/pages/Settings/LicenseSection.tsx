import { Copy } from 'lucide-react';
import { useLicenseStore } from '../../stores/license-store';
import { useToastStore } from '../../stores/toast-store';
import { BrandMark } from '../../components/BrandMark';

export default function LicenseSection() {
  const status = useLicenseStore((s) => s.status);
  const openModal = useLicenseStore((s) => s.openModal);
  const addToast = useToastStore((s) => s.addToast);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(status.machineCode);
      addToast('已复制本机机器码', 'success');
    } catch {
      addToast('复制失败', 'error');
    }
  };

  return (
    <div className="bg-card border border-border rounded-xl p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BrandMark size={18} variant="icon" className="rounded-[4px]" />
          <span className="text-sm font-medium">授权与激活</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
              status.isPro
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-secondary text-muted-foreground'
            }`}
          >
            {status.isPro ? 'Pro 已解锁' : '免费基础版'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => openModal()}
          className="px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
        >
          {status.isPro ? '管理授权' : '激活 Pro'}
        </button>
      </div>

      <p className="text-xs text-muted-foreground">
        {status.isPro
          ? `已通过${status.source === 'online' ? '在线激活' : '离线凭证'}解锁全部功能（授权码 ${
              status.keyHint || '已绑定'
            }，单码支持最多 ${status.maxDevices} 台设备）。`
          : `当前为免费基础版，支持完整本地影音播放与 1 个媒体服务器。激活 Pro 后解锁全部功能（单码支持最多 ${status.maxDevices} 台设备）。`}
      </p>

      <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
        <span className="font-mono truncate">机器码：{status.machineCode}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 px-2 py-0.5 border border-border rounded hover:bg-accent focus-ring flex-shrink-0"
        >
          <Copy size={11} />
          复制
        </button>
      </div>
    </div>
  );
}
