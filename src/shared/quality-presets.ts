export type QualityPresetId =
  | 'direct'
  | '1080p-10m'
  | '1080p-6m'
  | '720p-4m'
  | '720p-2m'
  | '480p-1m';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  shortLabel: string;
  mode: 'direct' | 'transcode';
  maxBitrate?: number;
  maxWidth?: number;
  maxHeight?: number;
}

export const QUALITY_PRESETS: ReadonlyArray<QualityPreset> = [
  {
    id: 'direct',
    label: '原始画质（直连无损）',
    shortLabel: '原画',
    mode: 'direct',
  },
  {
    id: '1080p-10m',
    label: '1080P · 10 Mbps（超清）',
    shortLabel: '1080P 10M',
    mode: 'transcode',
    maxBitrate: 10_000_000,
    maxWidth: 1920,
    maxHeight: 1080,
  },
  {
    id: '1080p-6m',
    label: '1080P · 6 Mbps（推荐）',
    shortLabel: '1080P 6M',
    mode: 'transcode',
    maxBitrate: 6_000_000,
    maxWidth: 1920,
    maxHeight: 1080,
  },
  {
    id: '720p-4m',
    label: '720P · 4 Mbps（流畅）',
    shortLabel: '720P 4M',
    mode: 'transcode',
    maxBitrate: 4_000_000,
    maxWidth: 1280,
    maxHeight: 720,
  },
  {
    id: '720p-2m',
    label: '720P · 2 Mbps（省流量）',
    shortLabel: '720P 2M',
    mode: 'transcode',
    maxBitrate: 2_000_000,
    maxWidth: 1280,
    maxHeight: 720,
  },
  {
    id: '480p-1m',
    label: '480P · 1 Mbps（弱网）',
    shortLabel: '480P 1M',
    mode: 'transcode',
    maxBitrate: 1_000_000,
    maxWidth: 854,
    maxHeight: 480,
  },
];

export function getQualityPreset(id?: string | null): QualityPreset {
  if (!id) return QUALITY_PRESETS[0];
  const normalized = id.trim().toLowerCase().replace(/_/g, '-');
  return QUALITY_PRESETS.find((p) => p.id === normalized) ?? QUALITY_PRESETS[0];
}
