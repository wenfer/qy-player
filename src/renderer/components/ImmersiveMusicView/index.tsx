import { useEffect, useMemo, useState } from 'react';
import { Activity, Disc3, Mic2, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { findCurrentLine, parseLrc } from '../../../main/modules/playback-engine/lrc-parser';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { useResourceStore } from '../../stores/resource-store';
import { formatDuration } from '../../utils/format';
import Visualizer from '../Visualizer';

export type ImmersiveTab = 'vinyl' | 'spectrum' | 'lyrics';

export interface ImmersiveMusicViewProps {
  onClose: () => void;
}

const fmt = (sec: number): string => formatDuration(sec, { forceMinutes: true });

/**
 * 沉浸式音乐视图（QYP4-021）：黑胶唱片（高负载自动暂停旋转）、大频谱与全屏可点击跳转歌词。
 */
export default function ImmersiveMusicView({ onClose }: ImmersiveMusicViewProps) {
  const playback = useMusicPlaybackStore();
  const pressure = useResourceStore((s) => s.pressure);
  const powerSave = useResourceStore((s) => s.powerSave);
  const [tab, setTab] = useState<ImmersiveTab>('vinyl');
  const [lyricsContent, setLyricsContent] = useState<string | null>(null);

  const source = playback.currentSource;
  const activeCover =
    playback.queueSnapshot[playback.queueIndex]?.musicInput.coverUrl ??
    playback.serverQueue[playback.serverIndex]?.coverUrl ??
    playback.mpvQueue[playback.mpvQueueIndex]?.coverUrl ??
    (source?.trackId && source.trackId > 0 ? `qy-file://covers/${source.trackId}.png` : null);

  useEffect(() => {
    if (!source) {
      setLyricsContent(null);
      return;
    }
    const req =
      source.serverId && source.itemId
        ? source.provider === 'subsonic'
          ? window.electronAPI.getServerLyrics(source.serverId, source.itemId, {
              provider: 'subsonic',
              artist: source.artist,
              title: source.title,
            })
          : window.electronAPI.getServerLyrics(source.serverId, source.itemId)
        : window.electronAPI.getMusicLyrics(source.trackId);
    void Promise.resolve(req)
      .then((res) => {
        const data = (res as { data?: { content?: string | null } } | undefined)?.data;
        setLyricsContent(typeof data?.content === 'string' ? data.content : null);
      })
      .catch(() => setLyricsContent(null));
  }, [source?.trackId, source?.serverId, source?.itemId, source?.provider, source?.artist, source?.title]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const parsedLyrics = useMemo(() => (lyricsContent ? parseLrc(lyricsContent) : null), [lyricsContent]);
  const lines = parsedLyrics?.lines ?? [];
  const currentLineIdx = lines.length > 0 ? findCurrentLine(lines, playback.position) : -1;

  // 高系统负载启用节能保护或暂停时，停掉黑胶旋转动画减少重绘开销
  const shouldSpin = playback.isPlaying && !(powerSave && (pressure === 'busy' || pressure === 'critical'));

  if (!playback.current) return null;

  const pct = playback.duration > 0 ? Math.min(100, Math.max(0, (playback.position / playback.duration) * 100)) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="沉浸式音乐视图"
      className="fixed inset-0 top-9 z-50 bg-background/95 backdrop-blur-md flex flex-col px-6 py-4"
    >
      <div className="flex items-center justify-between gap-3 flex-shrink-0">
        <div role="tablist" aria-label="视图模式" className="flex items-center gap-1.5">
          {([
            { id: 'vinyl', label: '黑胶视图', icon: Disc3 },
            { id: 'spectrum', label: '大频谱', icon: Activity },
            { id: 'lyrics', label: '全屏歌词', icon: Mic2 },
          ] as const).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border transition-colors focus-ring ${
                  active ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border hover:bg-accent'
                }`}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="退出沉浸视图"
          className="p-2 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring"
        >
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col items-center justify-center py-6 overflow-y-auto">
        {tab === 'vinyl' && (
          <div className="flex flex-col items-center gap-5">
            <div
              data-testid="vinyl-disc"
              data-spinning={shouldSpin ? 'true' : 'false'}
              style={{
                animation: shouldSpin ? 'spin 12s linear infinite' : 'none',
              }}
              className="w-56 h-56 sm:w-64 sm:h-64 rounded-full bg-zinc-900 border-[14px] border-zinc-800 shadow-2xl flex items-center justify-center overflow-hidden relative"
            >
              <div className="w-28 h-28 rounded-full overflow-hidden border-2 border-zinc-700 bg-zinc-800 flex items-center justify-center">
                {activeCover ? (
                  <img src={activeCover} alt="" className="w-full h-full object-cover" />
                ) : (
                  <Disc3 size={40} className="text-zinc-400" />
                )}
              </div>
              <div className="w-4 h-4 rounded-full bg-background border border-zinc-600 absolute" />
            </div>
            {!shouldSpin && playback.isPlaying && (
              <p className="text-[11px] text-muted-foreground">高负载保护已暂停旋转动画</p>
            )}
          </div>
        )}

        {tab === 'spectrum' && (
          <div className="w-full max-w-2xl px-4">
            <Visualizer
              mode="spectrum"
              getSpectrum={playback.getSpectrum}
              getWaveform={playback.getWaveform}
              isPlaying={playback.isPlaying}
              height={220}
            />
          </div>
        )}

        {tab === 'lyrics' && (
          <div className="w-full max-w-xl max-h-[55vh] overflow-y-auto px-4 text-center space-y-2">
            {lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">{lyricsContent || '当前曲目暂无同步歌词'}</p>
            ) : (
              lines.map((line, i) => (
                <button
                  key={`${line.time}-${i}`}
                  type="button"
                  onClick={() => playback.seek(line.time)}
                  className={`block w-full py-1.5 px-3 rounded-lg transition-colors focus-ring ${
                    i === currentLineIdx
                      ? 'text-base font-semibold text-primary bg-accent/60'
                      : 'text-sm text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {line.text || '·'}
                </button>
              ))
            )}
          </div>
        )}

        <div className="mt-6 text-center max-w-md px-4">
          <h2 className="text-lg font-semibold truncate">{playback.current.title}</h2>
          {playback.current.artist && (
            <p className="text-xs text-muted-foreground truncate mt-0.5">{playback.current.artist}</p>
          )}
        </div>
      </div>

      <div className="max-w-xl w-full mx-auto flex flex-col gap-3 flex-shrink-0 pb-2">
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
          <span>{fmt(playback.position)}</span>
          <div className="relative h-1.5 flex-1 rounded-full bg-muted overflow-hidden">
            <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
          </div>
          <span>{fmt(playback.duration)}</span>
        </div>
        <div className="flex items-center justify-center gap-4">
          <button
            type="button"
            onClick={() => void playback.prev()}
            aria-label="上一曲"
            className="p-2 rounded-lg hover:bg-accent focus-ring"
          >
            <SkipBack size={20} />
          </button>
          <button
            type="button"
            onClick={() => (playback.isPlaying ? playback.pause() : playback.resume())}
            aria-label={playback.isPlaying ? '暂停' : '播放'}
            className="w-11 h-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90 focus-ring"
          >
            {playback.isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <button
            type="button"
            onClick={() => void playback.next()}
            aria-label="下一曲"
            className="p-2 rounded-lg hover:bg-accent focus-ring"
          >
            <SkipForward size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}
