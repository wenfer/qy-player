import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceAdapter, SourceEntry, ScanDriver } from '../library-sources/types';
import type { CatalogFileRow, CatalogItemRow, CatalogRepository } from '../catalog/repository';
import { classifyPath, normalizeNameKey, type Classification } from './classifier';
import { parseAudioTagsFromBuffer, AUDIO_DURATION_PARSER_VERSION, type ParsedAudioTags } from './tag-parser';
import { saveCoverFromTags, saveLyricsFromTags, saveVideoPoster } from './cover-service';
import { parseImageCandidate, selectPosterCandidate } from './poster-probe';
import { parseCue } from './cue-parser';
import { decodeNfoBuffer, parseNfoXml, NfoParseError } from '../metadata/nfo-parser';
import { applyNfoMetadata } from '../metadata/metadata-merger';
import type { MetadataValue, NfoMetadata, ProviderStore } from '../metadata/types';
import { runBounded } from './job-controller';

/**
 * Local media scanner core (plan §6, QYP2-009).
 *
 * - `walkSourceTree` turns a one-level adapter listing into a deterministic
 *   depth-first recursive walk (async iteration only, never readdirSync).
 * - `createLocalScanDriver` classifies + upserts entries with a fingerprint
 *   (size:mtime) so unchanged files skip all rework on later scans.
 * - `markAvailabilityAfterScan` downgrades availability to 'missing' ONLY
 *   after a successful full scan (plan §6.1) — never on failure, cancel,
 *   resume/partial runs, or an empty seen-set.
 */

export const DEFAULT_MAX_ENTRIES = 100_000;
export const DEFAULT_MAX_DEPTH = 32;

export interface WalkOptions {
  maxEntries?: number;
  maxDepth?: number;
}

interface WalkState {
  count: number;
  resuming: boolean;
  cursor: string;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const err = new Error('Scan cancelled');
    err.name = 'AbortError';
    throw err;
  }
}

async function* walkDirOnce(
  adapter: SourceAdapter,
  dir: string,
  depth: number,
  state: WalkState,
  opts: Required<WalkOptions>,
  signal: AbortSignal
): AsyncGenerator<SourceEntry> {
  if (depth > opts.maxDepth) {
    throw new Error(`目录层级超过上限 ${opts.maxDepth}，扫描终止（不会标记缺失）`);
  }
  const entries: SourceEntry[] = [];
  for await (const entry of adapter.list(dir, signal)) {
    throwIfAborted(signal);
    entries.push(entry);
  }
  // Deterministic order: the resume cursor ("skip until path === cursor")
  // and the movie-group flush-on-dir-change logic both rely on it.
  entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
  for (const entry of entries) {
    state.count += 1;
    if (state.count > opts.maxEntries) {
      // Hard failure, not silent truncation: silent truncation could mark
      // the skipped subtree as missing after a "successful" run.
      throw new Error(`扫描条目超过上限 ${opts.maxEntries}，扫描终止（不会标记缺失）`);
    }
    if (state.resuming) {
      if (entry.relativePath === state.cursor) state.resuming = false;
      continue;
    }
    yield entry;
    if (entry.isDirectory) {
      yield* walkDirOnce(adapter, entry.relativePath, depth + 1, state, opts, signal);
    }
  }
}

async function* walkDir(
  adapter: SourceAdapter,
  state: WalkState,
  opts: Required<WalkOptions>,
  signal: AbortSignal
): AsyncGenerator<SourceEntry> {
  yield* walkDirOnce(adapter, '', 0, state, opts, signal);
  if (state.resuming) {
    // Cursor vanished (path deleted/renamed since the interrupted run):
    // a skipped-everything walk must not be mistaken for an empty source.
    // Restart from the root with resume disabled — full coverage is the
    // safe outcome; the duplicate work is bounded by the entry cap.
    state.resuming = false;
    state.cursor = '';
    state.count = 0;
    yield* walkDirOnce(adapter, '', 0, state, opts, signal);
  }
}

/**
 * Recursive traversal over any adapter, always starting at the source root.
 * The controller passes the resume cursor as `startPath` (plan §6.1): when
 * non-empty, entries up to and including that exact path are skipped; if
 * the cursor no longer exists the walk restarts from the beginning (a
 * partially-skipped walk must never masquerade as a complete one).
 */
export async function* walkSourceTree(
  adapter: SourceAdapter,
  startPath: string,
  signal: AbortSignal,
  options: WalkOptions = {}
): AsyncGenerator<SourceEntry> {
  const opts: Required<WalkOptions> = {
    maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
  };
  const state: WalkState = { count: 0, resuming: startPath !== '', cursor: startPath };
  yield* walkDir(adapter, state, opts, signal);
}

interface BufferedCandidate {
  entry: SourceEntry;
  parsed: Classification;
}

export interface LocalScanDriver extends ScanDriver {
  /** Video files seen in this run (for availability finalization). */
  readonly seen: ReadonlySet<string>;
}

