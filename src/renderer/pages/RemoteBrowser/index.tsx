import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Folder,
  FileText,
  Loader2,
  Music,
  Play,
  RefreshCw,
  Search,
  Subtitles,
} from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

interface RemoteTreeEntry {
  name: string;
  path: string;
  isDir: boolean;
  kind: 'dir' | 'video' | 'audio' | 'subtitle' | 'nfo' | 'other';
  size: number;
  modified?: string;
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function RemoteBrowser() {
  const { provider = 'openlist', sourceId: rawSourceId } = useParams<{
    provider: string;
    sourceId: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);

  const sourceId = Number(rawSourceId);
  const remoteProvider = (
    provider === 'webdav-tree' || provider === '115' ? provider : 'openlist'
  ) as 'openlist' | 'webdav-tree' | '115';
  const currentDir = searchParams.get('dir') || (remoteProvider === 'webdav-tree' ? '' : '/');

  const [entries, setEntries] = useState<RemoteTreeEntry[]>([]);
  const allEntriesRef = useRef<RemoteTreeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [searching, setSearching] = useState(false);

  const loadDir = useCallback(async () => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) return;
    setLoading(true);
    setError(null);
    try {
      const res = (await window.electronAPI.listRemoteTree({
        provider: remoteProvider,
        sourceId,
        dirPath: currentDir,
      })) as {
        ok: boolean;
        data?: { path: string; entries: RemoteTreeEntry[] };
        error?: { message: string };
      };
      if (!res?.ok || !res.data) {
        throw new Error(res?.error?.message ?? '加载远程目录失败');
      }
      allEntriesRef.current = res.data.entries;
      setEntries(res.data.entries);
    } catch (e) {
      allEntriesRef.current = [];
      setError(e instanceof Error ? e.message : '加载远程目录失败');
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [remoteProvider, sourceId, currentDir]);

  useEffect(() => {
    void loadDir();
  }, [loadDir]);

  const breadcrumbs = useMemo(() => {
    const clean = currentDir.replace(/^\/+|\/+$/g, '');
    if (!clean) return [];
    const parts = clean.split('/').filter(Boolean);
    return parts.map((label, i) => {
      const joined = parts.slice(0, i + 1).join('/');
      return {
        label,
        path: remoteProvider === 'webdav-tree' ? joined : `/${joined}`,
      };
    });
  }, [currentDir, remoteProvider]);

  const openDir = useCallback(
    (dir: string) => {
      setSearchParams(dir ? { dir } : {});
    },
    [setSearchParams]
  );

  const handlePlay = useCallback(
    async (entry: RemoteTreeEntry) => {
      setPlayingPath(entry.path);
      try {
        const res = (await window.electronAPI.resolvePlayback(
          { provider: remoteProvider, sourceId, itemId: entry.path },
          {}
        )) as {
          ok: boolean;
          data?: {
            url: string;
            streamSessionId?: string;
            startPosition: number;
            mediaContext: {
              mediaType: string;
              mediaId: string;
              title?: string;
              sidecarSubtitles?: string[];
            };
          };
          error?: { message: string };
        };
        if (!res?.ok || !res.data) {
          addToast(res?.error?.message ?? '解析远程播放地址失败', 'error');
          return;
        }
        const resolved = res.data;
        await window.electronAPI.playerLoadFile(
          resolved.url,
          resolved.startPosition > 30 ? resolved.startPosition : 0,
          undefined,
          resolved.mediaContext,
          resolved.streamSessionId
        );
        addToast(`开始播放 ${resolved.mediaContext.title || entry.name}`, 'success');
      } catch (e) {
        addToast(e instanceof Error ? e.message : '播放失败', 'error');
      } finally {
        setPlayingPath(null);
      }
    },
    [remoteProvider, sourceId, addToast]
  );

  const handleSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const kw = searchTerm.trim();
      if (!kw) {
        void loadDir();
        return;
      }
      if (remoteProvider === 'webdav-tree') {
        setEntries(allEntriesRef.current.filter((it) => it.name.toLowerCase().includes(kw.toLowerCase())));
        return;
      }
      setSearching(true);
      setError(null);
      try {
        const res = (await window.electronAPI.searchRemoteTree({
          provider: remoteProvider,
          sourceId,
          keyword: kw,
          dirPath: currentDir,
        })) as {
          ok: boolean;
          data?: RemoteTreeEntry[];
          error?: { message: string };
        };
        if (!res?.ok || !Array.isArray(res.data)) {
          throw new Error(res?.error?.message ?? '搜索失败');
        }
        setEntries(res.data);
      } catch (err) {
        setError(err instanceof Error ? err.message : '搜索失败');
      } finally {
        setSearching(false);
      }
    },
    [searchTerm, remoteProvider, sourceId, currentDir, loadDir]
  );

  const subtitleNames = useMemo(
    () => new Set(entries.filter((e) => e.kind === 'subtitle').map((e) => e.name.toLowerCase())),
    [entries]
  );

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/media-sources')}
            className="p-1.5 rounded-lg border border-border hover:bg-accent transition-colors focus-ring"
            aria-label="返回媒体库"
          >
            <ChevronLeft size={16} />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold truncate">
              {remoteProvider === 'openlist'
                ? 'OpenList / AList 目录直览'
                : remoteProvider === '115'
                  ? '115 云盘目录浏览'
                  : 'WebDAV 免扫目录直览'}
            </h1>
            <nav aria-label="面包屑导航" className="flex items-center gap-1 text-xs text-muted-foreground flex-wrap mt-0.5">
              <button
                type="button"
                onClick={() => openDir(remoteProvider === 'webdav-tree' ? '' : '/')}
                className="hover:text-foreground focus-ring rounded px-1"
              >
                根目录
              </button>
              {breadcrumbs.map((bc) => (
                <span key={bc.path} className="inline-flex items-center gap-1">
                  <ChevronRight size={11} />
                  <button
                    type="button"
                    onClick={() => openDir(bc.path)}
                    className="hover:text-foreground focus-ring rounded px-1"
                  >
                    {bc.label}
                  </button>
                </span>
              ))}
            </nav>
          </div>
        </div>

        <form onSubmit={(e) => void handleSearch(e)} className="flex items-center gap-2">
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="搜索当前目录…"
              className="pl-8 pr-2.5 py-1.5 text-xs bg-card border border-border rounded-lg focus-ring w-48"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadDir()}
            aria-label="刷新目录"
            className="p-1.5 rounded-lg border border-border hover:bg-accent transition-colors focus-ring"
          >
            <RefreshCw size={14} className={loading || searching ? 'animate-spin' : ''} />
          </button>
        </form>
      </div>

      {error && (
        <div role="alert" className="mb-4 p-3 rounded-xl bg-destructive/10 text-destructive text-xs flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => void loadDir()} className="underline focus-ring rounded">
            重试
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 size={18} className="animate-spin" />
          正在读取远程目录…
        </div>
      ) : entries.length === 0 && !error ? (
        <div className="py-16 text-center text-sm text-muted-foreground bg-card border border-border rounded-xl">
          当前目录为空
        </div>
      ) : (
        <div className="bg-card border border-border rounded-xl divide-y divide-border/60 overflow-hidden">
          {entries.map((entry) => {
            const stem = entry.name.replace(/\.[^/.]+$/, '').toLowerCase();
            const hasSub =
              entry.kind === 'video' &&
              Array.from(subtitleNames).some((s) => s.startsWith(stem));
            const isPlayingThis = playingPath === entry.path;
            return (
              <div
                key={entry.path}
                className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-secondary/40 transition-colors text-sm"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (entry.isDir) {
                      openDir(entry.path);
                    } else if (entry.kind === 'video' || entry.kind === 'audio') {
                      void handlePlay(entry);
                    }
                  }}
                  disabled={(!entry.isDir && entry.kind !== 'video' && entry.kind !== 'audio') || isPlayingThis}
                  className="flex items-center gap-3 min-w-0 flex-1 text-left focus-ring rounded disabled:opacity-60"
                >
                  {entry.isDir ? (
                    <Folder size={16} className="text-primary flex-shrink-0" />
                  ) : entry.kind === 'video' ? (
                    <Film size={16} className="text-emerald-500 flex-shrink-0" />
                  ) : entry.kind === 'audio' ? (
                    <Music size={16} className="text-amber-500 flex-shrink-0" />
                  ) : entry.kind === 'subtitle' ? (
                    <Subtitles size={16} className="text-muted-foreground flex-shrink-0" />
                  ) : (
                    <FileText size={16} className="text-muted-foreground flex-shrink-0" />
                  )}
                  <span className="truncate font-medium">{entry.name}</span>
                  {hasSub && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] flex-shrink-0">
                      含同目录字幕
                    </span>
                  )}
                </button>
                <div className="flex items-center gap-3 flex-shrink-0 text-xs text-muted-foreground">
                  {entry.size > 0 && <span className="font-mono">{formatSize(entry.size)}</span>}
                  {(entry.kind === 'video' || entry.kind === 'audio') && (
                    <button
                      type="button"
                      onClick={() => void handlePlay(entry)}
                      disabled={isPlayingThis}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs focus-ring disabled:opacity-50"
                    >
                      {isPlayingThis ? <Loader2 size={12} className="animate-spin" /> : <Play size={11} fill="currentColor" />}
                      播放
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
