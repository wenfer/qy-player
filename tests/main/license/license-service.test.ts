import { generateKeyPairSync, sign } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LICENSE_MAX_DEVICES,
  LICENSE_SERVER_URL,
  PRO_FEATURES,
  type LicensePayload,
} from '../../../src/shared/license';
import { err, ok } from '../../../src/shared/types/actions';
import { createStorage, runMigrations } from '../../../src/main/modules/storage/db';
import {
  LicenseService,
  encodeLicensePayload,
  type LicenseServerClient,
} from '../../../src/main/modules/license';

function createTestDb() {
  const db = new Database(':memory:');
  runMigrations(db);
  return db;
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signToken(payload: LicensePayload, privateKeyPem: string): string {
  const payloadB64 = encodeLicensePayload(payload);
  const signingInput = `lic1.${payloadB64}`;
  const sigB64 = sign(null, Buffer.from(signingInput, 'utf8'), privateKeyPem).toString('base64url');
  return `${signingInput}.${sigB64}`;
}

describe('LicenseService (SQLite persistence, 6 devices default, offline/online)', () => {
  const dbs: Database.Database[] = [];

  afterEach(() => {
    for (const db of dbs) db.close();
    dbs.length = 0;
  });

  it('starts in free plan with maxDevices=6 and gates Pro features with LICENSE_REQUIRED', () => {
    const db = createTestDb();
    dbs.push(db);
    const storage = createStorage(db);
    storage.setConfig('license.serverUrl', JSON.stringify('https://evil.example.com'));
    const svc = new LicenseService({ storage, machineId: 'a3f98c1290b1e4d2' });

    const st = svc.getStatus();
    expect(st.plan).toBe('free');
    expect(st.isPro).toBe(false);
    expect(st.maxDevices).toBe(LICENSE_MAX_DEVICES);
    expect(st.maxDevices).toBe(6);
    expect(st.serverUrl).toBe(LICENSE_SERVER_URL);
    expect(st.serverUrl).toBe('https://auth.192815.xyz');

    const gate = svc.requireFeature('danmaku');
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.error.code).toBe('LICENSE_REQUIRED');
    }

    const proIds = Object.keys(PRO_FEATURES);
    expect(proIds.length).toBe(12);
    expect(proIds).toContain('subsonic');
    for (const freed of [
      'desk-lyrics',
      'compact-mode',
      'custom-shortcuts',
      'audio-only',
      'safe-delete',
      'metadata-editor',
    ]) {
      expect(proIds).not.toContain(freed);
    }
  });

  it('persists offline Pro activation in app_config across restarts', () => {
    const db = createTestDb();
    dbs.push(db);
    const storage = createStorage(db);
    const { publicKey, privateKey } = createKeyPair();
    const machineId = 'a3f98c1290b1e4d2';

    const svc1 = new LicenseService({
      storage,
      machineId,
      publicKeyPem: publicKey,
    });
    const token = signToken(
      {
        v: 1,
        pid: 'qy-player',
        lid: 'lic_offline_1',
        keyHint: 'QYP-****-OFF1',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
        maxDevices: 6,
      },
      privateKey
    );

    const res = svc1.activateOffline(token);
    expect(res.ok).toBe(true);
    expect(svc1.isPro()).toBe(true);
    expect(svc1.requireFeature('danmaku').ok).toBe(true);

    // 模拟重启后重新实例化 LicenseService（完全不依赖 Electron safeStorage）
    const svc2 = new LicenseService({
      storage,
      machineId,
      publicKeyPem: publicKey,
    });
    expect(svc2.isPro()).toBe(true);
    expect(svc2.getStatus().keyHint).toBe('QYP-****-OFF1');
    expect(svc2.getStatus().maxDevices).toBe(6);
  });

  it('rejects forged server tokens on online activation and keeps online users unlocked when offline', async () => {
    const db = createTestDb();
    dbs.push(db);
    const storage = createStorage(db);
    const { publicKey, privateKey } = createKeyPair();
    const otherKeys = createKeyPair();
    const machineId = 'a3f98c1290b1e4d2';

    const forgedToken = signToken(
      {
        v: 1,
        pid: 'qy-player',
        lid: 'lic_forged',
        keyHint: 'QYP-****-BAD1',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
      },
      otherKeys.privateKey
    );
    const validToken = signToken(
      {
        v: 1,
        pid: 'qy-player',
        lid: 'lic_online_1',
        keyHint: 'QYP-****-ONL1',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
        maxDevices: 6,
      },
      privateKey
    );

    let nowMs = 1_760_000_000_000;
    const mockClient: LicenseServerClient = {
      activate: vi
        .fn()
        .mockResolvedValueOnce(ok({ token: forgedToken, maxDevices: 6 }))
        .mockResolvedValueOnce(ok({ token: validToken, maxDevices: 6 })),
      deactivate: vi.fn().mockResolvedValue(ok({ deactivated: true })),
      checkStatus: vi
        .fn()
        .mockResolvedValueOnce(err('NETWORK_ERROR', 'offline', { retryable: true }))
        .mockResolvedValueOnce(ok({ status: 'revoked' })),
    };

    const svc = new LicenseService({
      storage,
      machineId,
      publicKeyPem: publicKey,
      client: mockClient,
      now: () => nowMs,
    });

    // 第一次拿到伪造签名 -> 拒绝落盘
    const bad = await svc.activateOnline('QYP-AAAA-BBBB-CCCC');
    expect(bad.ok).toBe(false);
    expect(svc.isPro()).toBe(false);

    // 第二次拿到真签名 -> 激活成功，且请求携带 productId
    const good = await svc.activateOnline('QYP-AAAA-BBBB-CCCC');
    expect(good.ok).toBe(true);
    expect(svc.isPro()).toBe(true);
    expect(mockClient.activate).toHaveBeenCalledWith(
      'https://auth.192815.xyz',
      expect.objectContaining({ productId: 'qy-player', licenseKey: 'QYP-AAAA-BBBB-CCCC' })
    );

    // 超过 7 天后网络失败软检查 -> 绝不误锁
    nowMs += 8 * 24 * 60 * 60 * 1000;
    const softOffline = await svc.checkOnlineStatus({ force: false });
    expect(softOffline.ok).toBe(true);
    expect(svc.isPro()).toBe(true);

    // 收到服务端 revoked -> 降级回免费版
    const revokedCheck = await svc.checkOnlineStatus({ force: true });
    expect(revokedCheck.ok).toBe(true);
    expect(svc.isPro()).toBe(false);
    expect(svc.getStatus().warning).toContain('吊销');

    // 重新激活并正常解绑
    const mockClient2: LicenseServerClient = {
      ...mockClient,
      activate: vi.fn().mockResolvedValue(ok({ token: validToken, maxDevices: 6 })),
    };
    const svc3 = new LicenseService({
      storage,
      machineId,
      publicKeyPem: publicKey,
      client: mockClient2,
    });
    await svc3.activateOnline('QYP-AAAA-BBBB-CCCC');
    expect(svc3.isPro()).toBe(true);
    const deact = await svc3.deactivate();
    expect(deact.ok).toBe(true);
    expect(svc3.isPro()).toBe(false);
  });
});
