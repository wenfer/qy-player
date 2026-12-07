import { useState } from 'react';
import { Gauge, Mic2 } from 'lucide-react';
import { useMusicPlaybackStore } from '../../stores/music-playback-store';
import { useResourceStore } from '../../stores/resource-store';
import { pressureLabel } from '../../../shared/resource-pressure';
import SpectrumGraph from '../SpectrumGraph';
import {
  PlaybackProgressBar,
  PlaybackTransport,
  PlaybackVolumeControl,
  PlayModeButton,
} from '../PlaybackControls';
import LyricsPanel from '../LyricsPanel';

/**
 * 精简模式浮窗界面（QYP3-035）：主窗口缩成右上角小浮窗时渲染。
 *
 * 与主界面**同一个 renderer**，所以播放状态与频谱直接读 `useMusicPlaybackStore`
 * （`getSpectrum` 就是同一个 WebAudioEngine），零跨进程同步。
 * 控件：频谱图 / 进度 / 上一曲 / 暂停 / 下一曲 / 播放模式 / 歌词 / 音量。
 *
 * QYP3-068t：①浮窗里**只留标题栏那一个**「还原窗口」——频谱卡片头部原来还有个
 * 同功能按钮（就在歌名右边），两个入口纯属重复；②循环与随机合并成**一个**
 * 播放模式按钮（顺序 → 列表循环 → 单曲循环 → 随机），控制行少一个键。
 */

const BTN =
  'flex-shrink-0 p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent focus-ring';

function CompactLyricsOverlay({ onClose }: { onClose: () => void }) {
  const current = useMusicPlaybackStore((s) => s.current);
  const currentSource = useMusicPlaybackStore((s) => s.currentSource);
  const position = useMusicPlaybackStore((s) => s.position);
  const seek = useMusicPlaybackStore((s) => s.seek);
  if (!current || !currentSource) return null;
  return (
    <LyricsPanel
      placement="overlay"
      source={currentSource}
      title={current.title}
      position={position}
      onSeek={seek}
      onClose={onClose}
    />
  );
}

export default function CompactPlayer() {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const getSpectrum = useMusicPlaybackStore((s) => s.getSpectrum);
  const isPlaying = useMusicPlaybackStore((s) => s.isPlaying);
  const currentTitle = useMusicPlaybackStore((s) => s.current?.title ?? '未在播放');
  const currentArtist = useMusicPlaybackStore((s) => s.current?.artist ?? null);
  const pressure = useResourceStore((s) => s.pressure);
  const powerSave = useResourceStore((s) => s.powerSave);
  // 歌词浮层（QYP3-058）：浮窗里也看歌词，整幅盖在播放器上
  const [showLyrics, setShowLyrics] = useState(false);

  return (
    <div className="h-full w-full flex flex-col gap-2 p-3 bg-background text-foreground overflow-hidden">
      {showLyrics && <CompactLyricsOverlay onClose={() => setShowLyrics(false)} />}
      <SpectrumGraph
        engine={engine}
        getSpectrum={getSpectrum}
        isPlaying={isPlaying}
        title={currentTitle}
        artist={currentArtist}
      />

      {/* 进度 */}
      <PlaybackProgressBar variant="range" />

      {/* 传输控制 */}
      <div className="flex items-center gap-1.5">
        <PlaybackTransport size="sm" buttonClassName={BTN} filledPlayIcon={false} />
        <PlayModeButton className={BTN} size={15} />
        <button
          type="button"
          onClick={() => setShowLyrics((v) => !v)}
          aria-label="歌词"
          aria-pressed={showLyrics}
          className={`${BTN} ${showLyrics ? 'text-primary' : ''}`}
        >
          <Mic2 size={15} />
        </button>
        <button
          type="button"
          onClick={() => void useResourceStore.getState().setPowerSave(!powerSave)}
          aria-label="性能保护"
          aria-pressed={powerSave}
          title={
            powerSave
              ? `性能保护：开·${pressureLabel(pressure)}`
              : '性能保护：关（CPU 紧张时不会自动降低频谱刷新）'
          }
          className={`${BTN} ml-auto ${powerSave ? 'text-primary' : ''}`}
        >
          <Gauge size={15} />
        </button>
        <PlaybackVolumeControl buttonClassName={BTN} iconSize={14} sliderWidthClass="w-16" />
      </div>
    </div>
  );
}
