import { useCallback, useEffect, useState } from 'react';
import { Trash2, Copy, Shield, Activity, HardDrive, RefreshCw } from 'lucide-react';
import type { DiagnosticsPartitionInfo, DiagnosticsSummary } from '../../../shared/types/diagnostics';
import { readSetting } from '../../utils/read-setting';
import { useToastStore } from '../../stores/toast-store';
import { BrandLogo } from '../../components/BrandMark';
import { formatAppDisplayVersion } from '../../../shared/app-version';
import LicenseSection from './LicenseSection';
import AdvancedSection from './AdvancedSection';

interface QosSnapshot {
  ttffLastMs: number | null;
  ttffAvgMs: number | null;
  ttffP95Ms: number | null;
  ttffSampleCount: number;
  bufferingCount: number;
  directPlayCount: number;
  transcodeCount: number;
  hwdecCount: number;
  swdecCount: number;
  apiP95Ms: number | null;
  apiSampleCount: number;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function StorageAboutSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [partitions, setPartitions] = useState<DiagnosticsPartitionInfo[]>([]);
  const [qos, setQos] = useState<QosSnapshot | null>(null);
  const [maskServerUrl, setMaskServerUrl] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [copying, setCopying] = useState(false);
  const [appVersion, setAppVersion] = useState('');