/** filename without extension, lowercased (episode/video NFO matching). */
function stemOf(relativePath: string): string {
  const fileName = relativePath.split('/').pop() ?? relativePath;
  const dot = fileName.lastIndexOf('.');
  return (dot === -1 ? fileName : fileName.slice(0, dot)).toLowerCase();
}

/** Directory of a relative path ('' at root). */
function dirOf(relativePath: string): string {
  return relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : '';
}

/**
 * The series-level directory for an episode path: strip a trailing season
 * segment ("Season 01", "s1", "Specials"); otherwise the episode dir itself.
 */
function seriesDirOf(episodeDir: string): string {
  if (/\/(?:season[\s._-]?\d{1,2}|s\d{1,2}|specials)$/i.test(episodeDir)) {
    return episodeDir.slice(0, episodeDir.lastIndexOf('/'));
  }
  return episodeDir;
}

/**
 * Persist a parsed NFO payload as per-field provenance rows (plan §9.2).
 * Sparse application: fields the NFO does not carry keep their previous
 * values; a parse failure never erases anything.
 */
function persistNfoMetadata(
  repo: CatalogRepository,
  itemId: number,
  meta: NfoMetadata
): void {
  const existing: ProviderStore = {};
  for (const row of repo.listMetadataSources(itemId)) {
    let decoded: unknown = null;
    try {
      decoded = row.value === null ? null : JSON.parse(row.value);
    } catch {
      decoded = row.value; // non-JSON legacy row: kept as plaintext
    }
    const slot = existing[row.field] ?? (existing[row.field] = {});
    slot[row.provider as keyof (typeof slot)] = {
      value: decoded as MetadataValue,
      revision: row.revision,
      updatedAt: row.updated_at ?? 0,
    };
  }
  const outcome = applyNfoMetadata(existing, meta);
  for (const field of outcome.changedFields) {
    const slot = outcome.store[field]?.nfo;
    if (slot) repo.upsertMetadataSource(itemId, field, 'nfo', slot.value);
  }
}

/**
 * Driver factory. Note `maxEntries` must stay aligned with the job
 * controller's cap so the walker fails the run before the controller
 * silently drops entries (R3).
 */
