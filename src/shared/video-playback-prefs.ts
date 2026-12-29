export type BufferPresetId = 'low' | 'balanced' | '4k' | 'huge';

/**
 * 按操作系统返回默认的 MPV 硬件解码策略：
 * - Windows (D3D11VA) / macOS (VideoToolbox)：默认 'auto-safe'，由 mpv 自动探测设备支持并安全回退软解
 * - Linux / 未知平台：默认 'no'，避免老旧 VA-API/VDPAU 驱动播放在线流 ~30s 冻结
 */
export function defaultHwdecForPlatform(platform?: string): 'auto-safe' | 'no' {
  return platform === 'win32' || platform === 'darwin' ? 'auto-safe' : 'no';
}

/** 解析生效的 hwdec 值：用户显式保存的配置优先，否则按平台默认值兜底。 */
export function resolveEffectiveHwdec(raw: unknown, platform?: string): string {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : defaultHwdecForPlatform(platform);
}
export type ToneMappingMode = 'auto' | 'bt.2446a' | 'hable' | 'reinhard' | 'mobius' | 'clip';
export type VideoAudioChannelsMode = 'auto-safe' | 'stereo' | '5.1' | '7.1';
export type AudioSpdifMode = '' | 'ac3,eac3,dts,dts-hd,truehd';
export type VideoAudioFxMode = 'none' | 'night' | 'bass';

export interface BufferPresetSpec {
  id: BufferPresetId;
  label: string;
  readaheadSecs: number;
  maxBytesMiB: number;
  backBytesMiB: number;
  maxBytes: number;
  backBytes: number;
  lowRamSensitive?: boolean;
}

export const BUFFER_PRESETS: ReadonlyArray<BufferPresetSpec> = [
  {
    id: 'low',
    label: '弱网秒开 (15s / 64M)',
    readaheadSecs: 15,
    maxBytesMiB: 64,
    backBytesMiB: 16,
    maxBytes: 64 * 1024 * 1024,
    backBytes: 16 * 1024 * 1024,
  },
  {
    id: 'balanced',
    label: '均衡默认 (60s / 256M)',
    readaheadSecs: 60,
    maxBytesMiB: 256,
    backBytesMiB: 64,
    maxBytes: 256 * 1024 * 1024,
    backBytes: 64 * 1024 * 1024,
  },
  {
    id: '4k',
    label: '4K 预载 (120s / 512M)',
    readaheadSecs: 120,
    maxBytesMiB: 512,
    backBytesMiB: 128,
    maxBytes: 512 * 1024 * 1024,
    backBytes: 128 * 1024 * 1024,
  },
  {
    id: 'huge',
    label: '极客大容量 (300s / 1024M)',
    readaheadSecs: 300,
    maxBytesMiB: 1024,
    backBytesMiB: 256,
    maxBytes: 1024 * 1024 * 1024,
    backBytes: 256 * 1024 * 1024,
    lowRamSensitive: true,
  },
];

export const TONE_MAPPING_OPTIONS: ReadonlyArray<{ id: ToneMappingMode; label: string }> = [
  { id: 'auto', label: '自动' },
  { id: 'bt.2446a', label: 'BT.2446A' },
  { id: 'hable', label: 'Hable' },
  { id: 'reinhard', label: 'Reinhard' },
  { id: 'mobius', label: 'Mobius' },
  { id: 'clip', label: 'Clip' },
];

export const VIDEO_AUDIO_CHANNEL_OPTIONS: ReadonlyArray<{ id: VideoAudioChannelsMode; label: string }> = [
  { id: 'auto-safe', label: '多声道自适应' },
  { id: 'stereo', label: '立体声下混' },
  { id: '5.1', label: '5.1 环绕' },
  { id: '7.1', label: '7.1 环绕' },
];

export const VIDEO_AUDIO_FX_OPTIONS: ReadonlyArray<{ id: VideoAudioFxMode; label: string }> = [
  { id: 'none', label: '原声直出' },
  { id: 'night', label: '夜间对白增强' },
  { id: 'bass', label: '影院低音增强' },
];

export interface VideoPlaybackTuning {
  bufferPreset: BufferPresetId;
  toneMapping: ToneMappingMode;
  audioChannels: VideoAudioChannelsMode;
  audioSpdif: AudioSpdifMode;
  videoAudioFx: VideoAudioFxMode;
}

export function normalizeBufferPreset(raw: unknown): BufferPresetId {
  if (raw === 'low' || raw === 'balanced' || raw === '4k' || raw === 'huge') return raw;
  return 'balanced';
}

export function normalizeToneMapping(raw: unknown): ToneMappingMode {
  if (raw === 'auto' || raw === 'bt.2446a' || raw === 'hable' || raw === 'reinhard' || raw === 'mobius' || raw === 'clip') {
    return raw;
  }
  return 'auto';
}

export function normalizeVideoAudioChannels(raw: unknown): VideoAudioChannelsMode {
  if (raw === 'auto-safe' || raw === 'stereo' || raw === '5.1' || raw === '7.1') return raw;
  return 'auto-safe';
}

export function normalizeAudioSpdif(raw: unknown): AudioSpdifMode {
  return raw === 'ac3,eac3,dts,dts-hd,truehd' ? 'ac3,eac3,dts,dts-hd,truehd' : '';
}

export function normalizeVideoAudioFx(raw: unknown): VideoAudioFxMode {
  if (raw === 'none' || raw === 'night' || raw === 'bass') return raw;
  return 'none';
}

export function getBufferPresetSpec(id: BufferPresetId): BufferPresetSpec {
  return BUFFER_PRESETS.find((p) => p.id === id) ?? BUFFER_PRESETS[1];
}

export function isLowRamForHugeBuffer(totalMemBytes: number): boolean {
  return Number.isFinite(totalMemBytes) && totalMemBytes > 0 && totalMemBytes <= 4 * 1024 * 1024 * 1024;
}

export function videoAudioFilterFromMode(mode: VideoAudioFxMode): string {
  if (mode === 'night') {
    return 'lavfi=[acompressor=threshold=-20dB:ratio=4:attack=200:release=1000]';
  }
  if (mode === 'bass') {
    return 'lavfi=[equalizer=f=90:width_type=o:w=1.2:g=5]';
  }
  return '';
}

export function buildMpvVideoTuningProperties(tuning: VideoPlaybackTuning): Record<string, string | number> {
  const buf = getBufferPresetSpec(tuning.bufferPreset);
  return {
    cache: 'yes',
    'demuxer-readahead-secs': buf.readaheadSecs,
    'demuxer-max-bytes': buf.maxBytes,
    'demuxer-max-back-bytes': buf.backBytes,
    'tone-mapping': tuning.toneMapping,
    'audio-channels': tuning.audioChannels,
    'audio-spdif': tuning.audioSpdif,
  };
}