  const loadData = useCallback(async () => {
    try {
      if (typeof window.electronAPI?.getAppVersion === 'function') {
        const res = (await window.electronAPI.getAppVersion()) as { ok?: boolean; data?: { version?: string } };
        if (res?.ok && res.data?.version) setAppVersion(formatAppDisplayVersion(res.data.version));
      }
      if (typeof window.electronAPI?.listCachePartitions === 'function') {
        const res = (await window.electronAPI.listCachePartitions()) as {
          ok: boolean;
          data?: DiagnosticsPartitionInfo[];
        };
        if (res?.ok && Array.isArray(res.data)) setPartitions(res.data);
      }
      if (typeof window.electronAPI?.getQosMetrics === 'function') {
        const res = (await window.electronAPI.getQosMetrics()) as { ok: boolean; data?: QosSnapshot };
        if (res?.ok && res.data) setQos(res.data);
      }
      if (typeof window.electronAPI?.getSettings === 'function') {
        const masked = await readSetting<unknown>('security.maskServerUrl');
        setMaskServerUrl(masked === true);
      }
    } catch {
      // ignore initial load failures
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSweep = useCallback(
    async (partitionId?: string) => {
      if (typeof window.electronAPI?.sweepCache !== 'function') return;
      setSweeping(true);
      try {
        const res = (await window.electronAPI.sweepCache(partitionId)) as {
          ok: boolean;
          data?: { deletedFiles: number; freedBytes: number };
        };
        if (res?.ok && res.data) {
          addToast(
            `已清理 ${res.data.deletedFiles} 个缓存文件（释放 ${formatBytes(res.data.freedBytes)}）`,
            'success'
          );
          await loadData();
        }
      } catch {
        addToast('清理缓存失败', 'error');
      } finally {
        setSweeping(false);
      }
    },
    [addToast, loadData]
  );

  const handleToggleMask = useCallback(async () => {
    const next = !maskServerUrl;
    setMaskServerUrl(next);
    try {
      await window.electronAPI.setSettings('security.maskServerUrl', next);
      addToast(next ? '已开启服务器地址隐私打码' : '已关闭服务器地址打码', 'success');
    } catch {
      setMaskServerUrl(!next);
      addToast('设置保存失败', 'error');
    }
  }, [maskServerUrl, addToast]);

  const handleCopyDiagnostics = useCallback(async () => {
    if (typeof window.electronAPI?.diagnosticsSummary !== 'function') return;
    setCopying(true);
    try {
      const res = (await window.electronAPI.diagnosticsSummary()) as {
        ok: boolean;
        data?: DiagnosticsSummary;
      };
      if (res?.ok && res.data) {
        const text = JSON.stringify({ ...res.data, qos }, null, 2);
        await navigator.clipboard?.writeText(text);
        addToast('已复制脱敏诊断摘要到剪贴板', 'success');
      }
    } catch {
      addToast('复制诊断摘要失败', 'error');
    } finally {
      setCopying(false);
    }
  }, [qos, addToast]);

  const totalPlay = qos ? qos.directPlayCount + qos.transcodeCount : 0;
  const totalDec = qos ? qos.hwdecCount + qos.swdecCount : 0;

  return (
    <div className="space-y-3">
      {/* 1. 品牌与版本信息 */}
      <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <BrandLogo height={22} />
          <p className="text-xs text-muted-foreground">
            本地与在线混合影音播放器（MPV 内核 · Jellyfin / Emby）
          </p>
        </div>
        {appVersion && (
          <span className="px-2 py-0.5 rounded-md bg-secondary border border-border text-[11px] font-mono text-muted-foreground flex-shrink-0">
            v{appVersion}
          </span>
        )}
      </div>

      {/* 2. 授权与激活 */}
      <LicenseSection />

      {/* 3. 缓存分区管理 */}
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <HardDrive size={15} className="text-muted-foreground" />
            <span className="text-sm font-medium">缓存管理</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
            >
              <RefreshCw size={12} />
              刷新
            </button>
            <button
              type="button"
              onClick={() => void handleSweep()}
              disabled={sweeping}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring disabled:opacity-50"
            >
              <Trash2 size={12} />
              清理可回收缓存
            </button>
          </div>
        </div>
        <div className="space-y-2">
          {partitions.map((part) => (
            <div
              key={part.id}
              className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-secondary/40 border border-border text-xs"
            >
              <div className="min-w-0">
                <div className="font-medium flex items-center gap-2">
                  <span>{part.id}</span>
                  {!part.sweepable && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]">
                      受保护
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground truncate">{part.description}</p>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <span className="text-[11px] text-muted-foreground font-mono">
                  {part.fileCount !== undefined
                    ? `${part.fileCount} 文件 · ${formatBytes(part.approxBytes)}`
                    : '内存缓存'}
                </span>
                {part.sweepable && (
                  <button
                    type="button"
                    onClick={() => void handleSweep(part.id)}
                    disabled={sweeping}
                    aria-label={`清理 ${part.id}`}
                    className="px-2 py-1 text-[11px] border border-border rounded hover:bg-accent focus-ring disabled:opacity-50"
                  >
                    清理
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 4. 隐私模式 */}
      <label className="bg-card border border-border rounded-xl p-4 flex items-center justify-between gap-4 cursor-pointer">
        <div className="flex items-start gap-2.5">
          <Shield size={15} className="text-muted-foreground mt-0.5 flex-shrink-0" />
          <div>
            <span className="text-sm font-medium">隐藏界面上的服务器 IP 与域名（隐私模式）</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              开启后在媒体源列表和切换器中将主机名打码展示为 ***，适合录屏或分享截图。
            </p>
          </div>
        </div>
        <input
          type="checkbox"
          checked={maskServerUrl}
          onChange={() => void handleToggleMask()}
          className="w-4 h-4 accent-primary flex-shrink-0"
        />
      </label>

      {/* 5. 按需展开：诊断与运行指标 */}
      <AdvancedSection
        title="诊断与运行指标"
        summary="首帧耗时、缓冲统计与脱敏诊断摘要"
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Activity size={14} className="text-muted-foreground" />
            <span className="text-xs font-medium">播放质量指标（QoS）</span>
          </div>
          {qos ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-secondary/40 border border-border">
                <div className="text-[11px] text-muted-foreground">首帧耗时 (TTFF)</div>
                <div className="text-sm font-semibold mt-0.5">
                  {qos.ttffAvgMs !== null ? `${qos.ttffAvgMs}ms` : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-secondary/40 border border-border">
                <div className="text-[11px] text-muted-foreground">缓冲卡顿次数</div>
                <div className="text-sm font-semibold mt-0.5">{qos.bufferingCount}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-secondary/40 border border-border">
                <div className="text-[11px] text-muted-foreground">直连 / 转码比例</div>
                <div className="text-sm font-semibold mt-0.5">
                  {totalPlay > 0 ? `${qos.directPlayCount} / ${qos.transcodeCount}` : '0 / 0'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-secondary/40 border border-border">
                <div className="text-[11px] text-muted-foreground">软解/硬解 · API P95</div>
                <div className="text-sm font-semibold mt-0.5">
                  {totalDec > 0 ? `${qos.swdecCount}:${qos.hwdecCount}` : '0:0'} ·{' '}
                  {qos.apiP95Ms !== null ? `${qos.apiP95Ms}ms` : '—'}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">暂无播放采样数据</p>
          )}
          <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              诊断摘要自动剥离密码、Token、完整路径与服务器地址。
            </span>
            <button
              type="button"
              onClick={() => void handleCopyDiagnostics()}
              disabled={copying}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-primary-foreground text-xs rounded-lg hover:bg-primary/90 transition-colors focus-ring disabled:opacity-50 flex-shrink-0"
            >
              <Copy size={12} />
              复制脱敏诊断摘要
            </button>
          </div>
        </div>
      </AdvancedSection>
    </div>
  );
}
