import { Activity } from 'lucide-react';
import Visualizer from '../Visualizer';

/**
 * 播放频谱图（QYP3-034 / QYP3-047）：经典风格的弹跳柱状频谱（分段 LED + 峰值帽）。
 * 复用 Visualizer 统一渲染循环，仅保留头部信息与无数据时的如实提示。
 */

const BARS = 40;
const SEGMENTS = 16;
const NOOP_WAVEFORM = (): Uint8Array | null => null;

interface SpectrumGraphProps {
  engine: 'webaudio' | 'mpv' | null;
  getSpectrum: () => Uint8Array | null;
  isPlaying: boolean;
  title: string;
  artist?: string | null;
}

export default function SpectrumGraph({
  engine,
  getSpectrum,
  isPlaying,
  title,
  artist,
}: SpectrumGraphProps) {
  const hasData = engine === 'webaudio' || getSpectrum() !== null;

  return (
    <div className="flex-1 min-h-0 flex flex-col rounded-lg border border-border bg-card/60 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border flex-shrink-0">
        <Activity size={14} className="text-muted-foreground flex-shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs truncate">
            {title}
            {artist ? <span className="text-muted-foreground"> · {artist}</span> : null}
          </p>
        </div>
      </div>

      {hasData ? (
        <div className="flex-1 min-h-0 relative">
          <Visualizer
            mode="spectrum"
            getSpectrum={getSpectrum}
            getWaveform={NOOP_WAVEFORM}
            isPlaying={isPlaying}
            bars={BARS}
            segments={SEGMENTS}
            fillHeight
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex items-center justify-center px-4 text-center">
          <p className="text-[11px] text-muted-foreground max-w-md">
            当前音频解码方式无法显示真实频谱，后台分析完成后将自动展示。
          </p>
        </div>
      )}
    </div>
  );
}
