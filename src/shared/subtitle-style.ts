export type AssOverrideMode = 'no' | 'yes' | 'force' | 'scale';

export interface SubtitleStyleSettings {
  fontSize: number;
  pos: number;
  opacity: number;
  bgBox: boolean;
  scaleWithWindow: boolean;
  assOverride: AssOverrideMode;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyleSettings = {
  fontSize: 44,
  pos: 96,
  opacity: 1,
  bgBox: false,
  scaleWithWindow: true,
  assOverride: 'no',
};

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeSubtitleStyle(raw: Partial<SubtitleStyleSettings> | null | undefined): SubtitleStyleSettings {
  const r = raw ?? {};
  const assOverride: AssOverrideMode =
    r.assOverride === 'yes' || r.assOverride === 'force' || r.assOverride === 'scale' || r.assOverride === 'no'
      ? r.assOverride
      : DEFAULT_SUBTITLE_STYLE.assOverride;
  return {
    fontSize: Math.round(clamp(Number(r.fontSize), 20, 80, DEFAULT_SUBTITLE_STYLE.fontSize)),
    pos: Math.round(clamp(Number(r.pos), 40, 100, DEFAULT_SUBTITLE_STYLE.pos)),
    opacity: Math.round(clamp(Number(r.opacity), 0.2, 1, DEFAULT_SUBTITLE_STYLE.opacity) * 10) / 10,
    bgBox: typeof r.bgBox === 'boolean' ? r.bgBox : DEFAULT_SUBTITLE_STYLE.bgBox,
    scaleWithWindow:
      typeof r.scaleWithWindow === 'boolean' ? r.scaleWithWindow : DEFAULT_SUBTITLE_STYLE.scaleWithWindow,
    assOverride,
  };
}

/**
 * 将字幕样式设置映射为 MPV 0.32 兼容属性键值对。
 */
export function toMpvSubtitleProperties(
  style: SubtitleStyleSettings
): Record<string, string | number | boolean> {
  const alphaHex = Math.round(clamp(style.opacity, 0.2, 1, 1) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return {
    'sub-font-size': style.fontSize,
    'sub-pos': style.pos,
    'sub-color': `#${alphaHex}FFFFFF`,
    'sub-back-color': style.bgBox ? '#99000000' : '#00000000',
    'sub-border-style': style.bgBox ? 'opaque-box' : 'outline-and-shadow',
    'sub-scale-with-window': style.scaleWithWindow ? 'yes' : 'no',
    'sub-ass-override': style.assOverride,
  };
}