export function createLocalScanDriver(deps: {
  repo: CatalogRepository;
  sourceId: number;
  /**
   * Containment-checked NFO content reader (wired by the IPC layer through
   * the source adapter). When absent, NFO files are skipped silently.
   */
  readNfo?: (relativePath: string, signal: AbortSignal) => Promise<Buffer>;
  /**
   * Fingerprint hook (QYP2-014): WebDAV prefers `etag:<etag>` and falls
   * back to the local size:mtime format. Defaults to local behavior.
   */
  fingerprintOf?: (entry: SourceEntry) => string | undefined;
  /**
   * 音频标签读取（QYP3-004）：本地来源挂 fs 读取；WebDAV 不挂 →
   * 只用文件名启发式（网络读全文件太贵，计划 §6）。
   */
  readAudio?: (entry: SourceEntry, signal: AbortSignal) => Promise<Buffer | null>;
  /** 封面落盘目录（QYP3-005）；缺省则不落盘（has_cover 仍入行）。 */
  coversDir?: string;
  /** 歌词落盘目录（QYP3-019）；缺省则不落盘（has_lyrics 仍入行）。 */
  lyricsDir?: string;
  /** CUE 文本读取（QYP3-006）：本地=fs；WebDAV=bounded GET。缺省则 CUE 跳过。 */
  readText?: (entry: SourceEntry, signal: AbortSignal) => Promise<Buffer | null>;
  /**
   * 来源用途标记（QYP3-039/041）：'music' 只索引音频（跳过视频/NFO），
   * 'video' 只索引视频（跳过音频/CUE）。不支持混放，缺省按视频处理。
   */
  purpose?: 'music' | 'video';
  /**
   * 上次扫描时的**时长解析能力版本**（QYP3-052）。
   */
  durationScanVersion?: number;
  /** 本轮扫描收尾时回调（写回新的时长解析能力版本）。 */
  onDurationScanVersion?: (version: number) => void;
  /** QYP4-005：是否启用 NFO 解析（关闭后仅按文件名解析，默认 true）。 */
  enableNfo?: boolean;
  /** QYP4-005：是否优先使用 NFO 指定的海报封面（默认 true）。 */
  preferNfoPoster?: boolean;
  /** QYP4-005：受目录边界保护的本地/WebDAV 海报图片读取钩子。 */
  readImage?: (relativePath: string, signal: AbortSignal) => Promise<Buffer | null>;
}): LocalScanDriver {
  const { repo, sourceId } = deps;
  const purpose = deps.purpose ?? 'video';
  const enableNfo = deps.enableNfo ?? true;
  const preferNfoPoster = deps.preferNfoPoster ?? true;
  // Existing files snapshot: cheap in-driver change detection without extra
  // repository queries per entry.
  const allFileRows = repo.listFilesBySource(sourceId);
  const filesIndex = new Map<string, Pick<CatalogFileRow, 'fingerprint' | 'item_id'>>(
    allFileRows.map((f) => [f.relative_path, { fingerprint: f.fingerprint, item_id: f.item_id }])
  );
  const existingItemsById = new Map<number, CatalogItemRow>(
    repo.listItemsBySource(sourceId).map((it) => [it.id, it])
  );
  // 音频指纹基线（QYP3-003）：music_tracks 自持，与视频 catalog_files 分离。
  const musicIndex = new Map<string, { fingerprint: string; duration: number | null }>(
    repo.listMusicTracks(sourceId).map((r) => [`audio:${r.source_key}`, r])
  );
  // 时长解析能力升级过（QYP3-052）：这一轮要把存量行的空时长补上
  const refillDuration = (deps.durationScanVersion ?? 0) < AUDIO_DURATION_PARSER_VERSION;
  const seen = new Set<string>();
  const cueFiles: SourceEntry[] = [];
  const stemItem = new Map<string, number>();
  const seriesIdByKey = new Map<string, number>();
  const seasonIdByKey = new Map<string, number>();
  const seriesItemByDir = new Map<string, number>();
  const seasonItemByDir = new Map<string, number>();
  const dirMovieNfo = new Map<string, { dir: string; meta: NfoMetadata }>();
  const dirShowNfo = new Map<string, { dir: string; meta: NfoMetadata }>();
  const dirSeasonNfo = new Map<string, { dir: string; meta: NfoMetadata }>();
  const pendingStemNfo = new Map<string, { dir: string; meta: NfoMetadata }>();
  // QYP4-005: 海报候选索引与目录图库
  const imagesByLowerPath = new Map<string, string>();
  const imagesByDir = new Map<string, Map<string, string>>();
  const nfoThumbsByItem = new Map<number, { nfoDir: string; thumbs: string[] }>();
  const posterTargets = new Map<
    number,
    {
      itemId: number;
      kind: 'movie' | 'series' | 'season' | 'episode' | 'video';
      dir: string;
      stems: Set<string>;
      seasonNumber?: number;
      seriesDir?: string;
    }
  >();

  function registerPosterTarget(
    itemId: number,
    kind: 'movie' | 'series' | 'season' | 'episode' | 'video',
    dir: string,
    stem?: string,
    seasonNumber?: number,
    seriesDir?: string
  ): void {
    let slot = posterTargets.get(itemId);
    if (!slot) {
      slot = {
        itemId,
        kind,
        dir,
        stems: new Set<string>(),
        ...(seasonNumber !== undefined ? { seasonNumber } : {}),
        ...(seriesDir !== undefined ? { seriesDir } : {}),
      };
      posterTargets.set(itemId, slot);
    }
    if (stem) slot.stems.add(stem);
    if (seasonNumber !== undefined && slot.seasonNumber === undefined) slot.seasonNumber = seasonNumber;
    if (seriesDir !== undefined && slot.seriesDir === undefined) slot.seriesDir = seriesDir;
  }

  function applyNfoForTarget(targetId: number, nfoDir: string, meta: NfoMetadata): void {
    persistNfoMetadata(repo, targetId, meta);
    if (meta.thumbs.length > 0) {
      nfoThumbsByItem.set(targetId, { nfoDir, thumbs: meta.thumbs });
    }
  }

  async function enrichFromNfo(relativePath: string, signal: AbortSignal): Promise<void> {
    if (!enableNfo || !deps.readNfo) return;
    const fileName = relativePath.split('/').pop() ?? relativePath;
    const dir = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : '';
    const stem = fileName.replace(/\.nfo$/i, '').toLowerCase();
    try {
      const meta = parseNfoXml(decodeNfoBuffer(await deps.readNfo(relativePath, signal)));
      let target: number | undefined;
      if (meta.kind === 'tvshow') {
        target = seriesItemByDir.get(dir);
        if (target === undefined) dirShowNfo.set(dir, { dir, meta });
      } else if (meta.kind === 'season') {
        target = seasonItemByDir.get(dir);
        if (target === undefined) dirSeasonNfo.set(dir, { dir, meta });
      } else if (stem === 'movie') {
        dirMovieNfo.set(dir, { dir, meta });
      } else {
        target = stemItem.get(`${dir}:${stem}`);
        if (target === undefined) pendingStemNfo.set(`${dir}:${stem}`, { dir, meta });
      }
      if (target !== undefined) applyNfoForTarget(target, dir, meta);
    } catch (err) {
      // Plan §9.2: a bad NFO never erases metadata; record and continue.
      console.error(
        '[NFO] 解析失败（保留旧值）:', relativePath,
        err instanceof NfoParseError ? err.message : err instanceof Error ? err.message : err
      );
    }
  }

  const fingerprintFor = (entry: SourceEntry): string | undefined =>
    deps.fingerprintOf
      ? deps.fingerprintOf(entry)
      : entry.size !== undefined && entry.mtime !== undefined
        ? `${entry.size}:${Math.floor(entry.mtime)}`
        : undefined;

  const driver: LocalScanDriver = {
    seen,

    async index(entry, signal) {
      throwIfAborted(signal);
      if (entry.isDirectory) return;
      const parsed = classifyPath(entry.relativePath);
      if (parsed.fileClass === 'nfo') {
        // NFO 跟视频域走（QYP3-039）：仅音乐来源不读 NFO；受 scraper.enableNfo 开关控制
        if (purpose === 'music' || !enableNfo) return;
        await enrichFromNfo(entry.relativePath, signal);
        return;
      }
      if (parsed.fileClass === 'sidecar' && purpose !== 'music') {
        const img = parseImageCandidate(entry.relativePath);
        if (img) {
          imagesByLowerPath.set(entry.relativePath.toLowerCase(), entry.relativePath);
          let dirMap = imagesByDir.get(img.dir);
          if (!dirMap) {
            dirMap = new Map<string, string>();
            imagesByDir.set(img.dir, dirMap);
          }
          dirMap.set(img.fileNameLower, entry.relativePath);
        }
        return;
      }
      // Other sidecar/ignored files are recognized but not indexed; image
      // sidecar display is a later task.
      // 音频（QYP3-003）：入库 music_tracks；标签优先，WebDAV 无标签
      // 读取钩子时回退文件名启发式（classifier audioInfoOf）。
      if (parsed.fileClass === 'audio') {
        if (parsed.isSample) return;
        // 仅视频来源不索引音频（QYP3-039）
        if (purpose === 'video') return;
        seen.add(entry.relativePath);
        const audioFingerprint = fingerprintFor(entry);
        const audioExisting = musicIndex.get(`audio:${entry.relativePath}`);
        if (audioExisting && audioFingerprint && audioExisting.fingerprint === audioFingerprint) {
          // 指纹没变：除了"解析器升级后还要补空时长"这一种情况，一律跳过
          const missingDuration = !(typeof audioExisting.duration === 'number' && audioExisting.duration > 0);
          if (!(refillDuration && missingDuration)) return;
        }

        let tags: ParsedAudioTags = {
          hasCover: false,
          format: 'unknown',
          ...(parsed.audio ? { title: parsed.audio.title, artist: parsed.audio.artist, trackNo: parsed.audio.trackNo } : {}),
        };
        let headBuf: Buffer | null = null;
        if (deps.readAudio) {
          try {
            headBuf = await deps.readAudio(entry, signal);
            if (headBuf) {
              // fileSize 是**完整文件大小**（headBuf 只有前 512 KiB）：CBR mp3
              // 靠它反推时长（QYP3-052）
              tags = parseAudioTagsFromBuffer(headBuf, parsed.audio, entry.size);
            }
          } catch {
            // 标签读取失败：文件名启发式结果已就位，扫描不中断。
          }
        }
        // QYP3-060：本轮真的读到并解析了头部，has_cover/has_lyrics 才算
        // "已判定"；读取失败/无读取钩子时传 undefined（= 未判定），仓储层
        // COALESCE 保留旧值——网络抖动一次不该抹掉上一轮辛苦提取的封面/歌词
        const tagsKnown = deps.readAudio !== undefined && headBuf !== null;
        const ext = entry.relativePath.split('.').pop()?.toLowerCase() ?? '';
        const dirs = entry.relativePath.split('/').slice(0, -1);
        const trackId = repo.upsertMusicTrack({
          sourceId,
          sourceKey: entry.relativePath,
          path: entry.relativePath,
          title: tags.title ?? parsed.audio?.title ?? entry.relativePath.split('/').pop() ?? '未知曲目',
          // 目录启发式：歌手 = 上上级目录、专辑 = 父目录（标签缺失时）
          artist: tags.artist ?? parsed.audio?.artist ?? (dirs.length >= 2 ? dirs[dirs.length - 2] : undefined),
          album: tags.album ?? (dirs.length >= 1 ? dirs[dirs.length - 1] : undefined),
          albumartist: tags.albumartist,
          trackNo: tags.trackNo ?? parsed.audio?.trackNo,
          discNo: tags.discNo,
          year: tags.year,
          duration: tags.duration,
          codec: ext || undefined,
          hasCover: tagsKnown ? tags.hasCover : undefined,
          hasLyrics: tagsKnown ? tags.lyrics !== undefined : undefined,
          fingerprint: audioFingerprint,
        });
        // 封面落盘（QYP3-005）：内嵌 picture 优先；失败静默（占位图兜底）
        if (deps.coversDir && headBuf && tags.hasCover) {
          try {
            await saveCoverFromTags(trackId, headBuf, deps.coversDir);
          } catch {
            // 落盘失败不影响入库
          }
        }
        // 歌词落盘（QYP3-019）：标签歌词透传 .lrc（人工可编辑，受保护）
        if (deps.lyricsDir && tags.lyrics) {
          try {
            await saveLyricsFromTags(trackId, deps.lyricsDir, tags.lyrics);
          } catch {
            // 失败不影响入库
          }
        }
        return;
      }
      // CUE 描述文件（QYP3-006）：收进列表，finalize 统一解析
      if (parsed.fileClass === 'audio-cue') {
        // 仅视频来源不索引 CUE（QYP3-039）
        if (purpose === 'video') return;
        cueFiles.push(entry);
        return;
      }
      if (parsed.fileClass !== 'video' || parsed.isSample) return;
      // 仅音乐来源不索引视频（QYP3-039）
      if (purpose === 'music') return;

      seen.add(entry.relativePath);
      // Default fingerprint is size + mtime (ms). mtime is floored to an
      // integer for stability; if an adapter ever reports seconds the
      // format must be bumped so old fingerprints do not silently match.
      // WebDAV overrides this with the etag-preferring hook (plan §6.1).
      const fingerprint = fingerprintFor(entry);
      const existing = filesIndex.get(entry.relativePath);
      // Incremental skip: identical size+mtime means nothing changed, so no
      // re-upsert and (later) no re-enrichment for this file. Still register
      // poster targets so sidecar/NFO posters can be backfilled when missing.
      if (existing && fingerprint && existing.fingerprint === fingerprint) {
        const existingItem = existingItemsById.get(existing.item_id);
        if (existingItem) {
          const itemDir = dirOf(entry.relativePath);
          const itemKind = existingItem.kind as 'movie' | 'series' | 'season' | 'episode' | 'video';
          registerPosterTarget(existingItem.id, itemKind, itemDir, stemOf(entry.relativePath));
          if (itemKind === 'episode' && existingItem.parent_id !== null) {
            const seasonRow = existingItemsById.get(existingItem.parent_id);
            if (seasonRow) {
              const sDir = seriesDirOf(itemDir);
              seasonItemByDir.set(itemDir, seasonRow.id);
              registerPosterTarget(
                seasonRow.id,
                'season',
                itemDir,
                undefined,
                seasonRow.season_number ?? undefined,
                sDir
              );
              if (seasonRow.parent_id !== null) {
                const seriesRow = existingItemsById.get(seasonRow.parent_id);
                if (seriesRow) {
                  seriesItemByDir.set(sDir, seriesRow.id);
                  registerPosterTarget(seriesRow.id, 'series', sDir);
                }
              }
            }
          }
        }
        return;
      }

      if (parsed.episode) {
        const e = parsed.episode;
        const seriesKey = `series:${normalizeNameKey(e.seriesTitle)}`;
        let seriesId = seriesIdByKey.get(seriesKey);
        if (seriesId === undefined) {
          seriesId = repo.upsertItem({
            sourceId,
            sourceKey: seriesKey,
            kind: 'series',
            title: e.seriesTitle,
          });
          seriesIdByKey.set(seriesKey, seriesId);
        }
        // Register for tvshow.nfo lookups (series dir = parent of the
        // season dir, or the episode's own dir when there is none).
        const episodeDir = dirOf(entry.relativePath);
        const seriesDir = seriesDirOf(episodeDir);
        seriesItemByDir.set(seriesDir, seriesId);
        registerPosterTarget(seriesId, 'series', seriesDir);
        const pendingShow = dirShowNfo.get(seriesDir);
        if (pendingShow) {
          dirShowNfo.delete(seriesDir);
          applyNfoForTarget(seriesId, pendingShow.dir, pendingShow.meta);
        }
        const seasonKey = `${seriesKey}:s${e.season}`;
        let seasonId = seasonIdByKey.get(seasonKey);
        if (seasonId === undefined) {
          seasonId = repo.upsertItem({
            sourceId,
            sourceKey: seasonKey,
            parentId: seriesId,
            kind: 'season',
            seasonNumber: e.season,
            title: e.season === 0 ? '特别篇' : `第 ${e.season} 季`,
          });
          seasonIdByKey.set(seasonKey, seasonId);
        }
        seasonItemByDir.set(episodeDir, seasonId);
        registerPosterTarget(seasonId, 'season', episodeDir, undefined, e.season, seriesDir);
        const pendingSeason = dirSeasonNfo.get(episodeDir);
        if (pendingSeason) {
          dirSeasonNfo.delete(episodeDir);
          applyNfoForTarget(seasonId, pendingSeason.dir, pendingSeason.meta);
        }
        const episodeId = repo.upsertItem({
          sourceId,
          sourceKey: `${seriesKey}:s${e.season}e${e.episode}`,
          parentId: seasonId,
          kind: 'episode',
          seasonNumber: e.season,
          episodeNumber: e.episode,
          ...(e.episodeTitle ? { title: e.episodeTitle } : {}),
        });
        const epStem = stemOf(entry.relativePath);
        stemItem.set(`${dirOf(entry.relativePath)}:${epStem}`, episodeId);
        registerPosterTarget(episodeId, 'episode', episodeDir, epStem);
        repo.upsertFile({
          sourceId,
          itemId: episodeId,
          relativePath: entry.relativePath,
          size: entry.size,
          mtime: entry.mtime,
          fingerprint,
        });
      } else {
        // Movie/video candidate: group per directory, choose the main file
        // by size + extras markers (never "first file"), attach extras,
        // drop samples. DFS order keeps a directory's files contiguous.
        const dir = entry.relativePath.includes('/')
          ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/'))
          : '';
        if (dir !== bufferedDir) {
          flushGroup();
          bufferedDir = dir;
        }
        buffer.push({ entry, parsed });
      }
      filesIndex.set(entry.relativePath, { fingerprint: fingerprint ?? null, item_id: existing?.item_id ?? 0 });
    },

    async enrich(_entry, signal) {
      if (!enrichPromise) {
        enrichPromise = runFinalEnrichment(signal);
      }
      await enrichPromise;
    },

    async finalize(signal) {
      if (!enrichPromise) {
        enrichPromise = runFinalEnrichment(signal);
      }
      await enrichPromise;
    },
  };

  let bufferedDir: string | null = null;
  let buffer: BufferedCandidate[] = [];
  let finalized = false;
  let enrichPromise: Promise<void> | null = null;

  async function runFinalEnrichment(signal: AbortSignal): Promise<void> {
    await finalizeGroups(signal);
    if (purpose === 'music' || !deps.coversDir || !deps.readImage || posterTargets.size === 0) {
      return;
    }
    if (imagesByLowerPath.size === 0) return;

    for (const target of posterTargets.values()) {
      if (signal.aborted) break;
      try {
        const metaRows = repo.listMetadataSources(target.itemId);
        if (metaRows.some((r) => r.field === 'poster' && r.provider === 'manual')) {
          continue;
        }
        let nfoInfo = nfoThumbsByItem.get(target.itemId);
        if (!nfoInfo && enableNfo) {
          const nfoThumbsRow = metaRows.find((r) => r.field === 'thumbs' && r.provider === 'nfo');
          if (nfoThumbsRow?.value) {
            try {
              const parsed = JSON.parse(nfoThumbsRow.value);
              if (Array.isArray(parsed)) {
                const thumbs = parsed.filter((t): t is string => typeof t === 'string');
                if (thumbs.length > 0) nfoInfo = { nfoDir: target.dir, thumbs };
              }
            } catch {
              // ignore malformed cached thumbs JSON
            }
          }
        }
        const chosen = selectPosterCandidate({
          dirImages: imagesByDir.get(target.dir),
          seriesDirImages: target.seriesDir !== undefined ? imagesByDir.get(target.seriesDir) : undefined,
          itemStems: [...target.stems],
          seasonNumber: target.seasonNumber,
          kind: target.kind,
          nfoDir: nfoInfo?.nfoDir ?? target.dir,
          nfoThumbs: nfoInfo?.thumbs ?? [],
          imagesByLowerPath,
          enableNfo,
          preferNfoPoster,
        });
        if (!chosen) continue;

        const expectedProvider = chosen.source === 'nfo' ? 'nfo' : 'scraper';
        const existingSlot = metaRows.find((r) => r.field === 'poster' && r.provider === expectedProvider);
        const staleNfoSlot =
          expectedProvider === 'scraper'
            ? metaRows.find((r) => r.field === 'poster' && r.provider === 'nfo')
            : undefined;
        if (existingSlot?.value && !staleNfoSlot) {
          try {
            const url = JSON.parse(existingSlot.value) as unknown;
            if (typeof url === 'string' && url.startsWith('qy-file://covers/')) {
              const fileName = url.slice('qy-file://covers/'.length);
              if (fileName && existsSync(join(deps.coversDir, fileName))) {
                continue;
              }
            }
          } catch {
            // re-generate on malformed JSON
          }
        }

        const buf = await deps.readImage(chosen.relativePath, signal);
        if (!buf || buf.length === 0) continue;
        const ext = chosen.relativePath.split('.').pop()?.toLowerCase() ?? 'jpg';
        const saved = await saveVideoPoster(target.itemId, buf, ext, deps.coversDir);
        if (!saved) continue;
        repo.upsertMetadataSource(target.itemId, 'poster', expectedProvider, saved.url);
        if (expectedProvider === 'scraper') {
          repo.deleteMetadataSource(target.itemId, 'poster', 'nfo');
        }
      } catch {
        // 单条海报读取或落盘失败不阻塞扫描流程
      }
    }
  }

  /** End-of-scan finalize: idempotent, runs at most once. */
  async function finalizeGroups(signal: AbortSignal): Promise<void> {
    if (finalized) return;
    finalized = true;
    flushGroup();
    await processCueFiles(signal);
    // 仅视频来源的批次里没有音频路径（QYP3-039），跑清理会把存量音轨
    // 全部误标删除——必须跳过；'all'/'music' 才允许收尾清理音轨。
    if (purpose !== 'video') cleanupMissingMusic();
    // 补时长那一轮到此为止（QYP3-052）：写回版本号，下次扫描恢复增量跳过。
    // 只有音乐来源真的解析过时长——视频来源的扫描绝不能把这个版本顶上去，
    // 否则音乐来源永远等不到补解析。
    if (refillDuration && purpose === 'music') {
      deps.onDurationScanVersion?.(AUDIO_DURATION_PARSER_VERSION);
    }
  }

  /** 音轨可用性（QYP3-014）：全量扫描收尾清理已消失的音轨。 */
  function cleanupMissingMusic(): void {
    const seenMusicKeys = new Set(
      [...seen].filter((p) => /\.(mp3|flac|m4a|aac|ogg|oga|opus|wav|wma|ape|wv|tta|tak|aiff|aif|alac|dsf|dff|mpc|mka|ac3|dts|amr|au|ra)$/i.test(p.split('/').pop() ?? ''))
    );
    // CUE 分轨行以 cue:<cuePath> 为键——CUE 本身仍在批次里就保留
    for (const cue of cueFiles) seenMusicKeys.add(`cue:${cue.relativePath}`);
    repo.deleteMusicTracksNotSeen(sourceId, seenMusicKeys);
  }

  /**
   * CUE 分轨入库（QYP3-006，strict）：引用的音频文件必须在本次扫描
   * 批次里（按文件名与 seen 集合匹配），缺失即整张跳过并告警。
   */
  async function processCueFiles(signal: AbortSignal): Promise<void> {
    if (cueFiles.length === 0) return;
    // basename → relativePath（CUE 里的 FILE 通常只有文件名）
    const byBasename = new Map<string, string>();
    for (const seenPath of seen) {
      const name = seenPath.split('/').pop() ?? seenPath;
      const lower = name.toLowerCase();
      if (!byBasename.has(lower)) byBasename.set(lower, seenPath);
    }
    const knownLower = new Set([...seen].map((p) => p.toLowerCase()));
    await runBounded(
      cueFiles,
      4,
      (cueEntry, sig) => processOneCue(cueEntry, knownLower, byBasename, sig),
      signal
    );
  }

  async function processOneCue(
    entry: SourceEntry,
    knownLower: ReadonlySet<string>,
    byBasename: ReadonlyMap<string, string>,
    signal: AbortSignal
  ): Promise<void> {
    if (!deps.readText) return;
    try {
      const buf = await deps.readText(entry, signal);
      if (!buf) return;
      const cue = parseCue(buf.toString('utf8'));
      if (cue.entries.length === 0) return;
      // strict：把 FILE 名解析到 seen 里的相对路径；解析不到 = 整张跳过
      const resolved: Array<{ entry: (typeof cue.entries)[number]; audio: string }> = [];
      let missing = false;
      for (const e of cue.entries) {
        const rel = knownLower.has(e.audioFile.toLowerCase())
          ? e.audioFile
          : byBasename.get(e.audioFile.toLowerCase());
        if (!rel) {
          missing = true;
          break;
        }
        resolved.push({ entry: e, audio: rel });
      }
      if (missing || resolved.length === 0) {
        console.warn('[CUE] 引用的音频文件缺失，整张跳过:', entry.relativePath);
        return;
      }
      const fingerprint = fingerprintFor(entry);
      const trackId = repo.upsertMusicTrack({
        sourceId,
        sourceKey: `cue:${entry.relativePath}`,
        path: resolved[0].audio,
        title: cue.entries[0].title,
        codec: resolved[0].audio.split('.').pop()?.toLowerCase(),
        fingerprint,
      });
      repo.replaceMusicCueEntries(
        trackId,
        resolved.map((r, i) => ({
          position: i,
          title: r.entry.title,
          start: r.entry.start,
          end: r.entry.end,
        }))
      );
    } catch (err) {
      console.warn('[CUE] 解析失败:', entry.relativePath, err instanceof Error ? err.message : err);
    }
  }

  function flushGroup(): void {
    const groupDir = bufferedDir;
    if (buffer.length === 0) {
      bufferedDir = null;
      return;
    }
    const candidates = buffer.filter((c) => !c.parsed.isExtra);
    const extras = buffer.filter((c) => c.parsed.isExtra);
    buffer = [];
    bufferedDir = null;
    if (candidates.length === 0) return; // extras-only directory: nothing to index
    // Main file: largest non-extra (size unknown counts as 0).
    const main = candidates.reduce((a, b) => ((b.entry.size ?? 0) > (a.entry.size ?? 0) ? b : a));
    // Grouping (main-file selection + extras attach) only applies when the
    // main candidate is a high-confidence movie. Unrelated low-confidence
    // videos must stay separate items (QYP2-011: five root files are five
    // videos, not one), per-file identity by path (plan §6.2 低置信).
    const isMovieGroup = main.parsed.confidence === 'high' && main.parsed.movie;
    const title = main.parsed.movie?.title ?? main.parsed.videoTitle ?? '';
    const year = main.parsed.movie?.year;

    const attach = (c: BufferedCandidate, targetItem: number): void => {
      const fp = fingerprintFor(c.entry);
      repo.upsertFile({
        sourceId,
        itemId: targetItem,
        relativePath: c.entry.relativePath,
        size: c.entry.size,
        mtime: c.entry.mtime,
        fingerprint: fp,
      });
      // Every attached file's stem can own a matching NFO (dir-qualified).
      const key = `${dirOf(c.entry.relativePath)}:${stemOf(c.entry.relativePath)}`;
      stemItem.set(key, targetItem);
      const pending = pendingStemNfo.get(key);
      if (pending) {
        pendingStemNfo.delete(key);
        applyNfoForTarget(targetItem, pending.dir, pending.meta);
      }
    };

    let primaryItem: number;
    if (isMovieGroup) {
      primaryItem = repo.upsertItem({
        sourceId,
        sourceKey: `movie:${normalizeNameKey(title)}${year ? `:${year}` : ''}`,
        kind: 'movie',
        title,
        year,
      });
      for (const c of [...candidates, ...extras]) attach(c, primaryItem);
      for (const c of candidates) {
        registerPosterTarget(primaryItem, 'movie', groupDir ?? '', stemOf(c.entry.relativePath));
      }
    } else {
      // Low-confidence content keeps per-file path-based identity; it can
      // be reclassified manually later (plan §6.2). Extras are dropped.
      primaryItem = repo.upsertItem({
        sourceId,
        sourceKey: `video:${main.entry.relativePath}`,
        kind: 'video',
        title,
      });
      for (const c of candidates) {
        if (c === main) {
          attach(c, primaryItem);
          registerPosterTarget(primaryItem, 'video', dirOf(c.entry.relativePath), stemOf(c.entry.relativePath));
          continue;
        }
        const own = repo.upsertItem({
          sourceId,
          sourceKey: `video:${c.entry.relativePath}`,
          kind: 'video',
          title: c.parsed.videoTitle ?? stemOf(c.entry.relativePath),
        });
        attach(c, own);
        registerPosterTarget(own, 'video', dirOf(c.entry.relativePath), stemOf(c.entry.relativePath));
      }
    }
    const movieNfo = dirMovieNfo.get(groupDir ?? '');
    if (movieNfo) {
      dirMovieNfo.delete(groupDir ?? '');
      applyNfoForTarget(primaryItem, movieNfo.dir, movieNfo.meta);
    }
  }

  return driver;
}

