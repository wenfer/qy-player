import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { err, ok } from '../../shared/types';
import type { LicenseService } from '../modules/license';
import type { CatalogRepository } from '../modules/catalog/repository';
import type { SecretStore } from '../modules/security/secret-store';
import { OpenListClient } from '../modules/remote-mounts/openlist-client';
import { Pan115Client } from '../modules/remote-mounts/pan115-client';
import {
  createRemoteMountStore,
  listOpenListTree,
  listPan115Tree,
  listWebDavTree,
  searchOpenListTree,
  searchPan115Tree,
} from '../modules/remote-mounts/tree-service';

export interface RegisterRemoteMountsDeps {
  db: Database.Database;
  secretStore: SecretStore;
  licenseService: LicenseService;
  catalogRepo: CatalogRepository;
}

/** 注册 OpenList / 115 远程挂载及树形目录浏览 IPC 处理器。 */
export function registerRemoteMountsHandlers(deps: RegisterRemoteMountsDeps) {
  const { db, secretStore, licenseService, catalogRepo } = deps;
  const remoteMountStore = createRemoteMountStore(db, secretStore);

  ipcMain.handle(IPC_CHANNELS.REMOTE.LIST_MOUNTS, (_event, kind?: 'openlist' | '115') => {
    return ok(remoteMountStore.list(kind));
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SAVE_OPENLIST,
    (
      _event,
      input: {
        id?: number;
        name: string;
        baseUrl: string;
        rootPath?: string;
        username?: string;
        password?: string;
        token?: string;
        purpose?: 'video' | 'music';
      }
    ) => {
      if (!input?.name?.trim() || !input?.baseUrl?.trim()) {
        return err('VALIDATION_FAILED', '名称与 OpenList 服务地址不能为空');
      }
      const gate = licenseService.requireFeature('remote-mounts');
      if (!gate.ok) return gate;
      return ok(remoteMountStore.saveOpenList(input));
    }
  );

  ipcMain.handle(IPC_CHANNELS.REMOTE.REMOVE_MOUNT, (_event, id: number) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效挂载 ID');
    return ok(remoteMountStore.remove(id));
  });

  ipcMain.handle(IPC_CHANNELS.REMOTE.SET_MOUNT_ENABLED, (_event, id: number, enabled: boolean) => {
    if (!Number.isInteger(id) || id <= 0) return err('VALIDATION_FAILED', '无效挂载 ID');
    return ok(remoteMountStore.setEnabled(id, Boolean(enabled)));
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.TEST_OPENLIST,
    async (
      _event,
      input: { baseUrl: string; rootPath?: string; username?: string; password?: string; token?: string }
    ) => {
      if (!input?.baseUrl?.trim()) return err('VALIDATION_FAILED', '服务地址不能为空');
      try {
        const client = new OpenListClient({
          url: input.baseUrl.trim(),
          username: input.username?.trim() || undefined,
          password: input.password || undefined,
          token: input.token?.trim() || undefined,
        });
        if (!client.getToken() && input.username && input.password) {
          await client.login();
        }
        const res = await client.listFiles(input.rootPath?.trim() || '/', 1, 20);
        return ok({ count: res.total });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : 'OpenList 连接测试失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SAVE_115,
    (
      _event,
      input: { id?: number; name?: string; cookies?: string; userName?: string; purpose?: 'video' | 'music' }
    ) => {
      if (!input?.name?.trim()) {
        return err('VALIDATION_FAILED', '115 挂载名称不能为空');
      }
      if (!input.id && !input.cookies?.trim()) {
        return err('VALIDATION_FAILED', 'Cookie 不能为空');
      }
      const gate = licenseService.requireFeature('remote-mounts');
      if (!gate.ok) return gate;
      return ok(
        remoteMountStore.savePan115({
          id: input.id,
          name: input.name.trim(),
          cookies: input.cookies?.trim(),
          userName: input.userName?.trim(),
          purpose: input.purpose,
        })
      );
    }
  );

  ipcMain.handle(IPC_CHANNELS.REMOTE.START_115_QR, async () => {
    const gate = licenseService.requireFeature('remote-mounts');
    if (!gate.ok) return gate;
    try {
      const client = new Pan115Client();
      const token = await client.getQrCodeToken();
      return ok(token);
    } catch (e) {
      return err('NETWORK_ERROR', e instanceof Error ? e.message : '获取 115 登录二维码失败');
    }
  });

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.POLL_115_QR,
    async (
      _event,
      input: { uid: string; sign: string; time: number; mountName?: string; mountId?: number }
    ) => {
      const gate = licenseService.requireFeature('remote-mounts');
      if (!gate.ok) return gate;
      if (!input?.uid || !input?.sign) {
        return err('VALIDATION_FAILED', '二维码参数缺失');
      }
      try {
        const client = new Pan115Client();
        const result = await client.checkQrCodeStatus({
          uid: input.uid,
          sign: input.sign,
          time: Number(input.time),
        });
        if (result.status === 'success' && result.cookies) {
          const savedMount = remoteMountStore.savePan115({
            id: input.mountId,
            name: input.mountName?.trim() || '115 云盘',
            cookies: result.cookies,
            userName: result.user?.userName,
          });
          return ok({
            status: result.status,
            userName: result.user?.userName,
            savedMount,
          });
        }
        return ok({ status: result.status, errorMsg: result.errorMsg });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '检查扫码状态失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.TEST_115,
    async (_event, input: { mountId?: number; cookies?: string }) => {
      try {
        let cookieStr = input?.cookies?.trim() ?? '';
        if (!cookieStr && input?.mountId) {
          const raw = secretStore.getSecret('pan115', String(input.mountId));
          if (raw) {
            const parsed = JSON.parse(raw) as { cookies?: string };
            cookieStr = parsed.cookies ?? '';
          }
        }
        const client = new Pan115Client(cookieStr);
        const valid = await client.checkLoginStatus();
        if (!valid) return err('AUTH_REQUIRED', '115 Cookie 无效或已过期');
        return ok({ valid: true });
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '验证 115 状态失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.LIST_TREE,
    async (
      _event,
      input: { provider: 'openlist' | 'webdav-tree' | '115'; sourceId: number; dirPath?: string; page?: number }
    ) => {
      if (!input || !Number.isInteger(input.sourceId) || input.sourceId <= 0) {
        return err('VALIDATION_FAILED', '挂载参数不合法');
      }
      try {
        if (input.provider === 'openlist') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount) return err('NOT_FOUND', 'OpenList 挂载不存在');
          return ok(await listOpenListTree(mount, secretStore, input.dirPath, input.page ?? 1));
        }
        if (input.provider === 'webdav-tree') {
          const src = catalogRepo.getSource(input.sourceId);
          if (!src || src.kind !== 'webdav') return err('NOT_FOUND', 'WebDAV 来源不存在');
          return ok(await listWebDavTree({ id: src.id, root: src.root }, secretStore, input.dirPath ?? ''));
        }
        if (input.provider === '115') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount || mount.kind !== '115') return err('NOT_FOUND', '115 挂载不存在');
          return ok(await listPan115Tree(mount, secretStore, input.dirPath ?? '/', input.page ?? 1));
        }
        return err('UNAVAILABLE', '不支持的远程目录类型');
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '读取远程目录失败');
      }
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.REMOTE.SEARCH_TREE,
    async (
      _event,
      input: { provider: 'openlist' | 'webdav-tree' | '115'; sourceId: number; keyword: string; dirPath?: string }
    ) => {
      if (!input?.keyword?.trim() || !Number.isInteger(input.sourceId) || input.sourceId <= 0) {
        return ok([]);
      }
      try {
        if (input.provider === 'openlist') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount) return err('NOT_FOUND', 'OpenList 挂载不存在');
          return ok(
            await searchOpenListTree(mount, secretStore, input.keyword.trim(), input.dirPath ?? '/')
          );
        }
        if (input.provider === '115') {
          const mount = remoteMountStore.get(input.sourceId);
          if (!mount || mount.kind !== '115') return err('NOT_FOUND', '115 挂载不存在');
          return ok(await searchPan115Tree(mount, secretStore, input.keyword.trim(), input.dirPath ?? '/'));
        }
        return ok([]);
      } catch (e) {
        return err('NETWORK_ERROR', e instanceof Error ? e.message : '搜索远程目录失败');
      }
    }
  );

  return remoteMountStore;
}
