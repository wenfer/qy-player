import { app, ipcMain, nativeTheme, type BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { formatAppDisplayVersion } from '../../shared/app-version';
import { err, ok } from '../../shared/types';
import type { Storage } from '../modules/storage/db';
import type { LicenseService } from '../modules/license';
import type { PlayerCore } from '../modules/player-core';
import type { CacheManager } from '../modules/cache/cache-manager';
import type { QosMetricsCollector } from '../modules/diagnostics/qos-metrics';
import { buildDiagnosticsSummary } from '../modules/diagnostics';
import type { AutoNextController } from '../modules/playback-state/auto-next';
import { getResourcePressure } from '../modules/ui-shell/resource-guard';
import { getWindowProfile, setCompactMode, setMusicMode } from '../modules/ui-shell/compact-window';

const RESIZE_EDGES = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

function isSkipOverrideRef(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const ref = input as { serverType?: unknown; serverId?: unknown; itemId?: unknown; seriesName?: unknown };
  return (
    (ref.serverType === 'jellyfin' || ref.serverType === 'emby') &&
    typeof ref.serverId === 'number' && Number.isInteger(ref.serverId) &&
    typeof ref.itemId === 'string' && ref.itemId.length > 0 && ref.itemId.length <= 128 &&
    typeof ref.seriesName === 'string' && ref.seriesName.length > 0 && ref.seriesName.length <= 256
  );
}

export interface RegisterSystemDeps {
  db: Database.Database;
  storage: Storage;
  player: PlayerCore;
  licenseService: LicenseService;
  cacheManager: CacheManager;
  qosMetrics: QosMetricsCollector;
  autoNext: AutoNextController;
  closeDatabase: () => void;
  getMainWindow?: () => BrowserWindow | null;
}

/** 注册授权、窗口几何与控制、系统资源、诊断缓存、跳过片头片尾及自动连播 IPC 处理器。 */
export function registerSystemHandlers(deps: RegisterSystemDeps): void {
  const {
    db,
    storage,
    player,
    licenseService,
    cacheManager,
    qosMetrics,
    autoNext,
    closeDatabase,
    getMainWindow,
  } = deps;

  ipcMain.handle(IPC_CHANNELS.LICENSE.GET_STATUS, () => ok(licenseService.getStatus()));
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.ACTIVATE_ONLINE,
    async (_event, input: { licenseKey?: string; serverUrl?: string }) =>
      licenseService.activateOnline(input?.licenseKey ?? '', input?.serverUrl)
  );
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.ACTIVATE_OFFLINE,
    (_event, input: { token?: string }) => licenseService.activateOffline(input?.token ?? '')
  );
  ipcMain.handle(IPC_CHANNELS.LICENSE.IMPORT_FILE, async () => {
    const { dialog } = await import('electron');
    const picked = await dialog.showOpenDialog({
      title: '选择离线授权文件',
      properties: ['openFile'],
      filters: [{ name: '授权文件 (*.lic, *.txt)', extensions: ['lic', 'txt'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return err('CANCELLED', '已取消选择授权文件');
    }
    try {
      const content = await readFile(picked.filePaths[0], 'utf8');
      if (Buffer.byteLength(content, 'utf8') > 64 * 1024) {
        return err('VALIDATION_FAILED', '授权文件体积异常，请检查是否选错文件');
      }
      return licenseService.activateOffline(content);
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '读取授权文件失败');
    }
  });
  ipcMain.handle(
    IPC_CHANNELS.LICENSE.DEACTIVATE,
    async (_event, opts?: { forceLocal?: boolean }) =>
      licenseService.deactivate({ forceLocal: opts?.forceLocal === true })
  );
  ipcMain.handle(IPC_CHANNELS.LICENSE.CHECK_STATUS, async () =>
    licenseService.checkOnlineStatus({ force: true })
  );

  const softCheckTimer = setTimeout(() => {
    void licenseService.checkOnlineStatus({ force: false });
  }, 15_000);
  softCheckTimer.unref?.();

  ipcMain.handle(IPC_CHANNELS.APP.GET_VERSION, () =>
    ok({ version: formatAppDisplayVersion(app.getVersion()) })
  );
  ipcMain.handle(IPC_CHANNELS.APP.GET_MEMORY, () => ok(totalmem()));

  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.CANCEL, (_event, reason: unknown) => {
    autoNext.cancel(reason === 'no-next-episode' ? 'no-next-episode' : 'user');
    return ok({ cancelled: true });
  });
  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.GET_ENABLED, () => {
    return ok({ enabled: storage.getConfig('playback.autoNext') !== 'false' });
  });
  ipcMain.handle(IPC_CHANNELS.AUTO_NEXT.SET_ENABLED, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return err('VALIDATION_FAILED', '开关值不合法');
    storage.setConfig('playback.autoNext', enabled ? 'true' : 'false');
    return ok({ enabled });
  });

  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.GET_SETTINGS, () => {
    return ok({
      skipIntro: storage.getConfig('playback.skipIntro') !== 'false',
      skipOutro: storage.getConfig('playback.skipOutro') === 'true',
    });
  });
  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.SET_SETTING, (_event, input: unknown) => {
    if (typeof input !== 'object' || input === null) return err('VALIDATION_FAILED', '参数不合法');
    const { key, enabled } = input as { key?: unknown; enabled?: unknown };
    if (key !== 'skipIntro' && key !== 'skipOutro') return err('VALIDATION_FAILED', '不支持的设置项');
    if (typeof enabled !== 'boolean') return err('VALIDATION_FAILED', '开关值不合法');
    storage.setConfig(`playback.${key}`, enabled ? 'true' : 'false');
    return ok({ key, enabled });
  });

  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.GET_OVERRIDE, (_event, input: unknown) => {
    if (!isSkipOverrideRef(input)) return err('VALIDATION_FAILED', '引用不合法');
    const ref = input as { serverType: 'jellyfin' | 'emby'; serverId: number; itemId: string; seriesName: string };
    return ok({ override: storage.getSkipOverride(ref.serverType, ref.serverId, ref.itemId, ref.seriesName) });
  });
  ipcMain.handle(IPC_CHANNELS.SKIP_SEGMENTS.SET_OVERRIDE, (_event, input: unknown) => {
    if (!isSkipOverrideRef(input)) return err('VALIDATION_FAILED', '引用不合法');
    const ref = input as {
      serverType: 'jellyfin' | 'emby';
      serverId: number;
      itemId: string;
      seriesName: string;
      intro?: { start?: unknown; end?: unknown } | null;
      outro?: { start?: unknown; end?: unknown } | null;
    };
    const parseRange = (r: { start?: unknown; end?: unknown } | null | undefined) => {
      if (typeof r !== 'object' || r === null) return null;
      const start = Number(r.start);
      const end = Number(r.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0 || start >= end) return null;
      return { start, end };
    };
    storage.setSkipOverride(ref.serverType, ref.serverId, 'series', ref.seriesName, {
      intro: parseRange(ref.intro),
      outro: parseRange(ref.outro),
    });
    return ok({ saved: true });
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.SET_COMPACT_MODE, (_event, enabled: boolean) => {
    if (enabled) {
      const gate = licenseService.requireFeature('compact-mode');
      if (!gate.ok) return gate;
    }
    const compact = setCompactMode(getMainWindow?.(), Boolean(enabled));
    return ok({ compact });
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.SET_MUSIC_MODE, (_event, enabled: boolean) => {
    const music = setMusicMode(getMainWindow?.(), Boolean(enabled));
    return ok({ music });
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.GET_PROFILE, () => ok(getWindowProfile()));
  ipcMain.handle(IPC_CHANNELS.RESOURCE.GET_PRESSURE, () => ok(getResourcePressure()));

  ipcMain.handle(IPC_CHANNELS.WINDOW.MINIMIZE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) win.minimize();
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.CLOSE, () => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) win.close();
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW.IS_MAXIMIZED, () => {
    const win = getMainWindow?.();
    return ok(Boolean(win && !win.isDestroyed() && win.isMaximized()));
  });

  ipcMain.handle(
    IPC_CHANNELS.WINDOW.RESIZE_DELTA,
    (_event, args: { edge?: string; dx?: number; dy?: number }) => {
      const edge = String(args?.edge ?? '');
      if (!RESIZE_EDGES.has(edge)) return err('VALIDATION_FAILED', '缩放方向不合法');
      const dx = Number(args?.dx) || 0;
      const dy = Number(args?.dy) || 0;
      const win = getMainWindow?.();
      if (!win || win.isDestroyed() || win.isMaximized()) return ok(false);
      const [minW, minH] = win.getMinimumSize();
      const b = win.getBounds();
      let { x, y, width, height } = b;
      if (edge.includes('e')) width = b.width + dx;
      if (edge.includes('s')) height = b.height + dy;
      if (edge.includes('w')) width = b.width - dx;
      if (edge.includes('n')) height = b.height - dy;
      width = Math.max(minW, Math.round(width));
      height = Math.max(minH, Math.round(height));
      if (edge.includes('w')) x = b.x + (b.width - width);
      if (edge.includes('n')) y = b.y + (b.height - height);
      win.setBounds({ x, y, width, height });
      return ok(true);
    }
  );

  ipcMain.handle(IPC_CHANNELS.THEME.GET_SYSTEM, () =>
    ok({ shouldUseDarkColors: nativeTheme.shouldUseDarkColors })
  );

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS.SUMMARY, () => {
    return ok(
      buildDiagnosticsSummary({
        appVersion: app.getVersion(),
        servers: storage.getServers(),
        cacheManager,
        subsystems: [
          { id: 'sqlite', ok: Boolean(db), detail: '已打开' },
          { id: 'player', ok: player.isReady(), detail: player.isReady() ? 'mpv 就绪' : '未启动' },
          { id: 'license', ok: true, detail: licenseService.isPro() ? 'Pro 已激活' : '免费基础版' },
        ],
        license: licenseService.getDiagnostics(),
      })
    );
  });

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS.QOS, () => {
    return ok(qosMetrics.getSnapshot());
  });

  ipcMain.handle(IPC_CHANNELS.CACHE.LIST, () => {
    const summary = buildDiagnosticsSummary({
      appVersion: app.getVersion(),
      servers: [],
      cacheManager,
      subsystems: [],
    });
    return ok(summary.caches);
  });

  ipcMain.handle(IPC_CHANNELS.CACHE.SWEEP, (_event, partitionId?: string) => {
    try {
      if (partitionId) {
        const part = cacheManager.list().find((p) => p.id === partitionId);
        if (!part) return err('NOT_FOUND', `未找到缓存分区: ${partitionId}`);
        if (!part.sweepable) return ok({ deletedFiles: 0, freedBytes: 0 });
        return ok(cacheManager.sweep(partitionId, Number.MAX_SAFE_INTEGER));
      }
      let deletedFiles = 0;
      let freedBytes = 0;
      for (const part of cacheManager.list()) {
        if (!part.sweepable || !part.rootDir) continue;
        const r = cacheManager.sweep(part.id, Number.MAX_SAFE_INTEGER);
        deletedFiles += r.deletedFiles;
        freedBytes += r.freedBytes;
      }
      return ok({ deletedFiles, freedBytes });
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : '缓存清理失败');
    }
  });

  ipcMain.handle('app:quit', () => {
    closeDatabase();
  });
}
