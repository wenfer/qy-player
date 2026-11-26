/**
 * 本地 / WebDAV 视频目录海报探测辅助函数（QYP4-005）。
 *
 * 探测同目录下的 poster.(jpg|png|webp)、folder.(jpg|png|webp)、
 * cover.(jpg|jpeg|png|webp)、<videoStem>-poster.(jpg|png|webp)
 * 以及 NFO 内的本地相对 <thumb> 引用。所有路径均经过目录边界约束，
 * 拒绝 `..` 越权路径与远端 HTTP/HTTPS 链接。
 */

export const POSTER_IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp'] as const;

export interface ParsedImageCandidate {
  dir: string;
  fileName: string;
  fileNameLower: string;
  ext: 'jpg' | 'png' | 'webp';
}

export function normalizePosterExt(ext: string): 'jpg' | 'png' | 'webp' {
  const lower = ext.toLowerCase().replace(/^\./, '');
  if (lower === 'png') return 'png';
  if (lower === 'webp') return 'webp';
  return 'jpg';
}

export function parseImageCandidate(relativePath: string): ParsedImageCandidate | null {
  const slash = relativePath.lastIndexOf('/');
  const dir = slash === -1 ? '' : relativePath.slice(0, slash);
  const fileName = slash === -1 ? relativePath : relativePath.slice(slash + 1);
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return null;
  const rawExt = fileName.slice(dot + 1).toLowerCase();
  if (!POSTER_IMAGE_EXTS.includes(rawExt as (typeof POSTER_IMAGE_EXTS)[number])) {
    return null;
  }
  return {
    dir,
    fileName,
    fileNameLower: fileName.toLowerCase(),
    ext: normalizePosterExt(rawExt),
  };
}

/**
 * 解析 NFO 中记录的本地相对 <thumb> 路径。
 * 拒绝远端 URL（http/https/ftp/data/file）、绝对路径与 `..` 越界段。
 */
export function resolveNfoLocalThumb(
  nfoDir: string,
  thumbs: ReadonlyArray<string>,
  imagesByLowerPath: ReadonlyMap<string, string>
): string | null {
  for (const raw of thumbs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) continue;
    if (trimmed.startsWith('/') || trimmed.startsWith('\\')) continue;
    const cleaned = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
    const cleanNoQuery = cleaned.split(/[?#]/)[0];
    if (!cleanNoQuery) continue;
    const segments = cleanNoQuery.split('/').filter((s) => s.length > 0 && s !== '.');
    if (segments.length === 0 || segments.some((s) => s === '..')) continue;
    const candidateRel = nfoDir ? `${nfoDir}/${segments.join('/')}` : segments.join('/');
    const matched = imagesByLowerPath.get(candidateRel.toLowerCase());
    if (matched) return matched;
  }
  return null;
}

export interface PosterSelectionInput {
  dirImages?: ReadonlyMap<string, string>;
  seriesDirImages?: ReadonlyMap<string, string>;
  itemStems?: ReadonlyArray<string>;
  seasonNumber?: number;
  kind: 'movie' | 'series' | 'season' | 'episode' | 'video';
  nfoDir?: string;
  nfoThumbs?: ReadonlyArray<string>;
  imagesByLowerPath: ReadonlyMap<string, string>;
  enableNfo: boolean;
  preferNfoPoster: boolean;
}

export interface SelectedPosterCandidate {
  relativePath: string;
  source: 'nfo' | 'sidecar';
}

function findByBaseNames(
  dirImages: ReadonlyMap<string, string> | undefined,
  baseNames: ReadonlyArray<string>
): string | null {
  if (!dirImages || dirImages.size === 0) return null;
  for (const base of baseNames) {
    const lowerBase = base.toLowerCase();
    for (const ext of POSTER_IMAGE_EXTS) {
      const hit = dirImages.get(`${lowerBase}.${ext}`);
      if (hit) return hit;
    }
  }
  return null;
}

function findSidecarPoster(input: PosterSelectionInput): string | null {
  const { dirImages, seriesDirImages, itemStems = [], kind, seasonNumber } = input;
  const stemNames: string[] = [];
  for (const stem of itemStems) {
    stemNames.push(`${stem}-poster`, `${stem}-cover`, `${stem}-thumb`, stem);
  }
  const stemHit = findByBaseNames(dirImages, stemNames);
  if (stemHit) return stemHit;

  if (kind === 'season' && seasonNumber !== undefined) {
    const padded = String(seasonNumber).padStart(2, '0');
    const seasonNames =
      seasonNumber === 0
        ? ['season-specials-poster', 'season00-poster', 'season-specials', 'poster', 'folder']
        : [`season${padded}-poster`, `season${seasonNumber}-poster`, `season${padded}`, 'poster', 'folder'];
    const hitInDir = findByBaseNames(dirImages, seasonNames);
    if (hitInDir) return hitInDir;
    const hitInSeries = findByBaseNames(
      seriesDirImages,
      seasonNumber === 0
        ? ['season-specials-poster', 'season00-poster']
        : [`season${padded}-poster`, `season${seasonNumber}-poster`]
    );
    if (hitInSeries) return hitInSeries;
  }

  return findByBaseNames(dirImages, ['poster', 'folder', 'cover']);
}

export function selectPosterCandidate(input: PosterSelectionInput): SelectedPosterCandidate | null {
  const nfoMatch =
    input.enableNfo && input.nfoThumbs && input.nfoThumbs.length > 0
      ? resolveNfoLocalThumb(input.nfoDir ?? '', input.nfoThumbs, input.imagesByLowerPath)
      : null;
  const sidecarMatch = findSidecarPoster(input);

  if (input.preferNfoPoster) {
    if (nfoMatch) return { relativePath: nfoMatch, source: 'nfo' };
    if (sidecarMatch) return { relativePath: sidecarMatch, source: 'sidecar' };
    return null;
  }
  if (sidecarMatch) return { relativePath: sidecarMatch, source: 'sidecar' };
  if (nfoMatch) return { relativePath: nfoMatch, source: 'nfo' };
  return null;
}
