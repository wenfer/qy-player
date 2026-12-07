import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, FileCode, Globe, Loader2, Music, Play, Search, SlidersHorizontal, X } from 'lucide-react';
import { useOnlineMusicStore } from '../../stores/online-music-store';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { useToastStore } from '../../stores/toast-store';
import type { LXMusicSourceType, LXQuality, OnlineMusicItem } from '../../../shared/types/lx-music';

const PLATFORMS: Array<{ id: LXMusicSourceType | 'all'; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'wy', label: '网易云' },
  { id: 'tx', label: 'QQ音乐' },
  { id: 'kw', label: '酷我' },
];

const QUALITIES: Array<{ id: LXQuality; label: string; desc: string }> = [
  { id: '128k', label: '标准 128k', desc: 'MP3 · 约 3-4 MB' },
  { id: '320k', label: '极高 320k', desc: 'MP3 · 约 8-10 MB' },
  { id: 'flac', label: '无损 FLAC', desc: 'FLAC · 约 25-40 MB' },
  { id: 'flac24bit', label: 'Hi-Res 24bit', desc: 'FLAC · 约 80-120 MB' },
];

function fmtDuration(sec: number): string {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function OnlineMusicView() {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const {
    searchKeyword,
    platform,
    isSearching,
    searchError,
    searchResults,
    sourceStatus,
    setSearchKeyword,
    setPlatform,
    search,
    startDownload,
    pickLocalSource,
  } = useOnlineMusicStore();

  const playDirectOnlineTrack = useMusicPlaybackStore((s) => s.playDirectOnlineTrack);
  const [loadingTrackId, setLoadingTrackId] = useState<string | null>(null);
  const [downloadModalTrack, setDownloadModalTrack] = useState<OnlineMusicItem | null>(null);

  useEffect(() => {
    if (!downloadModalTrack) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDownloadModalTrack(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [downloadModalTrack]);

  const handleSearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!searchKeyword.trim()) return;
    void search(searchKeyword.trim(), platform);
  };

  const handlePlay = async (item: OnlineMusicItem) => {
    setLoadingTrackId(item.id);
    try {
      await playDirectOnlineTrack(item, '320k');
      addToast(`正在播放: ${item.name}`, 'info');
    } catch (e) {
      addToast(e instanceof Error ? e.message : '播放失败', 'error');
    } finally {
      setLoadingTrackId(null);
    }
  };

  const handleSelectQualityDownload = async (quality: LXQuality) => {
    if (!downloadModalTrack) return;
    const track = downloadModalTrack;
    setDownloadModalTrack(null);
    const res = await startDownload(track, quality);
    if (res.ok) {
      addToast(`已加入下载: ${track.name} (${quality})`, 'success');
    } else {
      addToast(res.message || '启动下载失败', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* 音源状态微条与快速导入入口 */}
      <div
        className={`px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 ${
          sourceStatus && !sourceStatus.enabled
            ? 'bg-destructive/10 border-destructive/20 text-destructive'
            : 'bg-card/60 border-border/80 text-muted-foreground'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full flex-shrink-0 ${
              sourceStatus && !sourceStatus.enabled
                ? 'bg-destructive'
                : sourceStatus?.inited
                  ? 'bg-emerald-500'
                  : sourceStatus?.error
                    ? 'bg-destructive'
                    : 'bg-amber-500'
            }`}
          />
          <span className="truncate">
            {sourceStatus && !sourceStatus.enabled
              ? '在线音源当前已停用'
              : sourceStatus?.inited
                ? `当前音源：${sourceStatus.metadata?.name || '内置聚合音源'}${sourceStatus.metadata?.version ? ` v${sourceStatus.metadata.version}` : ''}`
                : sourceStatus?.error
                  ? `音源异常：${sourceStatus.error}`
                  : '正在初始化在线音源...'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            type="button"
            onClick={async () => {
              const res = await pickLocalSource();
              if (res.ok) addToast('本地音源加载成功', 'success');
              else if (res.message) addToast(res.message, 'error');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-secondary border border-border text-foreground hover:bg-accent text-[11px] focus-ring"
          >
            <FileCode size={12} />
            导入 .js 音源
          </button>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-background/80 border border-border text-foreground hover:bg-accent text-[11px] focus-ring"
          >
            <SlidersHorizontal size={12} />
            管理音源
          </button>
        </div>
      </div>

      {/* 搜索栏 */}
      <form onSubmit={handleSearchSubmit} className="flex gap-2">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            placeholder="搜索歌曲名、歌手、专辑..."
            className="w-full bg-secondary/80 border border-border/60 rounded-xl pl-9 pr-9 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary text-foreground placeholder:text-muted-foreground"
          />
          {searchKeyword && (
            <button
              type="button"
              onClick={() => setSearchKeyword('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={isSearching || !searchKeyword.trim()}
          className="px-4 py-2 bg-primary text-primary-foreground text-xs rounded-xl hover:opacity-90 disabled:opacity-50 transition-opacity flex items-center gap-1.5 focus-ring"
        >
          {isSearching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
          搜索
        </button>
      </form>

      {/* 平台切换分类药丸 */}
      <div className="flex items-center gap-1.5">
        {PLATFORMS.map((p) => {
          const active = platform === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setPlatform(p.id)}
              className={`px-3 py-1 rounded-lg text-xs border transition-colors focus-ring ${
                active
                  ? 'bg-secondary border-border text-foreground font-medium'
                  : 'border-border/60 text-muted-foreground hover:bg-accent/60'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* 错误提示 */}
      {searchError && (
        <div className="p-4 bg-muted/40 rounded-xl text-center text-xs text-muted-foreground">
          {searchError}
        </div>
      )}

      {/* 搜索结果列表 */}
      {isSearching ? (
        <div className="py-16 flex flex-col items-center justify-center text-muted-foreground text-xs gap-2">
          <Loader2 size={24} className="animate-spin text-primary" />
          <span>正在搜索各大平台音乐...</span>
        </div>
      ) : searchResults.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] text-muted-foreground px-2 py-1 flex items-center justify-between">
            <span>共搜索到 {searchResults.length} 首歌曲</span>
          </div>
          {searchResults.map((item, idx) => {
            const isLoading = loadingTrackId === item.id;
            return (
              <div
                key={`${item.source}-${item.id}-${idx}`}
                className="group flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-accent/50 transition-colors border border-transparent hover:border-border/40"
              >
                {/* 封面 / 播放状态 */}
                <div
                  onClick={() => void handlePlay(item)}
                  className="w-9 h-9 rounded-lg bg-muted flex items-center justify-center flex-shrink-0 cursor-pointer overflow-hidden relative group/cover"
                >
                  {item.pic ? (
                    <img src={item.pic} alt="" className="w-full h-full object-cover" loading="lazy" />
                  ) : (
                    <Music size={16} className="text-muted-foreground" />
                  )}
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover/cover:opacity-100 flex items-center justify-center transition-opacity">
                    {isLoading ? (
                      <Loader2 size={16} className="animate-spin text-white" />
                    ) : (
                      <Play size={16} className="text-white fill-white ml-0.5" />
                    )}
                  </div>
                </div>

                {/* 歌曲与歌手信息 */}
                <div
                  onClick={() => void handlePlay(item)}
                  className="flex-1 min-w-0 cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground truncate">{item.name}</span>
                    <span className="text-[9px] uppercase px-1 rounded bg-secondary text-muted-foreground flex-shrink-0 font-mono">
                      {item.source}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                    {item.singer} {item.album ? `· ${item.album}` : ''}
                  </div>
                </div>

                {/* 时长 */}
                <span className="text-[11px] text-muted-foreground font-mono flex-shrink-0 w-10 text-right">
                  {fmtDuration(item.duration)}
                </span>

                {/* 操作按钮组 */}
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => setDownloadModalTrack(item)}
                    title="下载歌曲"
                    aria-label="下载歌曲"
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary focus-ring"
                  >
                    <Download size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : searchKeyword.trim() ? (
        <div className="py-16 text-center text-xs text-muted-foreground space-y-2">
          <Globe size={32} className="mx-auto opacity-30" />
          <p>未找到相关歌曲，请尝试更换关键词或切换音源平台</p>
        </div>
      ) : (
        <div className="py-20 text-center text-xs text-muted-foreground space-y-2">
          <Music size={36} className="mx-auto opacity-20" />
          <p>输入歌名、歌手或专辑，回车开始搜索</p>
          <p className="text-[11px] text-muted-foreground/60">
            支持网易云、QQ音乐、酷我等多源聚合搜索与无损音频下载
          </p>
        </div>
      )}

      {/* 音质选择下载弹窗 */}
      {downloadModalTrack && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setDownloadModalTrack(null)}
        >
          <div
            className="bg-card border border-border rounded-2xl w-full max-w-sm p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-foreground">选择下载音质</h3>
                <p className="text-xs text-muted-foreground truncate mt-0.5 max-w-[240px]">
                  {downloadModalTrack.name} - {downloadModalTrack.singer}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDownloadModalTrack(null)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-2">
              {QUALITIES.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => void handleSelectQualityDownload(q.id)}
                  className="w-full flex items-center justify-between p-3 rounded-xl border border-border/80 hover:border-primary hover:bg-secondary/60 transition-colors text-left focus-ring"
                >
                  <div>
                    <div className="text-xs font-medium text-foreground">{q.label}</div>
                    <div className="text-[10px] text-muted-foreground mt-0.5">{q.desc}</div>
                  </div>
                  <Download size={15} className="text-primary flex-shrink-0" />
                </button>
              ))}
            </div>

            <div className="text-[10px] text-muted-foreground/70 text-center">
              文件将保存到设置中的默认下载目录，并自动嵌入 ID3 标签
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