/**
 * Availability finalization (plan §6.1): only after a *successful full*
 * scan may items be downgraded to 'missing'. Guards:
 * - `fullScan === false` (resumed/partial run): never mark.
 * - `seen.size === 0`: conservative no-op (protects against the
 *   deleted-cursor resume edge producing an empty walk).
 * Missing items are retained (history + manual metadata stay queryable);
 * the 30-day retention sweep is a later task.
 */
export function markAvailabilityAfterScan(
  repo: CatalogRepository,
  sourceId: number,
  seen: ReadonlySet<string>,
  options: { fullScan: boolean }
): void {
  if (!options.fullScan || seen.size === 0) return;
  const items = repo.listItemsBySource(sourceId);
  if (items.length === 0) return;
  const files = repo.listFilesBySource(sourceId);
  const onlineByItem = new Map<number, boolean>();
  for (const file of files) {
    if (seen.has(file.relative_path)) onlineByItem.set(file.item_id, true);
    else if (!onlineByItem.has(file.item_id)) onlineByItem.set(file.item_id, false);
  }
  const itemById = new Map(items.map((item) => [item.id, item]));
  const online = new Set<number>();
  for (const [itemId, isOnline] of onlineByItem) {
    if (!isOnline) continue;
    online.add(itemId);
    let parent: number | null = itemById.get(itemId)?.parent_id ?? null;
    while (parent !== null) {
      online.add(parent);
      parent = itemById.get(parent)?.parent_id ?? null;
    }
  }
  // One transaction: a crash mid-pass must not leave a mixed online/missing
  // catalog (plan §6.1 — missing marking is only ever all-or-nothing).
  // Only update rows whose availability actually changed to avoid rewriting
  // the entire catalog_items table on every incremental scan.
  const patches: Array<{ id: number; availability: 'online' | 'missing' }> = [];
  for (const item of items) {
    const next = online.has(item.id) ? 'online' : 'missing';
    if (item.availability !== next) {
      patches.push({ id: item.id, availability: next });
    }
  }
  if (patches.length > 0) {
    repo.setAvailabilityBulk(patches);
  }
}
