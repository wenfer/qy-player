import { useCallback, useEffect, useState } from 'react';
import { Captions, Download, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';

interface RemoteSubtitleCandidate {
  Id: string;
  Name?: string;
  Format?: string;
  Language?: string;
  ProviderName?: string;
  DownloadCount?: number;
  IsHashMatch?: boolean;
}

interface AttachedLocalSub {
  id: string;
  title: string;
  format: string;
}

export default function OnlineSubtitlePanel({
  serverType,
  serverId,
  itemId,
}: {
  serverType: string;
  serverId: number;
  itemId: string;
}) {
  const addToast = useToastStore((s) => s.addToast);
  const [lang, setLang] = useState('zho');
  const [searching, setSearching] = useState(false);
  const [remoteResults, setRemoteResults] = useState<RemoteSubtitleCandidate[] | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [localSubs, setLocalSubs] = useState<AttachedLocalSub[]>([]);
  const [attaching, setAttaching] = useState(false);

  const loadLocalSubs = useCallback(async () => {
    if (typeof window.electronAPI?.listOnlineLocalSubtitles !== 'function') return;
    try {
      const res = (await window.electronAPI.listOnlineLocalSubtitles(
        serverType,
        serverId,
        itemId
      )) as { ok: boolean; data?: AttachedLocalSub[] };
      if (res?.ok && Array.isArray(res.data)) {
        setLocalSubs(res.data);
      }
    } catch {
      setLocalSubs([]);
    }
  }, [serverType, serverId, itemId]);

  useEffect(() => {
    void loadLocalSubs();
  }, [loadLocalSubs]);

  const handleSearchRemote = useCallback(async () => {
    if (typeof window.electronAPI?.searchRemoteSubtitles !== 'function') return;
    setSearching(true);
    try {
      const res = (await window.electronAPI.searchRemoteSubtitles(serverId, itemId, lang)) as {
        ok: boolean;
        data?: RemoteSubtitleCandidate[];
        error?: { message: string };
      };
      if (res?.ok && Array.isArray(res.data)) {
        setRemoteResults(res.data);
        if (res.data.length === 0) {
          addToast('服务端未找到匹配字幕', 'info');
        }
      } else {
        addToast(res?.error?.message ?? '搜索远程字幕失败', 'error');
      }
    } catch {
      addToast('搜索远程字幕失败', 'error');
    } finally {
      setSearching(false);
    }
  }, [serverId, itemId, lang, addToast]);

  const handleDownloadRemote = useCallback(
    async (subtitleId: string) => {
      if (typeof window.electronAPI?.downloadRemoteSubtitle !== 'function') return;
      setDownloadingId(subtitleId);
      try {
        const res = (await window.electronAPI.downloadRemoteSubtitle(serverId, itemId, subtitleId)) as {
          ok: boolean;
          error?: { message: string };
        };
        if (res?.ok) {
          addToast('字幕已下载至媒体服务器', 'success');
        } else {
          addToast(res?.error?.message ?? '下载字幕失败', 'error');
        }
      } catch {
        addToast('下载字幕失败', 'error');
      } finally {
        setDownloadingId(null);
      }
    },
    [serverId, itemId, addToast]
  );

  const handleAttachLocal = useCallback(async () => {
    if (
      typeof window.electronAPI?.pickSubtitleFile !== 'function' ||
      typeof window.electronAPI?.attachOnlineLocalSubtitle !== 'function'
    ) {
      return;
    }
    setAttaching(true);
    try {
      const sourcePath = await window.electronAPI.pickSubtitleFile();
      if (!sourcePath) return;
      const res = (await window.electronAPI.attachOnlineLocalSubtitle({
        serverType,
        serverId,
        itemId,
        sourcePath,
      })) as { ok: boolean; error?: { message: string } };
      if (res?.ok) {
        addToast('本地外挂字幕已挂载', 'success');
        await loadLocalSubs();
      } else {
        addToast(res?.error?.message ?? '挂载字幕失败', 'error');
      }
    } catch {
      addToast('挂载字幕失败', 'error');
    } finally {
      setAttaching(false);
    }
  }, [serverType, serverId, itemId, addToast, loadLocalSubs]);

  const handleRemoveLocal = useCallback(
    async (subId: string) => {
      if (typeof window.electronAPI?.removeOnlineLocalSubtitle !== 'function') return;
      const prev = localSubs;
      setLocalSubs((s) => s.filter((item) => item.id !== subId));
      try {
        const res = (await window.electronAPI.removeOnlineLocalSubtitle(
          serverType,
          serverId,
          itemId,
          subId
        )) as { ok: boolean };
        if (!res?.ok) {
          setLocalSubs(prev);
          addToast('移除字幕失败', 'error');
        }
      } catch {
        setLocalSubs(prev);
        addToast('移除字幕失败', 'error');
      }
    },
    [localSubs, serverType, serverId, itemId, addToast]
  );

  if (!Number.isInteger(serverId) || serverId <= 0) return null;

  return (
    <section className="mt-8 bg-card border border-border rounded-xl p-4 space-y-3" aria-label="外挂与远程字幕">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          <Captions size={15} className="text-muted-foreground" />
          外挂与远程字幕
        </h3>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label="远程字幕语言"
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            className="bg-secondary text-foreground text-xs rounded-lg px-2 py-1 border border-border focus-ring"
          >
            <option value="zho">中文 (zho)</option>
            <option value="eng">英文 (eng)</option>
            <option value="jpn">日文 (jpn)</option>
          </select>
          <button
            type="button"
            onClick={() => void handleSearchRemote()}
            disabled={searching}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-secondary border border-border rounded-lg hover:bg-accent transition-colors focus-ring disabled:opacity-50"
          >
            {searching ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
            搜索远程字幕
          </button>
          <button
            type="button"
            onClick={() => void handleAttachLocal()}
            disabled={attaching}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring disabled:opacity-50"
          >
            {attaching ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            挂载本地字幕
          </button>
        </div>
      </div>

      {localSubs.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">已挂载本地字幕（起播自动加载）</div>
          {localSubs.map((sub) => (
            <div
              key={sub.id}
              className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-secondary/50 border border-border text-xs"
            >
              <span className="truncate">
                {sub.title}{' '}
                <span className="text-[10px] uppercase text-muted-foreground">.{sub.format}</span>
              </span>
              <button
                type="button"
                onClick={() => void handleRemoveLocal(sub.id)}
                aria-label={`移除字幕 ${sub.title}`}
                className="p-1 text-muted-foreground hover:text-destructive rounded transition-colors focus-ring"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {remoteResults && remoteResults.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            服务器远程字幕结果（{remoteResults.length}）
          </div>
          <div className="max-h-56 overflow-y-auto space-y-1.5">
            {remoteResults.map((cand) => (
              <div
                key={cand.Id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-secondary/40 border border-border text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium truncate">{cand.Name || cand.Id}</div>
                  <div className="text-[10px] text-muted-foreground flex items-center gap-2">
                    {cand.Format && <span className="uppercase">{cand.Format}</span>}
                    {cand.ProviderName && <span>{cand.ProviderName}</span>}
                    {cand.IsHashMatch && <span className="text-emerald-500">精确匹配</span>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDownloadRemote(cand.Id)}
                  disabled={downloadingId === cand.Id}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-card border border-border rounded-md hover:bg-accent text-[11px] flex-shrink-0 focus-ring disabled:opacity-50"
                >
                  {downloadingId === cand.Id ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Download size={11} />
                  )}
                  下载到服务器
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
