import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Cpu, Palette, Volume2 } from 'lucide-react';
import {
  BUFFER_PRESETS,
  TONE_MAPPING_OPTIONS,
  VIDEO_AUDIO_CHANNEL_OPTIONS,
  VIDEO_AUDIO_FX_OPTIONS,
  isLowRamForHugeBuffer,
  normalizeAudioSpdif,
  normalizeBufferPreset,
  normalizeToneMapping,
  normalizeVideoAudioChannels,
  normalizeVideoAudioFx,
  type AudioSpdifMode,
  type BufferPresetId,
  type ToneMappingMode,
  type VideoAudioChannelsMode,
  type VideoAudioFxMode,
} from '../../../shared/video-playback-prefs';
import {
  COLOR_FILTER_PRESETS,
  normalizeColorFilterPreset,
  normalizeVideoRotate,
  type ColorFilterPresetId,
  type VideoRotateDeg,
} from '../../../shared/video-transform-prefs';
import { readSetting } from '../../utils/read-setting';
import { useToastStore } from '../../stores/toast-store';

export default function VideoTuningSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [bufferPreset, setBufferPreset] = useState<BufferPresetId>('balanced');
  const [toneMapping, setToneMapping] = useState<ToneMappingMode>('auto');
  const [audioChannels, setAudioChannels] = useState<VideoAudioChannelsMode>('auto-safe');
  const [audioSpdif, setAudioSpdif] = useState<AudioSpdifMode>('');
  const [videoAudioFx, setVideoAudioFx] = useState<VideoAudioFxMode>('none');
  const [colorPreset, setColorPreset] = useState<ColorFilterPresetId>('standard');
  const [videoRotate, setVideoRotate] = useState<VideoRotateDeg>(0);
  const [videoHflip, setVideoHflip] = useState(false);
  const [videoPanscan, setVideoPanscan] = useState(false);
  const [rememberSpeed, setRememberSpeed] = useState(false);
  const [lowRam, setLowRam] = useState(false);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const [buf, tm, ch, spdif, fx, col, rot, hf, ps, rem] = await Promise.all([
          readSetting<unknown>('playback.bufferPreset'),
          readSetting<unknown>('playback.toneMapping'),
          readSetting<unknown>('playback.videoAudioChannels'),
          readSetting<unknown>('playback.audioSpdif'),
          readSetting<unknown>('playback.videoAudioFx'),
          readSetting<unknown>('playback.colorPreset'),
          readSetting<unknown>('playback.videoRotate'),
          readSetting<unknown>('playback.videoHflip'),
          readSetting<unknown>('playback.videoPanscan'),
          readSetting<unknown>('playback.rememberSpeed'),
        ]);
        if (cancelled) return;
        setBufferPreset(normalizeBufferPreset(buf));
        setToneMapping(normalizeToneMapping(tm));
        setAudioChannels(normalizeVideoAudioChannels(ch));
        setAudioSpdif(normalizeAudioSpdif(spdif));
        setVideoAudioFx(normalizeVideoAudioFx(fx));
        setColorPreset(normalizeColorFilterPreset(col));
        setVideoRotate(normalizeVideoRotate(rot));
        setVideoHflip(hf === true);
        setVideoPanscan(ps === true);
        setRememberSpeed(rem === true);
      } catch {
        // keep defaults
      }
      try {
        if (typeof window.electronAPI?.getSystemMemoryBytes === 'function') {
          const res = (await window.electronAPI.getSystemMemoryBytes()) as { ok: boolean; data?: number };
          if (!cancelled && res?.ok && typeof res.data === 'number') {
            setLowRam(isLowRamForHugeBuffer(res.data));
          }
        }
      } catch {
        // ignore memory probe errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const saveKey = useCallback(
    async <T,>(key: string, value: T, apply: (v: T) => void, msg: string) => {
      apply(value);
      try {
        await window.electronAPI.setSettings(key, value);
        addToast(msg, 'success');
      } catch {
        addToast('设置保存失败', 'error');
      }
    },
    [addToast]
  );

  return (
    <>
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Cpu size={15} className="text-muted-foreground" />
          <div>
            <span className="text-sm font-medium">网络流媒体缓冲预设与 HDR 色调映射</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              控制 MPV `demuxer-max-bytes` 预载上限与 HDR → SDR 色调映射算法，播放中修改立即生效。
            </p>
          </div>
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">网络缓冲策略</span>
          <div role="radiogroup" aria-label="网络缓冲策略" className="flex flex-wrap gap-1.5">
            {BUFFER_PRESETS.map((opt) => {
              const active = bufferPreset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.bufferPreset', opt.id, setBufferPreset, `缓冲已切换为 ${opt.label}`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {bufferPreset === 'huge' && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
              <AlertTriangle size={12} />
              {lowRam
                ? '检测到当前设备总内存 ≤4GB，极客 1024M 缓冲可能引发内存交换或卡顿，建议使用均衡/4K 档位。'
                : '极客大容量档将占用最高 1024 MiB 内存用于预载。'}
            </p>
          )}
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">HDR → SDR 色调映射</span>
          <div role="radiogroup" aria-label="HDR 色调映射" className="flex flex-wrap gap-1.5">
            {TONE_MAPPING_OPTIONS.map((opt) => {
              const active = toneMapping === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.toneMapping', opt.id, setToneMapping, `HDR 色调映射: ${opt.label}`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Palette size={15} className="text-muted-foreground" />
          <div>
            <span className="text-sm font-medium">画面调色滤镜、变换与倍速记忆</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              可在 MPV 内按 V 键呼出菜单切换，按 l 切换 A-B 复读；长按 → 右键临时 2.0x 倍速，松开精准恢复。
            </p>
          </div>
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">画面调色滤镜</span>
          <div role="radiogroup" aria-label="画面调色滤镜" className="flex flex-wrap gap-1.5">
            {COLOR_FILTER_PRESETS.map((opt) => {
              const active = colorPreset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.colorPreset', opt.id, setColorPreset, `调色滤镜: ${opt.label}`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">画面旋转方向</span>
          <div role="radiogroup" aria-label="画面旋转方向" className="flex flex-wrap gap-1.5">
            {([0, 90, 180, 270] as const).map((deg) => {
              const active = videoRotate === deg;
              return (
                <button
                  key={deg}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.videoRotate', deg, setVideoRotate, `画面旋转: ${deg}°`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {deg}°
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap gap-4 pt-1">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoHflip}
              onChange={() => void saveKey('playback.videoHflip', !videoHflip, setVideoHflip, !videoHflip ? '已开启水平镜像' : '已关闭水平镜像')}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-xs">水平镜像翻转 (hflip)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={videoPanscan}
              onChange={() => void saveKey('playback.videoPanscan', !videoPanscan, setVideoPanscan, !videoPanscan ? '已开启超宽屏裁切' : '已关闭超宽屏裁切')}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-xs">超宽屏裁切去黑边 (panscan)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={rememberSpeed}
              onChange={() => void saveKey('playback.rememberSpeed', !rememberSpeed, setRememberSpeed, !rememberSpeed ? '已开启记住上次倍速' : '已关闭倍速记忆')}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-xs">记住上次播放倍速</span>
          </label>
        </div>
      </div>

      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Volume2 size={15} className="text-muted-foreground" />
          <div>
            <span className="text-sm font-medium">视频声道输出与夜间对白增强（独立于音乐 EQ）</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              仅作用于影视播放会话；切回音乐模式会自动复位，不串扰音乐均衡器与声场链路。
            </p>
          </div>
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">声道布局</span>
          <div role="radiogroup" aria-label="视频声道布局" className="flex flex-wrap gap-1.5">
            {VIDEO_AUDIO_CHANNEL_OPTIONS.map((opt) => {
              const active = audioChannels === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.videoAudioChannels', opt.id, setAudioChannels, `声道布局: ${opt.label}`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <span className="text-xs text-muted-foreground block mb-1.5">视频听感增强</span>
          <div role="radiogroup" aria-label="视频听感增强" className="flex flex-wrap gap-1.5">
            {VIDEO_AUDIO_FX_OPTIONS.map((opt) => {
              const active = videoAudioFx === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void saveKey('playback.videoAudioFx', opt.id, setVideoAudioFx, `视频音效: ${opt.label}`)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        <label className="flex items-center gap-2.5 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={audioSpdif !== ''}
            onChange={() =>
              void saveKey(
                'playback.audioSpdif',
                audioSpdif === '' ? 'ac3,eac3,dts,dts-hd,truehd' : '',
                setAudioSpdif,
                audioSpdif === '' ? '已开启 HDMI 源码直通 (AC3/EAC3/DTS)' : '已关闭源码直通'
              )
            }
            className="w-4 h-4 accent-primary"
          />
          <span className="text-xs">开启 HDMI / 光纤源码直通（AC3 / EAC3 / DTS / TrueHD）</span>
        </label>
      </div>
    </>
  );
}
