/**
 * 多版本片源规格解析与智能优选（QYP4-001）。
 * 纯函数实现，主进程（playback-resolver）与渲染层（Detail）共用同一选源规则。
 */

export type VersionPreference = 'auto' | 'quality' | 'low-latency';

export type VideoRangeKind = 'DOVI' | 'HDR10+' | 'HDR10' | 'HLG' | 'SDR';

export interface MediaStreamLike {
  Type?: string;
  Codec?: string;
  Width?: number;
  Height?: number;
  Channels?: number;
  BitRate?: number;
  VideoRange?: string;
  VideoRangeType?: string;
  ExtendedVideoType?: string;
  ColorTransfer?: string | null;
  ColorPrimaries?: string | null;
  AudioSpatialFormat?: string;
  DisplayTitle?: string;
  Language?: string;
  Index?: number;
  IsDefault?: boolean;
}

export interface MediaSourceLike {
  Id: string;
  Name?: string;
  Size?: number;
  Bitrate?: number;
  Container?: string;
  Path?: string;
  Protocol?: string;
  Type?: string;
  MediaStreams?: MediaStreamLike[];
}

export interface MediaVersionSpec {
  id: string;
  name: string;
  width?: number;
  height?: number;
  resolutionLabel?: string;
  videoCodec?: string;
  videoRangeType: VideoRangeKind;
  hdrLabel?: string;
  audioCodec?: string;
  audioChannels?: number;
  audioChannelsLabel?: string;
  bitrate?: number;
  bitrateLabel?: string;
  size?: number;
  sizeLabel?: string;
  container?: string;
  isSingleLayerDv: boolean;
  summary: string;
}

export interface RankedMediaVersion {
  spec: MediaVersionSpec;
  score: number;
  isRecommended: boolean;
  badgeLabel?: string;
}

export interface VersionSelectOptions {
  preference?: VersionPreference;
  hwdec?: string;
  preferredId?: string;
}

/**
 * 判断 MediaSource 是否为缺少 HDR10/SDR 混合回退层的单层杜比视界（Profile 5）。
 */
export function isSingleLayerDolbyVisionSource(source: MediaSourceLike): boolean {
  const video = source.MediaStreams?.find((st) => st.Type?.toLowerCase() === 'video');
  const range = (video?.VideoRange ?? '').toLowerCase();
  const extType = (video?.ExtendedVideoType ?? '').toLowerCase();
  const rangeType = (video?.VideoRangeType ?? '').toLowerCase();
  const name = (source.Name ?? '').toLowerCase();
  const path = (source.Path ?? '').toLowerCase();

  const isDovi =
    range.includes('dovi') ||
    range.includes('dolbyvision') ||
    extType.includes('dolbyvision') ||
    rangeType.includes('dovi');

  const hasFallback =
    rangeType.includes('hdr10') ||
    rangeType.includes('hlg') ||
    video?.ColorTransfer === 'smpte2084' ||
    video?.ColorTransfer === 'arib-std-b67' ||
    video?.ColorPrimaries === 'bt2020';

  if (isDovi && !hasFallback) return true;

  const hasDvTag = /(^|[-._\s])dv([-._\s]|$)/i.test(name) || /(^|[-._\s])dv([-._\s]|$)/i.test(path);
  const hasHdrTag = /hdr|smpte2084/i.test(name) || /hdr|smpte2084/i.test(path);
  if (hasDvTag && !hasHdrTag && !hasFallback) return true;

  return false;
}

function normalizeVideoCodec(raw?: string): string | undefined {
  if (!raw) return undefined;
  const c = raw.trim().toLowerCase();
  if (c === 'h264' || c === 'avc' || c === 'x264') return 'h264';
  if (c === 'hevc' || c === 'h265' || c === 'x265') return 'hevc';
  if (c === 'av1') return 'av1';
  if (c === 'vp9') return 'vp9';
  return c;
}

function normalizeVideoRangeType(video?: MediaStreamLike): VideoRangeKind {
  if (!video) return 'SDR';
  const rangeType = (video.VideoRangeType ?? video.VideoRange ?? '').toLowerCase();
  const ext = (video.ExtendedVideoType ?? '').toLowerCase();
  const title = (video.DisplayTitle ?? '').toLowerCase();
  if (
    rangeType.includes('dovi') ||
    rangeType.includes('dolby') ||
    ext.includes('dolby') ||
    title.includes('dolby vision') ||
    title.includes('dovi')
  ) {
    return 'DOVI';
  }
  if (rangeType.includes('hdr10+') || ext.includes('hdr10+') || title.includes('hdr10+')) {
    return 'HDR10+';
  }
  if (rangeType.includes('hdr') || ext.includes('hdr') || title.includes('hdr') || video.ColorTransfer === 'smpte2084') {
    return 'HDR10';
  }
  if (rangeType.includes('hlg') || video.ColorTransfer === 'arib-std-b67' || title.includes('hlg')) {
    return 'HLG';
  }
  return 'SDR';
}

