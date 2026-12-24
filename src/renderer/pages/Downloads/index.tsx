import { useCallback, useEffect, useState } from 'react';
import { Download, FolderOpen, HardDrive, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import type { MediaRef } from '../../../shared/types/catalog';

export interface OfflineDownloadItem {
  id: number;
  provider: string;
  ownerId: number;
  itemId: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  title: string;
  filePath: string;
  totalBytes: number;
  downloadedBytes: number;
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'canceled';
  errorMessage?: string;
}

interface DownloadStats {
  downloadDir: string;
  usedBytes: number;
  quotaBytes: number;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function refForDownload(item: OfflineDownloadItem): MediaRef {
  if (item.provider === 'jellyfin' || item.provider === 'emby' || item.provider === 'subsonic') {
    return { provider: item.provider, serverId: item.ownerId, itemId: item.itemId };
  }
  return {
    provider: item.provider as 'catalog' | 'music' | 'openlist' | 'webdav-tree' | '115',
    sourceId: item.ownerId,
    itemId: item.itemId,
  };
}

const STATUS_LABEL: Record<OfflineDownloadItem['status'], string> = {
  queued: '排队中',
  downloading: '下载中',
  paused: '已暂停',
  completed: '已缓存（可离线播放）',
  failed: '下载失败',
  canceled: '已取消',
};

/**
 * 离线下载中心（QYP4-023）：断点续传队列、目录与配额管理、离线优先秒播。
 */
export default function DownloadsPage() {
  const addToast = useToastStore((s) => s.addToast);
  const [items, setItems] = useState<OfflineDownloadItem[]>([]);
  const [stats, setStats] = useState<DownloadStats | null>(null);
  const [quotaGbInput, setQuotaGbInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const [listRes, statsRes] = await Promise.all([
        window.electronAPI.listDownloads?.() as Promise<{ ok: boolean; data?: OfflineDownloadItem[]; error?: { message: string } }>,
        window.electronAPI.getDownloadStats?.() as Promise<{ ok: boolean; data?: DownloadStats }>,
      ]);
      if (listRes && !listRes.ok) {
        throw new Error(listRes.error?.message ?? '加载离线下载列表失败');
      }
      setItems(listRes?.data ?? []);
      if (statsRes?.ok && statsRes.data) {
        setStats(statsRes.data);
        setQuotaGbInput(statsRes.data.quotaBytes > 0 ? String(Math.round(statsRes.data.quotaBytes / (1024 * 1024 * 1024))) : '');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载下载队列失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const unsub = window.electronAPI.onDownloadProgress?.((raw) => {
      const updated = raw as OfflineDownloadItem;
      if (!updated?.id) return;
      setItems((prev) => {
        const exists = prev.some((it) => it.id === updated.id);
        return exists ? prev.map((it) => (it.id === updated.id ? updated : it)) : [updated, ...prev];
      });
      if (updated.status === 'completed' || updated.status === 'failed' || updated.status === 'canceled') {
        void window.electronAPI
          .getDownloadStats?.()
          .then((statsRes) => {
            const res = statsRes as { ok?: boolean; data?: DownloadStats } | undefined;
            if (res?.ok && res.data) setStats(res.data);
          })
          .catch(() => {});
      }
    });
    return () => {
      unsub?.();
    };
  }, [loadAll]);

  const handlePlayOffline = useCallback(
    async (item: OfflineDownloadItem) => {
      try {
        const res = (await window.electronAPI.resolvePlayback(refForDownload(item), {})) as {
          ok: boolean;
          data?: {
            url: string;
            startPosition: number;
            mediaContext: Parameters<typeof window.electronAPI.playerLoadFile>[3];
          };
          error?: { message: string };
        };
        if (!res?.ok || !res.data) {
          addToast(res?.error?.message ?? '打开离线缓存失败', 'error');
          return;
        }
        await window.electronAPI.playerLoadFile(
          res.data.url,
          res.data.startPosition > 30 ? Math.floor(res.data.startPosition) : 0,
          undefined,
          res.data.mediaContext
        );
        addToast(`正在播放本地缓存：${item.title}`, 'success');
      } catch {
        addToast('播放本地缓存失败', 'error');
      }
    },
    [addToast]
  );

  const handlePause = async (id: number): Promise<void> => {
    try {
      await window.electronAPI.pauseDownload?.(id);
      void loadAll({ silent: true });
    } catch {
      addToast('暂停下载失败', 'error');
    }
  };

  const handleResume = async (id: number): Promise<void> => {
    try {
      await window.electronAPI.resumeDownload?.(id);
      void loadAll({ silent: true });
    } catch {
      addToast('恢复下载失败', 'error');
    }
  };

  const handleRemove = async (id: number): Promise<void> => {
    try {
      await window.electronAPI.removeDownload?.(id);
      setItems((prev) => prev.filter((it) => it.id !== id));
      addToast('已移除缓存任务与临时文件', 'info');
    } catch {
      addToast('移除下载任务失败', 'error');
    }
  };

  const handlePickDir = async (): Promise<void> => {
    const res = (await window.electronAPI.pickDownloadDir?.()) as { ok: boolean; data?: string | null };
    if (res?.ok && res.data) {
      addToast('已更新离线下载目录', 'success');
      void loadAll();
    }
  };

  const handleSaveQuota = async (): Promise<void> => {
    const gb = Number(quotaGbInput.trim());
    const bytes = Number.isFinite(gb) && gb > 0 ? Math.round(gb * 1024 * 1024 * 1024) : 0;
    const res = (await window.electronAPI.setDownloadQuota?.(bytes)) as { ok: boolean };
    if (res?.ok) {
      addToast(bytes > 0 ? `已设置配额上限 ${gb} GB` : '已取消磁盘配额限制', 'success');
      void loadAll();
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <Download size={22} className="text-primary" />
          <div>
            <h1 className="text-xl font-bold">离线下载中心</h1>
            <p className="text-xs text-muted-foreground">
              支持断点续传，已缓存内容断网时优先本地播放
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-card border border-border rounded-lg hover:bg-accent focus-ring"
        >
          <RefreshCw size={13} />
          刷新
        </button>
      </div>

      {stats && (
        <div className="p-4 bg-card border border-border rounded-xl flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 font-medium">
              <HardDrive size={14} className="text-primary" />
              <span>已使用空间：{formatBytes(stats.usedBytes)}</span>
              {stats.quotaBytes > 0 && (
                <span className="text-muted-foreground">/ 上限 {formatBytes(stats.quotaBytes)}</span>
              )}
            </div>
            <p className="text-muted-foreground truncate">存储目录：{stats.downloadDir}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handlePickDir()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
            >
              <FolderOpen size={13} />
              更改目录
            </button>
            <input
              type="number"
              min="0"
              value={quotaGbInput}
              onChange={(e) => setQuotaGbInput(e.target.value)}
              placeholder="配额 GB (0=不限)"
              aria-label="离线配额上限 GB"
              className="w-28 px-2.5 py-1.5 bg-background border border-border rounded-lg focus-ring"
            />
            <button
              type="button"
              onClick={() => void handleSaveQuota()}
              className="px-3 py-1.5 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
            >
              应用配额
            </button>
          </div>
        </div>
      )}

      {loading && <p className="text-xs text-muted-foreground py-12 text-center">正在加载下载队列...</p>}

      {!loading && error && (
        <div role="alert" className="p-6 text-center text-xs text-destructive space-y-2 bg-card border border-border rounded-xl">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-1 bg-secondary text-foreground border border-border rounded-lg hover:bg-accent focus-ring"
          >
            重试
          </button>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="py-16 text-center text-muted-foreground text-xs bg-card border border-border rounded-xl">
          暂无离线缓存任务，可在电影或剧集详情页点击「离线缓存」或「缓存本季」添加。
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="space-y-2.5">
          {items.map((item) => {
            const pct =
              item.totalBytes > 0
                ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100))
                : item.status === 'completed'
                  ? 100
                  : 0;
            return (
              <div
                key={item.id}
                className="p-4 bg-card border border-border rounded-xl flex flex-col gap-2 text-xs"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-sm truncate">
                      {item.seriesName ? `${item.seriesName} · ` : ''}
                      {item.seasonNumber !== undefined && item.episodeNumber !== undefined
                        ? `S${String(item.seasonNumber).padStart(2, '0')}E${String(item.episodeNumber).padStart(2, '0')} `
                        : ''}
                      {item.title}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {STATUS_LABEL[item.status]} · {formatBytes(item.downloadedBytes)}
                      {item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)} (${pct}%)` : ''}
                    </p>
                    {item.errorMessage && (
                      <p className="text-[11px] text-destructive mt-0.5">{item.errorMessage}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {item.status === 'completed' && (
                      <button
                        type="button"
                        onClick={() => void handlePlayOffline(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
                      >
                        <Play size={12} fill="currentColor" />
                        离线播放
                      </button>
                    )}
                    {(item.status === 'downloading' || item.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => void handlePause(item.id)}
                        aria-label={`暂停 ${item.title}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
                      >
                        <Pause size={12} />
                        暂停
                      </button>
                    )}
                    {(item.status === 'paused' || item.status === 'failed') && (
                      <button
                        type="button"
                        onClick={() => void handleResume(item.id)}
                        aria-label={`继续 ${item.title}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-secondary border border-border rounded-lg hover:bg-accent focus-ring"
                      >
                        <Play size={12} />
                        {item.status === 'failed' ? '重试' : '继续'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRemove(item.id)}
                      aria-label={`删除 ${item.title}`}
                      className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg hover:bg-accent focus-ring"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className={`h-full transition-[width] duration-200 ${
                      item.status === 'failed'
                        ? 'bg-destructive'
                        : item.status === 'completed'
                          ? 'bg-emerald-500'
                          : 'bg-primary'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
