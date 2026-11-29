import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { History, Trash2, Play, Clock, Film, X } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { getServerMap, buildImageUrl, findServerByType } from '../../utils/server-images';
import { formatDuration } from '../../utils/format';

interface HistoryRecord {
  media_type: string;
  media_id: string;
  title: string;
  poster_url?: string;
  path?: string;
  position: number;
  duration?: number;
  watched_at: number;
  series_name?: string;
  season_number?: number;
  episode_number?: number;
  server_id?: number | null;
  serverName?: string;
  /** Computed at load time from the owning server - not stored in the DB. */
  imageUrl?: string;
}

function formatWatchedAt(timestamp: number): string {
  const now = Date.now() / 1000;
  const diff = now - timestamp;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 172800) return '昨天';
  const date = new Date(timestamp * 1000);
  return `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
}

function getProgressPercent(position: number, duration?: number): number {
  if (!duration || duration <= 0) return 0;
  const pct = (position / duration) * 100;
  return Math.min(Math.max(pct, 0), 100);
}

function isOnlineServerType(mediaType: string): mediaType is 'jellyfin' | 'emby' {
  return mediaType === 'jellyfin' || mediaType === 'emby';
}

function isRemoteTreeType(mediaType: string): mediaType is 'openlist' | 'webdav-tree' | '115' {
  return mediaType === 'openlist' || mediaType === 'webdav-tree' || mediaType === '115';
}

function parseColonMediaId(mediaId: string): { sourceId: number; itemPath: string } | null {
  const sep = mediaId.indexOf(':');
  if (sep <= 0) return null;
  const sourceId = Number(mediaId.slice(0, sep));
  const itemPath = mediaId.slice(sep + 1);
  if (!Number.isInteger(sourceId) || sourceId <= 0 || itemPath.length === 0) return null;
  return { sourceId, itemPath };
}

function formatHistorySourceLabel(mediaType: string): string {
  switch (mediaType) {
    case 'local':
      return '本地';
    case 'emby':
      return 'Emby';
    case 'jellyfin':
      return 'Jellyfin';
    case 'webdav':
    case 'webdav-tree':
      return 'WebDAV';
    case 'openlist':
      return 'OpenList';
    case '115':
      return '115 云盘';
    default:
      return mediaType;
  }
}

export default function HistoryPage() {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  /**
   * 加载失败要显式呈现（不再把失败显示成"暂无观看记录"——那会让人以为
   * 历史真的被清空了）。
   */
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [data, serverMap] = await Promise.all([
        window.electronAPI.getRecentlyPlayed(100),
        getServerMap(),
      ]);
      const servers = [...serverMap.values()];
      // Online items: resolve the image from the owning server on the fly
      // (no tag needed - the server returns its current primary image).
      const mapped = (data as HistoryRecord[]).map((r) => {
        if (!isOnlineServerType(r.media_type)) return { ...r, imageUrl: undefined };
        const hasExactId =
          typeof r.server_id === 'number' && Number.isInteger(r.server_id) && r.server_id > 0;
        const byId = hasExactId ? serverMap.get(r.server_id as number) : undefined;
        const server = hasExactId
          ? byId && byId.type === r.media_type
            ? byId
            : undefined
          : findServerByType(servers, r.media_type);
        return {
          ...r,
          serverName: server?.name,
          imageUrl: server
            ? buildImageUrl(serverMap, server.id, r.media_type, r.media_id, 'Primary', undefined, 200)
            : undefined,
        };
      });
      setRecords(mapped);
    } catch (err) {
      const message = err instanceof Error ? err.message : '未知错误';
      setLoadError(message);
      addToast(`加载历史记录失败: ${message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleClearAll = useCallback(async () => {
    if (!window.confirm('确定要清空所有观看历史吗？此操作不可恢复。')) return;
    try {
      await window.electronAPI.clearHistory();
      setRecords([]);
      addToast('已清空观看历史', 'success');
    } catch (err) {
      addToast(`清空失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  }, [addToast]);

  const handleDelete = useCallback(async (record: HistoryRecord) => {
    try {
      await window.electronAPI.deleteHistoryItem(record.media_type, record.media_id);
      setRecords((prev) => prev.filter((r) => !(r.media_type === record.media_type && r.media_id === record.media_id)));
      addToast('已删除记录', 'success');
    } catch (err) {
      addToast(`删除失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  }, [addToast]);

  // QYP4-003：优先使用 Migration 015 落库的 server_id 精确路由；
  // 记录已指定 server_id 时绝不穿透到同类型其他服务器，历史存量记录无 server_id 时再退回同类型单服匹配。
  const resolveHistoryServer = useCallback(
    async (
      mediaType: 'jellyfin' | 'emby',
      recordServerId?: number | null
    ): Promise<
      { status: 'ok'; serverId: number } | { status: 'server_missing' } | { status: 'ambiguous' }
    > => {
      const serverMap = await getServerMap();
      if (typeof recordServerId === 'number' && Number.isInteger(recordServerId) && recordServerId > 0) {
        const exact = serverMap.get(recordServerId);
        if (exact && exact.is_active && exact.type === mediaType) {
          return { status: 'ok', serverId: exact.id };
        }
        return { status: 'server_missing' };
      }
      const matches = Array.from(serverMap.values()).filter((s) => s.is_active && s.type === mediaType);
      return matches.length === 1
        ? { status: 'ok', serverId: matches[0].id }
        : { status: 'ambiguous' };
    },
    []
  );

  const navigateOnlineDetail = useCallback(
    async (record: HistoryRecord, mediaType: 'jellyfin' | 'emby') => {
      const resolved = await resolveHistoryServer(mediaType, record.server_id);
      if (resolved.status === 'server_missing') {
        addToast('该记录所属的服务器已禁用或已被移除，无法打开详情', 'warning');
        return;
      }
      if (resolved.status === 'ambiguous') {
        addToast('无法确定该记录的服务器，请从媒体库进入播放', 'warning');
        return;
      }
      navigate(`/detail/${mediaType}/${resolved.serverId}/${encodeURIComponent(record.media_id)}`);
    },
    [navigate, addToast, resolveHistoryServer]
  );

  const handlePlay = useCallback(async (record: HistoryRecord) => {
    const finished = record.duration ? record.position / record.duration > 0.9 : false;
    const start = !finished && record.position > 5 ? Math.floor(record.position) : undefined;

    if (record.media_type === 'local') {
      const targetPath = record.path || record.media_id;
      if (!targetPath) {
        addToast('本地文件路径缺失，无法播放', 'warning');
        return;
      }
      try {
        await window.electronAPI.playerLoadFile(targetPath, start);
        addToast(`开始播放: ${record.title}`, 'success');
      } catch (err) {
        addToast(`播放失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
      }
      return;
    }

    if (isRemoteTreeType(record.media_type)) {
      const parsed = parseColonMediaId(record.media_id);
      if (!parsed) {
        addToast('无法识别该记录的远程路径，请从对应媒体库进入播放', 'warning');
        return;
      }
      if (typeof window.electronAPI.resolvePlayback !== 'function') {
        addToast('当前环境不支持直接播放远程挂载，请从媒体库进入播放', 'warning');
        return;
      }
      try {
        const res = (await window.electronAPI.resolvePlayback(
          { provider: record.media_type, sourceId: parsed.sourceId, itemId: parsed.itemPath },
          {}
        )) as {
          ok: boolean;
          data?: {
            url: string;
            streamSessionId?: string;
            mediaContext?: Parameters<typeof window.electronAPI.playerLoadFile>[3];
          };
          error?: { message?: string };
        };
        if (!res?.ok || !res.data) {
          addToast(res?.error?.message ?? '解析远程播放地址失败', 'error');
          return;
        }
        await window.electronAPI.playerLoadFile(
          res.data.url,
          start ?? 0,
          undefined,
          res.data.mediaContext,
          res.data.streamSessionId
        );
        addToast(`开始播放: ${record.title}`, 'success');
      } catch (err) {
        addToast(`播放失败: ${err instanceof Error ? err.message : '未知错误'}`, 'error');
      }
      return;
    }

    if (record.media_type === 'webdav') {
      const parsed = parseColonMediaId(record.media_id);
      if (parsed) {
        navigate(`/browse/${parsed.sourceId}`);
      } else {
        addToast('无法定位该 WebDAV 条目，请从媒体库进入播放', 'warning');
      }
      return;
    }

    if (isOnlineServerType(record.media_type)) {
      await navigateOnlineDetail(record, record.media_type);
      return;
    }

    addToast('暂不支持从观看历史直接打开该来源，请从对应媒体库进入', 'warning');
  }, [navigate, addToast, navigateOnlineDetail]);

  const handleClickTitle = useCallback(async (record: HistoryRecord) => {
    if (record.media_type === 'local') {
      await handlePlay(record);
      return;
    }

    if (isRemoteTreeType(record.media_type)) {
      const parsed = parseColonMediaId(record.media_id);
      if (!parsed) {
        addToast('无法定位该远程目录，请从对应媒体库进入', 'warning');
        return;
      }
      const parts = parsed.itemPath.split('/');
      parts.pop();
      const dir = parts.join('/') || '/';
      navigate(`/remote/${record.media_type}/${parsed.sourceId}?dir=${encodeURIComponent(dir)}`);
      return;
    }

    if (record.media_type === 'webdav') {
      const parsed = parseColonMediaId(record.media_id);
      if (parsed) {
        navigate(`/browse/${parsed.sourceId}`);
      } else {
        addToast('无法定位该 WebDAV 条目，请从媒体库进入', 'warning');
      }
      return;
    }

    if (isOnlineServerType(record.media_type)) {
      await navigateOnlineDetail(record, record.media_type);
      return;
    }

    addToast('暂不支持从观看历史直接打开该来源，请从对应媒体库进入', 'warning');
  }, [navigate, handlePlay, addToast, navigateOnlineDetail]);

  return (
    <div className="px-6 py-5 max-w-4xl">
      <header className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <History size={20} className="text-muted-foreground" />
          <div>
            <h1 className="text-xl font-bold tracking-tight">观看历史</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {records.length > 0 ? `共 ${records.length} 条记录` : '暂无记录'}
            </p>
          </div>
        </div>
        {records.length > 0 && (
          <button
            onClick={handleClearAll}
            className="flex items-center gap-1.5 px-3 py-2 text-sm text-destructive border border-destructive/30 rounded-lg hover:bg-destructive/10 transition-colors focus-ring"
          >
            <Trash2 size={14} />
            清空历史
          </button>
        )}
      </header>

      {loadError ? (
        <div role="alert" className="flex flex-col items-center justify-center py-20 text-center">
          <X size={40} className="text-destructive mb-4" />
          <h2 className="text-lg font-semibold mb-1">没能加载观看历史</h2>
          <p className="text-sm text-muted-foreground mb-4">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadHistory()}
            className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring"
          >
            重试
          </button>
        </div>
      ) : loading ? (
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 p-3 rounded-lg bg-card border border-border animate-pulse">
              <div className="w-16 h-10 rounded bg-muted flex-shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 bg-muted rounded w-1/3" />
                <div className="h-3 bg-muted rounded w-1/4" />
              </div>
            </div>
          ))}
        </div>
      ) : records.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20">
          <Film size={48} className="text-muted-foreground mb-4" />
          <h2 className="text-lg font-semibold mb-1">暂无观看记录</h2>
          <p className="text-sm text-muted-foreground">观看过的影片会出现在这里</p>
        </div>
      ) : (
        <div className="space-y-2">
          {records.map((record) => {
            const progress = getProgressPercent(record.position, record.duration);
            const baseLabel = formatHistorySourceLabel(record.media_type);
            const serverLabel = record.serverName ? `${baseLabel} · ${record.serverName}` : baseLabel;

            return (
              <div
                key={`${record.media_type}-${record.media_id}`}
                className="group flex items-center gap-3 p-2 bg-card border border-border rounded-lg hover:border-primary/30 transition-colors"
              >
                {/* Thumbnail */}
                <button
                  onClick={() => handleClickTitle(record)}
                  className="relative w-16 h-10 rounded-md overflow-hidden bg-muted flex-shrink-0 focus-ring"
                >
                  {record.imageUrl ? (
                    <img
                      src={record.imageUrl}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                      <Film size={16} />
                    </div>
                  )}
                </button>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <button
                    onClick={() => handleClickTitle(record)}
                    className="text-sm font-medium truncate hover:text-primary transition-colors text-left"
                  >
                    {record.series_name
                      ? `${record.series_name} - ${
                          record.season_number !== undefined && record.season_number > 0
                            ? `S${record.season_number.toString().padStart(2, '0')}E${record.episode_number?.toString().padStart(2, '0') ?? '??'}`
                            : `E${record.episode_number?.toString().padStart(2, '0') ?? '??'}`
                        }${record.title && record.title !== record.series_name ? ` - ${record.title}` : ''}`
                      : record.title}
                  </button>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                    <span className="px-1.5 py-0.5 bg-muted rounded text-[10px]">{serverLabel}</span>
                    <span className="flex items-center gap-1">
                      <Clock size={10} />
                      {formatWatchedAt(record.watched_at)}
                    </span>
                    {record.duration !== undefined && record.duration > 0 && (
                      <span>
                        进度 {formatDuration(record.position)} / {formatDuration(record.duration)}
                      </span>
                    )}
                  </div>
                  {/* Progress bar */}
                  {progress > 0 && (
                    <div className="mt-2 h-1 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-primary rounded-full"
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                  )}
                </div>

                {/* Actions：键盘聚焦时也要显形（group-focus-within） */}
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                  <button
                    onClick={() => handlePlay(record)}
                    className="p-2 rounded-lg hover:bg-accent transition-colors focus-ring"
                    aria-label={`播放 ${record.title}`}
                    title="播放"
                  >
                    <Play size={14} />
                  </button>
                  <button
                    onClick={() => handleDelete(record)}
                    className="p-2 rounded-lg hover:bg-accent text-muted-foreground hover:text-destructive transition-colors focus-ring"
                    aria-label={`删除记录 ${record.title}`}
                    title="删除记录"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