function formatResolutionLabel(width?: number, height?: number, name?: string): string | undefined {
  const maxDim = Math.max(width ?? 0, height ?? 0);
  if (maxDim >= 3800 || (height ?? 0) >= 2000) return '4K';
  if (maxDim >= 1900 || (height ?? 0) >= 1000) return '1080P';
  if (maxDim >= 1200 || (height ?? 0) >= 700) return '720P';
  if (maxDim > 0) return 'SD';

  const n = (name ?? '').toLowerCase();
  if (n.includes('2160') || n.includes('4k')) return '4K';
  if (n.includes('1080')) return '1080P';
  if (n.includes('720')) return '720P';
  return undefined;
}

function formatBitrate(bps?: number): string | undefined {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return undefined;
  const mbps = bps / 1_000_000;
  return mbps >= 1 ? `${mbps.toFixed(1)} Mbps` : `${Math.round(bps / 1000)} Kbps`;
}

function formatFileSize(bytes?: number): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

function formatChannels(channels?: number): string | undefined {
  if (!channels || channels <= 0) return undefined;
  if (channels === 8) return '7.1';
  if (channels === 6) return '5.1';
  if (channels === 2) return '2.0';
  return `${channels}ch`;
}

export function extractMediaVersionSpec(source: MediaSourceLike, index = 0): MediaVersionSpec {
  const streams = source.MediaStreams ?? [];
  const video = streams.find((s) => s.Type?.toLowerCase() === 'video');
  const audio = streams.find((s) => s.Type?.toLowerCase() === 'audio');

  const width = video?.Width;
  const height = video?.Height;
  const resolutionLabel = formatResolutionLabel(width, height, source.Name);
  const videoCodec = normalizeVideoCodec(video?.Codec);
  const videoRangeType = normalizeVideoRangeType(video);
  const hdrLabel = videoRangeType === 'SDR' ? undefined : videoRangeType;
  const bitrate = source.Bitrate ?? video?.BitRate;
  const bitrateLabel = formatBitrate(bitrate);
  const size = source.Size;
  const sizeLabel = formatFileSize(size);
  const audioCodec = audio?.Codec?.toUpperCase();
  const audioChannels = audio?.Channels;
  const audioChannelsLabel = formatChannels(audioChannels);
  const container = source.Container?.toUpperCase();
  const isSingleLayerDv = isSingleLayerDolbyVisionSource(source);

  const parts: string[] = [];
  if (resolutionLabel) parts.push(resolutionLabel);
  if (hdrLabel) parts.push(hdrLabel);
  if (videoCodec) parts.push(videoCodec.toUpperCase());
  if (audioCodec) {
    parts.push(audioChannelsLabel ? `${audioCodec} ${audioChannelsLabel}` : audioCodec);
  }
  if (bitrateLabel) parts.push(bitrateLabel);
  if (sizeLabel) parts.push(sizeLabel);

  return {
    id: source.Id,
    name: source.Name?.trim() || `版本 ${index + 1}`,
    width,
    height,
    resolutionLabel,
    videoCodec,
    videoRangeType,
    hdrLabel,
    audioCodec,
    audioChannels,
    audioChannelsLabel,
    bitrate,
    bitrateLabel,
    size,
    sizeLabel,
    container,
    isSingleLayerDv,
    summary: parts.join(' · ') || source.Name?.trim() || `版本 ${index + 1}`,
  };
}

function pixelsOf(spec: MediaVersionSpec): number {
  if (spec.width && spec.height) return spec.width * spec.height;
  if (spec.resolutionLabel === '4K') return 3840 * 2160;
  if (spec.resolutionLabel === '1080P') return 1920 * 1080;
  if (spec.resolutionLabel === '720P') return 1280 * 720;
  if (spec.resolutionLabel === 'SD') return 720 * 480;
  return 0;
}

