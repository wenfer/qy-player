import { app, ipcMain } from 'electron';
import { open as openFile, readFile } from 'node:fs/promises';
import { join } from 'path';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import {
  err,
  isCatalogBrowseQuery,
  isCatalogSearchQuery,
  isCreateLocalSourceInput,
  isCreateWebDavSourceInput,
  isSourcePurpose,
  ok,
  type ActionResult,
  type CatalogBrowseQuery,
  type CatalogSearchQuery,
  type FavoriteInput,
  type FavoriteItem,
  type ScanProgressEvent,
  type SourceCapabilities,
  type SourceListEntry,
} from '../../shared/types';
import type { ResumeEpisodeInput } from '../../shared/types/playback';
import type { LicenseService } from '../modules/license';
import { createStorage } from '../modules/storage/db';
import { decodeConfigValue } from '../modules/storage/config-value';
import type { SecretStore } from '../modules/security/secret-store';
import type { CatalogRepository } from '../modules/catalog/repository';
import { createCatalogQueryService } from '../modules/catalog/query-service';
import { migrateLegacyProgressForSource } from '../modules/catalog/legacy-progress';
import {
  createLocalSourceFromSelection,
  createWebDavSource,
  getAdapterForSource,
  removeSource,
  testWebDavConnection,
} from '../modules/catalog/source-service';
import { LocalSourceAdapter } from '../modules/library-sources/local-source';
import { WebDavSourceAdapter } from '../modules/library-sources/webdav-source';
import type { SourceAdapter } from '../modules/library-sources/types';
import { ScanJobController } from '../modules/library-scanner/job-controller';
import {
  createLocalScanDriver,
  markAvailabilityAfterScan,
  walkSourceTree,
} from '../modules/library-scanner/local-scanner';
import {
  createWebDavScanDriver,
  persistSourceHealth,
  readPersistedHealth,
  type SourceHealthState,
} from '../modules/library-scanner/webdav-scanner';
import {
  SubtitleService,
  cleanupTempFiles,
  type ImportSubtitleInput,
} from '../modules/media-operations/subtitle-service';
import {
  mapDeleteExecuteResult,
  mapDeletePreviewResult,
  SafeDeleteService,
} from '../modules/media-operations/delete-service';
import {
  describeItemFields,
  importItemImages,
  restoreManualFields,
  toEditorActionResult,
  type ManualPatch,
} from '../modules/metadata/editor-service';
import { resolveSeriesResume } from '../modules/playback-state/resume-resolver';
import {
  pickNextEpisode,
  pickPreviousEpisode,
  type AutoNextEpisodeLike,
} from '../modules/playback-state/auto-next';

const LOCAL_SOURCE_CAPABILITIES: SourceCapabilities = {
  canSeek: true,
  canDelete: false,
  supportsEtag: false,
  supportsRange: true,
};

const activeScanJobs = new Map<number, ScanJobController>();
/** 退出前优雅中断所有进行中的扫描任务，持久化 interrupted 状态。 */
export function interruptActiveScanJobs(): void {
  for (const job of activeScanJobs.values()) {
    try {
      job.markInterrupted();
    } catch {
      // ignore
    }
  }
  activeScanJobs.clear();
}
/** One push callback per registered sender; keyed by webContents id. */
const scanEventSenders = new Map<number, (event: ScanProgressEvent) => void>();

function broadcastScanEvent(event: ScanProgressEvent): void {
  for (const push of scanEventSenders.values()) {
    try {
      push(event);
    } catch (e) {
      console.error('[SCAN-EVENTS] 监听器异常:', e instanceof Error ? e.message : e);
    }
  }
}

