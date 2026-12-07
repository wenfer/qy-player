import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  formatMachineCode,
  normalizeMachineCode,
  type LicensePayload,
} from '../../../src/shared/license';
import {
  encodeLicensePayload,
  resolveMachineId,
  verifyLicenseToken,
} from '../../../src/main/modules/license';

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

describe('license machine-id & Ed25519 verifier', () => {
  it('formats and normalizes machine code consistently', () => {
    const mid = 'a3f98c1290b1e4d2';
    const formatted = formatMachineCode(mid);
    expect(formatted).toBe('MID-A3F9-8C12-90B1-E4D2');
    expect(normalizeMachineCode(formatted)).toBe(mid);
    expect(normalizeMachineCode('invalid')).toBe('');
  });

  it('resolves stable machineId across linux/win32/darwin and falls back to storage installId', () => {
    const linuxId = resolveMachineId({
      platform: 'linux',
      readTextFile: (p) => (p === '/etc/machine-id' ? 'abc1234567890def\n' : null),
    });
    expect(linuxId).toMatch(/^[a-f0-9]{16}$/);
    expect(
      resolveMachineId({
        platform: 'linux',
        readTextFile: (p) => (p === '/etc/machine-id' ? 'ABC1234567890DEF' : null),
      })
    ).toBe(linuxId);

    const winId = resolveMachineId({
      platform: 'win32',
      execText: () => '\r\n    MachineGuid    REG_SZ    11112222-3333-4444-5555-666677778888\r\n',
    });
    expect(winId).toMatch(/^[a-f0-9]{16}$/);

    const macId = resolveMachineId({
      platform: 'darwin',
      execText: () => '  "IOPlatformUUID" = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"\n',
    });
    expect(macId).toMatch(/^[a-f0-9]{16}$/);

    const mem = new Map<string, string>();
    const storage = {
      getConfig: (k: string) => mem.get(k),
      setConfig: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const firstFallback = resolveMachineId({
      platform: 'linux',
      readTextFile: () => null,
      storage,
    });
    const secondFallback = resolveMachineId({
      platform: 'linux',
      readTextFile: () => null,
      storage,
    });
    expect(firstFallback).toMatch(/^[a-f0-9]{16}$/);
    expect(secondFallback).toBe(firstFallback);
  });

  it('verifies valid token and rejects tampered payload or wrong signature', () => {
    const { publicKey, privateKey } = createKeyPair();
    const machineId = 'a3f98c1290b1e4d2';
    const token = signToken(
      {
        v: 1,
        pid: 'qy-player',
        lid: 'lic_001',
        keyHint: 'QYP-****-1234',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
        maxDevices: 6,
      },
      privateKey
    );

    const okRes = verifyLicenseToken(token, { machineId, publicKeyPem: publicKey });
    expect(okRes.valid).toBe(true);

    // 篡改 payload 段
    const parts = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        pid: 'qy-player',
        lid: 'lic_hacked',
        keyHint: 'QYP-****-9999',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
      }),
      'utf8'
    ).toString('base64url');
    const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
    const tamperedRes = verifyLicenseToken(tampered, { machineId, publicKeyPem: publicKey });
    expect(tamperedRes.valid).toBe(false);
    if (!tamperedRes.valid) expect(tamperedRes.reason).toBe('INVALID_SIGNATURE');

    // 跨产品串用拦截
    const otherProductToken = signToken(
      {
        v: 1,
        pid: 'other-app',
        lid: 'lic_other',
        keyHint: 'OTH-****-0001',
        plan: 'pro',
        mid: machineId,
        iat: 1_760_000_000,
        exp: null,
      },
      privateKey
    );
    const productMismatch = verifyLicenseToken(otherProductToken, {
      machineId,
      productId: 'qy-player',
      publicKeyPem: publicKey,
    });
    expect(productMismatch.valid).toBe(false);
    if (!productMismatch.valid) expect(productMismatch.reason).toBe('PRODUCT_MISMATCH');

    // 机器码不匹配
    const mismatchRes = verifyLicenseToken(token, {
      machineId: '1111222233334444',
      publicKeyPem: publicKey,
    });
    expect(mismatchRes.valid).toBe(false);
    if (!mismatchRes.valid) expect(mismatchRes.reason).toBe('MACHINE_MISMATCH');
  });

  it('enforces expiration and clock rollback protection', () => {
    const { publicKey, privateKey } = createKeyPair();
    const machineId = 'a3f98c1290b1e4d2';
    const token = signToken(
      {
        v: 1,
        pid: 'qy-player',
        lid: 'lic_exp',
        keyHint: 'QYP-****-EXP1',
        plan: 'pro',
        mid: '',
        iat: 1_760_000_000,
        exp: 1_760_086_400,
      },
      privateKey
    );

    const active = verifyLicenseToken(token, {
      machineId,
      publicKeyPem: publicKey,
      nowSec: 1_760_050_000,
      lastClockSeenSec: 1_760_050_000,
    });
    expect(active.valid).toBe(true);

    const expired = verifyLicenseToken(token, {
      machineId,
      publicKeyPem: publicKey,
      nowSec: 1_760_090_000,
    });
    expect(expired.valid).toBe(false);
    if (!expired.valid) expect(expired.reason).toBe('EXPIRED');

    const rollback = verifyLicenseToken(token, {
      machineId,
      publicKeyPem: publicKey,
      nowSec: 1_760_000_000,
      lastClockSeenSec: 1_760_050_000,
    });
    expect(rollback.valid).toBe(false);
    if (!rollback.valid) expect(rollback.reason).toBe('CLOCK_ROLLBACK');
  });

  it('ignores QY_LICENSE_PUBLIC_KEY env override in production builds', async () => {
    const { resolvePublicKeyPem, DEFAULT_LICENSE_PUBLIC_KEY_PEM } = await import(
      '../../../src/main/modules/license/verifier'
    );
    const { publicKey } = createKeyPair();
    const prevEnvKey = process.env.QY_LICENSE_PUBLIC_KEY;
    const prevVitest = process.env.VITEST;
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.QY_LICENSE_PUBLIC_KEY = publicKey;
      process.env.VITEST = 'false';
      process.env.NODE_ENV = 'production';
      expect(resolvePublicKeyPem()).toBe(DEFAULT_LICENSE_PUBLIC_KEY_PEM);
    } finally {
      if (prevEnvKey === undefined) delete process.env.QY_LICENSE_PUBLIC_KEY;
      else process.env.QY_LICENSE_PUBLIC_KEY = prevEnvKey;
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