function isAtMost1080p(spec: MediaVersionSpec): boolean {
  if (spec.height && spec.width) {
    return spec.height <= 1120 && spec.width <= 1960;
  }
  return spec.resolutionLabel === '1080P' || spec.resolutionLabel === '720P' || spec.resolutionLabel === 'SD';
}

function rangeRank(range: VideoRangeKind): number {
  switch (range) {
    case 'DOVI':
      return 4;
    case 'HDR10+':
      return 3;
    case 'HDR10':
      return 2;
    case 'HLG':
      return 1;
    default:
      return 0;
  }
}

function scoreVersion(spec: MediaVersionSpec, preference: VersionPreference, hwdec: string): number {
  const pixels = pixelsOf(spec);
  const bitrateMbps = (spec.bitrate ?? 0) / 1_000_000;
  const isH264 = spec.videoCodec === 'h264';
  const compatBonus = spec.isSingleLayerDv ? -1_000_000 : 0;

  if (preference === 'quality') {
    // 像素量 -> 动态范围 -> 码率降序
    return compatBonus + pixels * 10 + rangeRank(spec.videoRangeType) * 100_000 + bitrateMbps;
  }

  if (preference === 'low-latency') {
    // 流畅优先：按码率升序优选 1080P/720P H.264
    const isSmoothRes = spec.resolutionLabel === '1080P' || spec.resolutionLabel === '720P';
    const resTier = isSmoothRes ? 100_000 : isAtMost1080p(spec) ? 50_000 : 0;
    const codecTier = isH264 ? 40_000 : 0;
    const bitratePenalty = bitrateMbps > 0 ? bitrateMbps * 100 : 1000;
    return compatBonus + resTier + codecTier - bitratePenalty;
  }

  // preference === 'auto'
  const isSoftwareDecode = !hwdec || hwdec === 'no';
  if (isSoftwareDecode) {
    // 老机软解：优先 <=1080P 且 H.264 的高码率版本，避免软解 4K HEVC/AV1 卡顿
    const atMost1080 = isAtMost1080p(spec);
    const tier =
      atMost1080 && isH264
        ? 400_000
        : atMost1080
          ? 250_000
          : isH264
            ? 150_000
            : 50_000;
    return compatBonus + tier + (atMost1080 ? pixels / 1000 : 0) + bitrateMbps * 10;
  }

  // 硬解模式：优先高分辨率与高动态范围
  return compatBonus + pixels * 10 + rangeRank(spec.videoRangeType) * 100_000 + bitrateMbps;
}

export function normalizeVersionPreference(raw: unknown): VersionPreference {
  if (raw === 'quality' || raw === 'low-latency' || raw === 'auto') return raw;
  return 'auto';
}

export function rankMediaVersions(
  sources: MediaSourceLike[],
  options: VersionSelectOptions = {}
): { recommendedId: string; ranked: RankedMediaVersion[] } {
  if (!sources || sources.length === 0) {
    return { recommendedId: '', ranked: [] };
  }
  const preference = normalizeVersionPreference(options.preference);
  const hwdec = typeof options.hwdec === 'string' ? options.hwdec : 'no';

  const scored = sources.map((source, idx) => {
    const spec = extractMediaVersionSpec(source, idx);
    const score = scoreVersion(spec, preference, hwdec);
    return { spec, score, idx };
  });

  const sorted = [...scored].sort((a, b) => b.score - a.score || a.idx - b.idx);
  const recommendedId = sorted[0].spec.id;

  const badgeText =
    preference === 'quality'
      ? '画质推荐'
      : preference === 'low-latency'
        ? '流畅推荐'
        : hwdec === 'no'
          ? '软解推荐'
          : '智能推荐';

  const ranked: RankedMediaVersion[] = sorted.map((entry) => {
    const isRecommended = entry.spec.id === recommendedId;
    return {
      spec: entry.spec,
      score: entry.score,
      isRecommended,
      badgeLabel: isRecommended && sources.length > 1 ? badgeText : undefined,
    };
  });

  return { recommendedId, ranked };
}

export function selectBestMediaVersion<T extends MediaSourceLike>(
  sources: T[],
  options: VersionSelectOptions = {}
): T | undefined {
  if (!sources || sources.length === 0) return undefined;
  if (options.preferredId) {
    const pinned = sources.find((s) => s.Id === options.preferredId);
    if (pinned) return pinned;
  }
  if (sources.length === 1) return sources[0];
  const { recommendedId } = rankMediaVersions(sources, options);
  return sources.find((s) => s.Id === recommendedId) ?? sources[0];
}