/** 注册本地/WebDAV 媒体库来源、扫描、目录浏览、本地字幕/元数据/安全删除、续播选集与收藏 IPC。 */
export function registerCatalogHandlers(
  db: Database.Database,
  secretStore: SecretStore,
  catalogRepo: CatalogRepository,
  licenseService: LicenseService
): void {
  const storage = createStorage(db);
  const subtitleManagedRoot = join(app.getPath('userData'), 'subtitles');
  const subtitleService = new SubtitleService({
    repo: catalogRepo,
    managedRoot: subtitleManagedRoot,
  });
  const metadataImagesDir = join(app.getPath('userData'), 'images');
  const lyricsDir = join(app.getPath('userData'), 'lyrics');

  const safeDelete = new SafeDeleteService({
    repo: catalogRepo,
    resolveInside: (id, relativePath) => {
      const { adapter } = getAdapterForSource(db, id, secretStore);
      if (!(adapter instanceof LocalSourceAdapter)) {
        throw new Error('非本地来源不支持本地路径解析');
      }
      return adapter.resolveInside(relativePath);
    },
    trashFn: async (absolutePath) => {
      const { shell } = await import('electron');
      await shell.trashItem(absolutePath);
    },
    webdavDelete: async ({ sourceId, relativePath, ifMatch }) => {
      const { adapter } = getAdapterForSource(db, sourceId, secretStore);
      if (!(adapter instanceof WebDavSourceAdapter)) {
        throw new Error('非 WebDAV 来源不支持远程删除');
      }
      return adapter.deleteTree(relativePath, new AbortController().signal, ifMatch);
    },
    managedCacheRoots: [subtitleManagedRoot, metadataImagesDir],
    removeManagedCache: (deletedItemId) => {
      for (const row of catalogRepo.listSubtitlesByItem(deletedItemId)) {
        catalogRepo.deleteSubtitle(deletedItemId, row.id);
      }
      for (const field of ['poster', 'fanart']) {
        catalogRepo.deleteMetadataSource(deletedItemId, field, 'manual');
      }
    },
  });
  try {
    catalogRepo.recoverInterruptedScanRuns();
  } catch {
    // best effort on startup
  }
  try {
    cleanupTempFiles(subtitleManagedRoot, new Set(catalogRepo.listAllSubtitlePaths()));
  } catch {
    // best effort; the next startup retries
  }
  const repo = catalogRepo;

  ipcMain.handle(IPC_CHANNELS.CATALOG.PICK_DIR, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择媒体库目录',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_LIST, () => {
    const entries: SourceListEntry[] = repo.listSources().map((source) => {
      const lastRun = repo.getLatestScanRun(source.id);
      const health = readPersistedHealth(source);
      return {
        id: source.id,
        kind: source.kind,
        name: source.name,
        root: source.root,
        readOnly: source.read_only === 1,
        capabilities:
          source.kind === 'webdav'
            ? { canSeek: true, canDelete: false, supportsEtag: true, supportsRange: true }
            : { ...LOCAL_SOURCE_CAPABILITIES },
        hasCredential: source.secret_ref ? secretStore.hasSecretByRef(source.secret_ref) : false,
        purpose: source.purpose,
        enabled: source.enabled !== 0,
        ...(health
          ? {
              health: health.health,
              ...(health.checkedAt !== undefined ? { healthCheckedAt: health.checkedAt * 1000 } : {}),
            }
          : {}),
        ...(lastRun
          ? {
              lastRun: {
                status: lastRun.status,
                ...(lastRun.processed_count !== null ? { processed: lastRun.processed_count } : {}),
                ...(lastRun.total_count !== null ? { total: lastRun.total_count } : {}),
                ...(lastRun.error ? { message: lastRun.error } : {}),
                at: (lastRun.finished_at ?? lastRun.started_at ?? 0) * 1000,
              },
            }
          : {}),
      };
    });
    return entries;
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_TEST, async (_event, input: unknown): Promise<ActionResult<SourceCapabilities>> => {
    try {
      if (isCreateWebDavSourceInput(input)) {
        return ok(await testWebDavConnection(input));
      }
      if (isCreateLocalSourceInput(input)) {
        const root = LocalSourceAdapter.canonicalizeRoot(input.root);
        const adapter = LocalSourceAdapter.fromSource(0, root);
        return ok(await adapter.testConnection(new AbortController().signal));
      }
      return err('VALIDATION_FAILED', '来源输入不合法');
    } catch (e) {
      return err('UNAVAILABLE', e instanceof Error ? e.message : '连接不可用', { retryable: true });
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_SAVE, (_event, input: unknown): ActionResult<{ sourceId: number; root: string; name: string }> => {
    try {
      if (isCreateWebDavSourceInput(input)) {
        const gate = licenseService.requireFeature('remote-mounts');
        if (!gate.ok) return gate;
        return ok(createWebDavSource(db, secretStore, input));
      }
      if (isCreateLocalSourceInput(input)) {
        return ok(createLocalSourceFromSelection(db, input.root, { name: input.name, purpose: input.purpose }));
      }
      return err('VALIDATION_FAILED', '来源输入不合法');
    } catch (e) {
      return err('VALIDATION_FAILED', e instanceof Error ? e.message : '来源创建失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_REMOVE, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    activeScanJobs.get(sourceId)?.cancel();
    activeScanJobs.delete(sourceId);
    try {
      removeSource(db, sourceId, secretStore);
      return ok(true);
    } catch (e) {
      return err('NOT_FOUND', e instanceof Error ? e.message : '来源不存在');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.CATALOG.SOURCE_SET_PURPOSE,
    (_event, args: { sourceId: number; purpose: unknown }): ActionResult<{ purpose: string }> => {
      const sourceId = Number(args?.sourceId);
      if (!Number.isInteger(sourceId) || sourceId <= 0) {
        return err('VALIDATION_FAILED', '来源 ID 不合法');
      }
      if (!isSourcePurpose(args?.purpose)) {
        return err('VALIDATION_FAILED', '来源用途不合法');
      }
      const purpose = args.purpose;
      if (activeScanJobs.has(sourceId)) {
        return err('UNAVAILABLE', '正在扫描中，请等扫描结束再改');
      }
      const source = repo.getSource(sourceId);
      if (!source) return err('NOT_FOUND', '来源不存在');
      if (source.purpose === purpose) return ok({ purpose });
      repo.setSourcePurpose(sourceId, purpose);
      return ok({ purpose });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.CATALOG.SOURCE_SET_ENABLED,
    (_event, args: { sourceId: number; enabled: unknown }): ActionResult<{ enabled: boolean }> => {
      const sourceId = Number(args?.sourceId);
      if (!Number.isInteger(sourceId) || sourceId <= 0) {
        return err('VALIDATION_FAILED', '来源 ID 不合法');
      }
      if (typeof args?.enabled !== 'boolean') {
        return err('VALIDATION_FAILED', '启用状态不合法');
      }
      const source = repo.getSource(sourceId);
      if (!source) return err('NOT_FOUND', '来源不存在');
      const enabled = args.enabled;
      if (!enabled && activeScanJobs.has(sourceId)) {
        activeScanJobs.get(sourceId)?.cancel();
        activeScanJobs.delete(sourceId);
      }
      repo.setSourceEnabled(sourceId, enabled);
      return ok({ enabled });
    }
  );

  ipcMain.handle(IPC_CHANNELS.CATALOG.SOURCE_HEALTH, async (_event, sourceId: number): Promise<ActionResult<string>> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    try {
      const { adapter } = getAdapterForSource(db, sourceId, secretStore);
      const capabilities = await adapter.testConnection(new AbortController().signal);
      const state: SourceHealthState = capabilities.canSeek ? 'ok' : 'degraded';
      persistSourceHealth(repo, sourceId, state);
      return ok(state);
    } catch (e) {
      const status = (e as { status?: number }).status;
      const state: SourceHealthState = status === 401 || status === 403 ? 'auth-required' : 'offline';
      persistSourceHealth(repo, sourceId, state);
      if (status === 401 || status === 403) {
        return err('AUTH_REQUIRED', '认证失败：请检查用户名与密码');
      }
      return err('UNAVAILABLE', e instanceof Error ? e.message : '来源不可达', { retryable: true });
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SCAN_START, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    if (activeScanJobs.has(sourceId)) {
      return err('CONFLICT', '该来源已有扫描任务在运行');
    }
    const source = repo.getSource(sourceId);
    if (!source) return err('NOT_FOUND', '来源不存在');
    if (source.enabled === 0) {
      return err('UNAVAILABLE', '来源已禁用，无法扫描');
    }
    let adapter;
    try {
      ({ adapter } = getAdapterForSource(db, sourceId, secretStore));
    } catch (e) {
      return err('NOT_FOUND', e instanceof Error ? e.message : '来源不存在');
    }
    const scanningAdapter: SourceAdapter = {
      ...adapter,
      list: (path: string, signal: AbortSignal) => walkSourceTree(adapter, path, signal),
    };
    const purpose = repo.getSource(sourceId)?.purpose ?? 'video';
    const enableNfo = decodeConfigValue(storage.getConfig('scraper.enableNfo')) !== false;
    const preferNfoPoster = decodeConfigValue(storage.getConfig('scraper.preferNfoPoster')) !== false;
    const driver =
      adapter.kind === 'webdav'
        ? createWebDavScanDriver({
            repo,
            sourceId,
            adapter,
            purpose,
            enableNfo,
            preferNfoPoster,
            coversDir: join(app.getPath('userData'), 'covers'),
            lyricsDir,
            durationScanVersion: Number(storage.getConfig('music.durationScanVersion')) || 0,
            onDurationScanVersion: (version) => {
              try {
                storage.setConfig('music.durationScanVersion', String(version));
              } catch {
                // ignore config persistence error
              }
            },
          })
        : createLocalScanDriver({
            repo,
            sourceId,
            purpose,
            enableNfo,
            preferNfoPoster,
            coversDir: join(app.getPath('userData'), 'covers'),
            lyricsDir,
            readNfo: async (relativePath) =>
              readFile((adapter as LocalSourceAdapter).resolveInside(relativePath)),
            readImage: async (relativePath) => {
              const targetPath = (adapter as LocalSourceAdapter).resolveInside(relativePath);
              const fh = (await openFile(targetPath, 'r')) as import('node:fs/promises').FileHandle;
              try {
                const st = await fh.stat();
                if (st.size <= 0 || st.size > 8 * 1024 * 1024) return null;
                const buf = Buffer.alloc(st.size);
                await fh.read(buf, 0, st.size, 0);
                return buf;
              } finally {
                await fh.close();
              }
            },
            readAudio: async (entry) => {
              const fh = (await openFile(
                (adapter as LocalSourceAdapter).resolveInside(entry.relativePath),
                'r'
              )) as import('node:fs/promises').FileHandle;
              try {
                const len = Math.min(512 * 1024, (await fh.stat()).size);
                const buf = Buffer.alloc(len);
                await fh.read(buf, 0, len, 0);
                return buf;
              } finally {
                await fh.close();
              }
            },
            readText: async (entry) =>
              (await readFile((adapter as LocalSourceAdapter).resolveInside(entry.relativePath))) as Buffer,
            durationScanVersion: Number(storage.getConfig('music.durationScanVersion')) || 0,
            onDurationScanVersion: (version) => {
              try {
                storage.setConfig('music.durationScanVersion', String(version));
              } catch {
                // ignore config persistence error
              }
            },
          });
    const controller = new ScanJobController({
      repo,
      adapter: scanningAdapter,
      driver,
      sourceId,
      root: repo.getSource(sourceId)?.root ?? '',
      onEvent: broadcastScanEvent,
    });
    activeScanJobs.set(sourceId, controller);
    void controller
      .start()
      .then((runId) => {
        const run = repo.getScanRun(runId);
        if (run?.status === 'completed') {
          if (purpose !== 'music') {
            markAvailabilityAfterScan(repo, sourceId, driver.seen, { fullScan: true });
          }
          try {
            const legacy = migrateLegacyProgressForSource(db, sourceId);
            if (legacy.migrated > 0) {
              console.log(`[SCAN] 来源 ${sourceId} 旧进度迁移完成: ${legacy.migrated} 条`);
            }
          } catch (e) {
            console.error('[SCAN] 旧进度迁移失败（不影响扫描结果）:', e instanceof Error ? e.message : e);
          }
        }
      })
      .catch((e) => {
        console.error(`[SCAN] 来源 ${sourceId} 扫描异常:`, e instanceof Error ? e.message : e);
      })
      .finally(() => {
        activeScanJobs.delete(sourceId);
      });
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SCAN_CANCEL, (_event, sourceId: number): ActionResult<true> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0) {
      return err('VALIDATION_FAILED', '来源 ID 不合法');
    }
    const job = activeScanJobs.get(sourceId);
    if (!job) {
      return err('NOT_FOUND', '该来源没有正在运行的扫描');
    }
    job.cancel();
    return ok(true);
  });

  const queryService = createCatalogQueryService(db);

  ipcMain.handle(IPC_CHANNELS.CATALOG.LIST, (_event, input: CatalogBrowseQuery): ActionResult<unknown> => {
    if (!isCatalogBrowseQuery(input)) {
      return err('VALIDATION_FAILED', '浏览查询不合法');
    }
    const source = repo.getSource(input.sourceId);
    if (source && source.enabled === 0) {
      return err('UNAVAILABLE', '媒体来源已禁用');
    }
    try {
      return ok(queryService.listPage(input));
    } catch (e) {
      console.error('[CATALOG] 浏览失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '浏览目录失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.SEARCH, (_event, input: CatalogSearchQuery): ActionResult<unknown> => {
    if (!isCatalogSearchQuery(input)) {
      return err('VALIDATION_FAILED', '搜索查询不合法');
    }
    try {
      return ok(queryService.search(input));
    } catch (e) {
      console.error('[CATALOG] 搜索失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '搜索失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.CATALOG.GET, (_event, sourceId: number, itemId: number): ActionResult<unknown> => {
    if (!Number.isInteger(sourceId) || sourceId <= 0 || !Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '来源或条目 ID 不合法');
    }
    try {
      const detail = queryService.getDetail(sourceId, itemId);
      return detail ? ok(detail) : err('NOT_FOUND', '条目不存在');
    } catch (e) {
      console.error('[CATALOG] 详情失败:', e instanceof Error ? e.message : e);
      return err('INTERNAL', '加载详情失败');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.PICK_FILE, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      title: '选择字幕文件',
      properties: ['openFile'],
      filters: [{ name: '字幕', extensions: ['srt', 'ass', 'ssa', 'sub', 'vtt'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.IMPORT, (_event, input: ImportSubtitleInput) => {
    return subtitleService.import({
      itemId: input?.itemId,
      sourcePath: input?.sourcePath,
      language: input?.language,
      title: input?.title,
      isDefault: input?.isDefault,
    });
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.LIST, (_event, itemId: number) => {
    return subtitleService.list(itemId);
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.REMOVE, (_event, itemId: number, rowId: number) => {
    return subtitleService.remove(itemId, rowId);
  });

  ipcMain.handle(IPC_CHANNELS.SUBTITLES.SET_DEFAULT, (_event, itemId: number, rowId: number) => {
    return subtitleService.setDefault(itemId, rowId);
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.GET, (_event, itemId: number) => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '条目 ID 无效');
    }
    if (!catalogRepo.getItem(itemId)) return err('NOT_FOUND', '条目不存在');
    return ok({ itemId, fields: describeItemFields(catalogRepo, itemId) });
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.SAVE, (_event, itemId: number, patches: ManualPatch[]) => {
    const gate = licenseService.requireFeature('metadata-editor');
    if (!gate.ok) return gate;
    return toEditorActionResult(itemId, patches, catalogRepo);
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.RESTORE, (_event, itemId: number, fields?: string[]) => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return err('VALIDATION_FAILED', '条目 ID 无效');
    }
    const result = restoreManualFields(catalogRepo, itemId, fields);
    return ok({ cleared: result.cleared });
  });

  ipcMain.handle(IPC_CHANNELS.METADATA.PICK_IMAGE, async () => {
    const { dialog } = await import('electron');
    const result = await dialog.showOpenDialog({
      title: '选择图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(
    IPC_CHANNELS.METADATA.IMPORT_IMAGES,
    (_event, itemId: number, inputs: Array<{ kind: 'poster' | 'fanart'; sourcePath: string }>) => {
      const result = importItemImages(catalogRepo, itemId, metadataImagesDir, inputs);
      if (!result.ok) {
        return err(
          result.code === 'ITEM_NOT_FOUND' ? 'NOT_FOUND' : result.code === 'IO_ERROR' ? 'INTERNAL' : 'VALIDATION_FAILED',
          result.message
        );
      }
      return ok({ imported: result.imported });
    }
  );

  ipcMain.handle(IPC_CHANNELS.RESUME.SERIES, (_event, episodes: unknown, mediaType?: unknown) => {
    if (!Array.isArray(episodes)) return err('VALIDATION_FAILED', '单集列表不合法');
    const inputs = [];
    for (const entry of episodes) {
      if (typeof entry !== 'object' || entry === null) return err('VALIDATION_FAILED', '单集条目不合法');
      const item = entry as Record<string, unknown>;
      if (typeof item.itemId !== 'string' && typeof item.itemId !== 'number') {
        return err('VALIDATION_FAILED', '单集 id 不合法');
      }
      inputs.push(item as unknown as ResumeEpisodeInput);
    }
    if (typeof mediaType === 'string' && (mediaType === 'jellyfin' || mediaType === 'emby')) {
      const ids = inputs.map((e) => String((e as { itemId: unknown }).itemId));
      const locals = storage.getWatchHistoryByMediaIds(mediaType, ids);
      for (const input of inputs) {
        const local = locals.get(String((input as { itemId: unknown }).itemId));
        if (!local) continue;
        const localMs = local.watched_at * 1000;
        const serverMs = (input as { progress?: { updatedAt?: number } }).progress?.updatedAt ?? -1;
        if (localMs > serverMs) {
          (input as { progress: unknown }).progress = {
            position: local.position,
            duration: local.duration ?? 0,
            isFinished: false,
            updatedAt: localMs,
          };
        }
      }
    }
    return ok(resolveSeriesResume(inputs));
  });

  ipcMain.handle(IPC_CHANNELS.RESUME.NEXT, (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) return err('VALIDATION_FAILED', '参数不合法');
    const { episodes, seasonNumber, episodeNumber, direction } = input as {
      episodes?: unknown;
      seasonNumber?: unknown;
      episodeNumber?: unknown;
      direction?: unknown;
    };
    if (!Array.isArray(episodes)) return err('VALIDATION_FAILED', '单集列表不合法');
    const clean: AutoNextEpisodeLike[] = [];
    for (const entry of episodes) {
      if (typeof entry !== 'object' || entry === null) continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.itemId !== 'string' && typeof item.itemId !== 'number') continue;
      const seasonOk = [null, undefined].includes(item.seasonNumber as never) || typeof item.seasonNumber === 'number';
      const episodeOk = [null, undefined].includes(item.episodeNumber as never) || typeof item.episodeNumber === 'number';
      if (seasonOk && episodeOk) {
        clean.push(item as unknown as AutoNextEpisodeLike);
      }
    }
    const season = typeof seasonNumber === 'number' ? seasonNumber : null;
    const episode = typeof episodeNumber === 'number' ? episodeNumber : null;
    const picked =
      direction === 'prev'
        ? pickPreviousEpisode(clean, season, episode)
        : pickNextEpisode(clean, season, episode);
    return ok(picked);
  });

  ipcMain.handle(IPC_CHANNELS.MEDIA.DELETE_PREVIEW, (_event, ref: { sourceId?: unknown; itemId?: unknown }) => {
    const sourceId = Number(ref?.sourceId);
    const itemId = Number(ref?.itemId);
    return mapDeletePreviewResult(safeDelete.preview(sourceId, itemId));
  });

  ipcMain.handle(
    IPC_CHANNELS.MEDIA.DELETE_EXECUTE,
    async (_event, args: { token?: unknown; confirmTitle?: unknown }) => {
      const gate = licenseService.requireFeature('safe-delete');
      if (!gate.ok) return gate;
      if (typeof args?.token !== 'string') {
        return err('VALIDATION_FAILED', '缺少确认令牌');
      }
      const result = await safeDelete.execute(args.token, {
        ...(typeof args.confirmTitle === 'string' ? { confirmTitle: args.confirmTitle } : {}),
      });
      return mapDeleteExecuteResult(result);
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.LIST,
    (): ActionResult<FavoriteItem[]> => {
      try {
        const list = storage.listMediaFavorites();
        return ok(list);
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.TOGGLE,
    (_event, item: FavoriteInput): ActionResult<{ isFavorite: boolean }> => {
      if (!item || !item.targetId || !item.title) {
        return err('VALIDATION_FAILED', '缺少收藏必要信息');
      }
      try {
        const result = storage.toggleMediaFavorite(item);
        return ok(result);
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.FAVORITES.CHECK,
    (_event, targetId: string): ActionResult<{ isFavorite: boolean }> => {
      if (!targetId) {
        return ok({ isFavorite: false });
      }
      try {
        const isFav = storage.isMediaFavorite(targetId);
        return ok({ isFavorite: isFav });
      } catch (e) {
        return err('INTERNAL', (e as Error).message);
      }
    }
  );

  ipcMain.on(IPC_CHANNELS.CATALOG.SCAN_EVENTS, (event) => {
    if (scanEventSenders.has(event.sender.id)) return;
    const push = (e: ScanProgressEvent): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.CATALOG.SCAN_EVENTS, e);
      }
    };
    scanEventSenders.set(event.sender.id, push);
    event.sender.once('destroyed', () => {
      scanEventSenders.delete(event.sender.id);
    });
  });
}
