export type ColorFilterPresetId = 'standard' | 'warm' | 'dark-boost' | 'vivid' | 'bw';
export type VideoRotateDeg = 0 | 90 | 180 | 270;

export interface ColorFilterSpec {
  id: ColorFilterPresetId;
  label: string;
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
}

export const COLOR_FILTER_PRESETS: ReadonlyArray<ColorFilterSpec> = [
  { id: 'standard', label: '标准原画', brightness: 0, contrast: 0, saturation: 0, gamma: 0 },
  { id: 'warm', label: '暖色护眼', brightness: 2, contrast: 2, saturation: -8, gamma: -4 },
  { id: 'dark-boost', label: '暗场增强', brightness: 8, contrast: 6, saturation: 4, gamma: 16 },
  { id: 'vivid', label: '鲜艳通透', brightness: 2, contrast: 10, saturation: 18, gamma: 4 },
  { id: 'bw', label: '经典黑白', brightness: 0, contrast: 12, saturation: -100, gamma: 0 },
];

export interface VideoTransformState {
  colorPreset: ColorFilterPresetId;
  rotate: VideoRotateDeg;
  hflip: boolean;
  panscan: boolean;
  rememberSpeed: boolean;
  lastSpeed: number;
}

export function normalizeColorFilterPreset(raw: unknown): ColorFilterPresetId {
  if (raw === 'standard' || raw === 'warm' || raw === 'dark-boost' || raw === 'vivid' || raw === 'bw') {
    return raw;
  }
  return 'standard';
}

export function normalizeVideoRotate(raw: unknown): VideoRotateDeg {
  if (raw === 90 || raw === 180 || raw === 270) return raw;
  return 0;
}

export function nextVideoRotate(cur: VideoRotateDeg): VideoRotateDeg {
  const next = (cur + 90) % 360;
  if (next === 90 || next === 180 || next === 270) return next;
  return 0;
}

export function clampPlaybackSpeed(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.min(4, Math.max(0.25, n)) * 100) / 100;
}

export function buildMpvColorProperties(presetId: ColorFilterPresetId): Record<string, number> {
  const spec = COLOR_FILTER_PRESETS.find((p) => p.id === presetId) ?? COLOR_FILTER_PRESETS[0];
  return {
    brightness: spec.brightness,
    contrast: spec.contrast,
    saturation: spec.saturation,
    gamma: spec.gamma,
  };
}

export function buildMpvTransformProperties(opts: {
  rotate: VideoRotateDeg;
  hflip: boolean;
  panscan: boolean;
}): Record<string, string | number> {
  return {
    'video-rotate': opts.rotate,
    vf: opts.hflip ? 'hflip' : '',
    panscan: opts.panscan ? 1.0 : 0,
  };
}

export function buildVideoEnhanceUoscMenu(state: {
  colorPreset: ColorFilterPresetId;
  rotate: VideoRotateDeg;
  hflip: boolean;
  panscan: boolean;
  speed?: number;
}): Record<string, unknown> {
  return {
    type: 'qy-video-enhance',
    title: '画面调色与变换 (V)',
    items: [
      ...COLOR_FILTER_PRESETS.map((p) => ({
        title: `调色: ${p.label}`,
        hint: p.id === state.colorPreset ? '当前' : '',
        active: p.id === state.colorPreset,
        value: ['script-message', 'qy-set-color-preset', p.id],
      })),
      {
        title: '画面旋转 90°',
        hint: `${state.rotate}°`,
        value: ['script-message', 'qy-rotate-video'],
      },
      {
        title: '水平镜像翻转',
        hint: state.hflip ? '已开启' : '关闭',
        active: state.hflip,
        value: ['script-message', 'qy-toggle-hflip'],
      },
      {
        title: '超宽屏裁切去黑边 (Panscan)',
        hint: state.panscan ? '铺满' : '原比',
        active: state.panscan,
        value: ['script-message', 'qy-toggle-panscan'],
      },
      {
        title: 'A-B 区间复读步进 (l)',
        hint: '设置A/B/取消',
        value: ['ab-loop'],
      },
      ...[1.0, 1.25, 1.5, 2.0].map((spd) => ({
        title: `倍速 ${spd}x`,
        hint: Math.abs((state.speed ?? 1) - spd) < 0.02 ? '当前' : '',
        active: Math.abs((state.speed ?? 1) - spd) < 0.02,
        value: ['set', 'speed', String(spd)],
      })),
    ],
  };
}
