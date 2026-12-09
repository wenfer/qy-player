import { ipcMain, type BrowserWindow } from 'electron';
import { randomUUID } from 'crypto';
import { resolve, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok } from '../../shared/types';
import type { LXMusicSourceType, LXQuality, OnlineMusicItem } from '../../shared/types/lx-music';
import { LXSourceManager } from '../modules/lx-music/lx-source-manager';
import { MusicDownloader } from '../modules/lx-music/music-downloader';
import { searchOnlineMusic } from '../modules/lx-music/music-search';
import { assertSafePublicHttpUrl } from '../modules/security/net-guard';
import { registerShutdownHook } from '../modules/platform/lifecycle';
import type { StreamRouteCache } from '../modules/security/stream-route-cache';

export interface RegisterLxMusicDeps {
  db: Database.Database;
  streamRoutes: StreamRouteCache;
  getMainWindow?: () => BrowserWindow | null;
}

/** 注册洛雪音乐源与在线音乐下载 IPC 处理器，并返回退出清理回调。 */
export function registerLxMusicHandlers(deps: RegisterLxMusicDeps): () => void {
  const { db, streamRoutes, getMainWindow } = deps;

  const lxSourceManager = new LXSourceManager({ db });
  void lxSourceManager.init();

  const musicDownloader = new MusicDownloader({
    db,
    sourceManager: lxSourceManager,
    onProgress: (task) => {
      const win = getMainWindow?.();
      if (win && !win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.LX_MUSIC.ON_DOWNLOAD_PROGRESS, task);
      }
    },
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.GET_STATUS, () => {
    return ok(lxSourceManager.getStatus());
  });

  ipcMain.handle(
    IPC_CHANNELS.LX_MUSIC.LOAD_SOURCE,
    async (_event, input: { urlOrScript: string; isUrl: boolean }) => {
      try {
        if (input.urlOrScript === 'default' || input.urlOrScript === 'internal') {
          const status = await lxSourceManager.resetToDefault();
          return ok(status);
        }
        const status = await lxSourceManager.loadSource(input.urlOrScript, input.isUrl);
        return ok(status);
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : String(e));
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.SET_ENABLED, async (_event, enabled: boolean) => {
    if (!enabled) {
      musicDownloader.cancelAll();
    }
    return ok(await lxSourceManager.setEnabled(Boolean(enabled)));
  });

  ipcMain.handle(
    IPC_CHANNELS.LX_MUSIC.SEARCH,
    async (
      _event,
      query: { keyword: string; platform?: LXMusicSourceType | 'all'; limit?: number; page?: number }
    ) => {
      if (!lxSourceManager.getStatus().enabled) {
        return err('UNAVAILABLE', '第三方在线音源未开启，请在音乐设置中启用');
      }
      try {
        const results = await searchOnlineMusic(
          query.keyword,
          query.platform || 'all',
          query.limit || 20,
          query.page || 1
        );
        return ok(results);
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : String(e));
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.LX_MUSIC.RESOLVE_URL,
    async (
      _event,
      payload: { source: string; track: OnlineMusicItem; quality?: LXQuality }
    ) => {
      if (!lxSourceManager.getStatus().enabled) {
        return err('UNAVAILABLE', '第三方在线音源未开启，请在音乐设置中启用');
      }
      try {
        const resolved = await lxSourceManager.getMusicUrl(
          payload.source,
          payload.track,
          payload.quality || '320k'
        );
        try {
          await assertSafePublicHttpUrl(resolved.url);
        } catch (ssrfErr) {
          return err(
            'VALIDATION_FAILED',
            ssrfErr instanceof Error ? ssrfErr.message : '音源返回了非法的播放地址'
          );
        }
        const opaqueId = randomUUID();
        streamRoutes.put(opaqueId, {
          url: resolved.url,
          headers: resolved.headers,
          publicOnly: true,
        });
        return ok({
          url: `qy-stream://audio/${opaqueId}`,
          rawUrl: resolved.url,
          headers: resolved.headers,
        });
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : String(e));
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.LX_MUSIC.START_DOWNLOAD,
    async (_event, payload: { track: OnlineMusicItem; quality?: LXQuality }) => {
      if (!lxSourceManager.getStatus().enabled) {
        return err('UNAVAILABLE', '第三方在线音源未开启，请在音乐设置中启用');
      }
      try {
        const task = await musicDownloader.startDownload(payload.track, payload.quality || '320k');
        return ok(task);
      } catch (e) {
        return err('INTERNAL', e instanceof Error ? e.message : String(e));
      }
    }
  );

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.CANCEL_DOWNLOAD, (_event, taskId: string) => {
    return ok({ cancelled: musicDownloader.cancelTask(taskId) });
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.REMOVE_DOWNLOAD, (_event, taskId: string) => {
    return ok({ removed: musicDownloader.removeTask(taskId) });
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.CLEAR_FINISHED_DOWNLOADS, () => {
    return ok({ removed: musicDownloader.clearFinishedTasks() });
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.SHOW_IN_FOLDER, async (_event, filePath: string) => {
    const { shell } = await import('electron');
    const { existsSync } = await import('node:fs');
    const downloadDir = resolve(musicDownloader.getDownloadDir());
    if (typeof filePath === 'string' && filePath.trim()) {
      const target = resolve(filePath);
      const inside = target.startsWith(downloadDir.endsWith(sep) ? downloadDir : `${downloadDir}${sep}`);
      if (inside && existsSync(target)) {
        shell.showItemInFolder(target);
        return ok({ shown: true });
      }
    }
    await shell.openPath(downloadDir);
    return ok({ shown: false });
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.GET_DOWNLOADS, () => {
    return ok(musicDownloader.getTasks());
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.GET_DOWNLOAD_DIR, () => {
    return ok(musicDownloader.getDownloadDir());
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.PICK_DOWNLOAD_DIR, async () => {
    const { dialog } = await import('electron');
    const win = getMainWindow?.() ?? undefined;
    const opts = {
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
      title: '选择音乐下载保存目录',
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) {
      return ok({ canceled: true });
    }
    musicDownloader.setDownloadDir(res.filePaths[0]);
    return ok({ canceled: false, dir: res.filePaths[0] });
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.OPEN_DOWNLOAD_DIR, async () => {
    const { shell } = await import('electron');
    await shell.openPath(musicDownloader.getDownloadDir());
    return ok(true);
  });

  ipcMain.handle(IPC_CHANNELS.LX_MUSIC.PICK_LOCAL_SOURCE, async () => {
    const { dialog } = await import('electron');
    const { readFile } = await import('node:fs/promises');
    const win = getMainWindow?.() ?? undefined;
    const opts = {
      properties: ['openFile'] as Array<'openFile'>,
      filters: [{ name: 'JavaScript 脚本', extensions: ['js'] }],
      title: '选择本地音源脚本',
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) {
      return ok({ canceled: true });
    }
    const content = await readFile(res.filePaths[0], 'utf8');
    try {
      const status = await lxSourceManager.loadSource(content, false);
      return ok({ canceled: false, status });
    } catch (e) {
      return err('INTERNAL', e instanceof Error ? e.message : String(e));
    }
  });

  const cleanup = (): void => {
    musicDownloader.cancelAll();
    lxSourceManager.destroy();
  };
  registerShutdownHook('lx-music', cleanup);
  return cleanup;
}
