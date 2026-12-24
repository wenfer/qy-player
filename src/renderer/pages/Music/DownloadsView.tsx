import { CheckCircle2, Download, ExternalLink, FolderOpen, Loader2, Play, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { useOnlineMusicStore } from '../../stores/online-music-store';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { useToastStore } from '../../stores/toast-store';
import type { DownloadTask } from '../../../shared/types/lx-music';

function fmtBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DownloadsView() {
  const addToast = useToastStore((s) => s.addToast);
  const {
    downloadTasks,
    downloadDir,
    pickDownloadDir,
    openDownloadDir,
    cancelDownload,
    removeDownload,
    clearFinishedDownloads,
    showDownloadInFolder,
    startDownload,
  } = useOnlineMusicStore();
  const playDownloadedTrack = useMusicPlaybackStore((s) => s.playDownloadedTrack);

  const hasFinished = downloadTasks.some(
    (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled'
  );

  const handleRetry = async (task: DownloadTask) => {
    const res = await startDownload(task.track, task.quality);
    if (res.ok) {
      addToast(`已重新开始下载: ${task.track.name}`, 'info');
    } else {
      addToast(res.message || '重试失败', 'error');
    }
  };

  const handlePlayCompleted = async (task: DownloadTask) => {
    if (!task.filePath) return;
    try {
      await playDownloadedTrack(task.filePath, task.track);
    } catch (e) {
      addToast(e instanceof Error ? e.message : '播放失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 顶部下载目录信息与操作 */}
      <div className="p-3 bg-card border border-border/80 rounded-xl flex items-center justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <FolderOpen size={13} />
            <span>保存目录</span>
          </div>
          <div className="text-xs font-mono text-foreground truncate mt-0.5">
            {downloadDir || '加载中...'}
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            type="button"
            onClick={() => void pickDownloadDir()}
            className="px-2.5 py-1 text-xs rounded-lg border border-border hover:bg-secondary transition-colors focus-ring"
          >
            更改目录
          </button>
          <button
            type="button"
            onClick={() => void openDownloadDir()}
            className="px-2.5 py-1 text-xs rounded-lg border border-border hover:bg-secondary transition-colors focus-ring flex items-center gap-1"
          >
            <ExternalLink size={12} />
            打开
          </button>
          {hasFinished && (
            <button
              type="button"
              onClick={() => void clearFinishedDownloads()}
              className="px-2.5 py-1 text-xs rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors focus-ring"
            >
              清空已完成
            </button>
          )}
        </div>
      </div>

      {/* 任务列表 */}
      {downloadTasks.length === 0 ? (
        <div className="py-20 text-center text-xs text-muted-foreground space-y-2">
          <Download size={36} className="mx-auto opacity-20" />
          <p>暂无下载任务</p>
        </div>
      ) : (
        <div className="space-y-2">
          {downloadTasks.map((task) => {
            const isPending = task.status === 'pending';
            const isDownloading = task.status === 'downloading';
            const isCompleted = task.status === 'completed';
            const isFailed = task.status === 'failed';
            const isCancelled = task.status === 'cancelled';

            return (
              <div
                key={task.id}
                className="p-3 bg-card border border-border/70 rounded-xl space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-foreground truncate">
                        {task.track.name}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.2 rounded font-mono uppercase bg-secondary text-primary font-medium">
                        {task.quality}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                      {task.track.singer} {task.track.album ? `· ${task.track.album}` : ''}
                    </div>
                  </div>

                  {/* 状态与动作按钮 */}
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {isPending && (
                      <span className="text-[11px] text-muted-foreground">等待中</span>
                    )}
                    {isDownloading && (
                      <span className="text-[11px] font-mono text-primary flex items-center gap-1">
                        <Loader2 size={12} className="animate-spin" />
                        {task.speed}
                      </span>
                    )}
                    {isCompleted && (
                      <span className="text-[11px] text-emerald-500 flex items-center gap-1 font-medium">
                        <CheckCircle2 size={13} />
                        已完成
                      </span>
                    )}
                    {isFailed && (
                      <span className="text-[11px] text-destructive flex items-center gap-1 font-medium">
                        <XCircle size={13} />
                        失败
                      </span>
                    )}
                    {isCancelled && (
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                        已取消
                      </span>
                    )}

                    {(isPending || isDownloading) && (
                      <button
                        type="button"
                        onClick={() => void cancelDownload(task.id)}
                        className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-secondary text-xs focus-ring"
                        title="取消下载"
                      >
                        取消
                      </button>
                    )}
                    {(isFailed || isCancelled) && (
                      <button
                        type="button"
                        onClick={() => void handleRetry(task)}
                        className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary focus-ring"
                        title="重新下载"
                        aria-label="重新下载"
                      >
                        <RefreshCw size={13} />
                      </button>
                    )}
                    {isCompleted && task.filePath && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handlePlayCompleted(task)}
                          className="p-1 rounded text-muted-foreground hover:text-primary hover:bg-secondary focus-ring"
                          title="播放"
                          aria-label="播放"
                        >
                          <Play size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void showDownloadInFolder(task.filePath!)}
                          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary focus-ring"
                          title="在文件夹中显示"
                          aria-label="在文件夹中显示"
                        >
                          <FolderOpen size={13} />
                        </button>
                      </>
                    )}
                    {(isCompleted || isFailed || isCancelled) && (
                      <button
                        type="button"
                        onClick={() => void removeDownload(task.id)}
                        className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-secondary focus-ring"
                        title="移除"
                        aria-label="移除"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {/* 进度条 */}
                <div className="space-y-1">
                  <div className="w-full bg-secondary h-1.5 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-[width] duration-200 ${
                        isCompleted
                          ? 'bg-emerald-500'
                          : isFailed
                            ? 'bg-destructive'
                            : 'bg-primary'
                      }`}
                      style={{ width: `${task.progress}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground font-mono">
                    <span>
                      {task.downloadedBytes > 0 ? fmtBytes(task.downloadedBytes) : '0 B'}
                      {task.totalBytes > 0 ? ` / ${fmtBytes(task.totalBytes)}` : ''}
                    </span>
                    <span>{task.progress}%</span>
                  </div>
                </div>

                {task.error && (
                  <div className="text-[10px] text-destructive bg-destructive/10 px-2 py-1 rounded">
                    错误: {task.error}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
