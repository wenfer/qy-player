import { createPublicKey, verify } from 'node:crypto';
import {
  LICENSE_CLOCK_ROLLBACK_TOLERANCE_SEC,
  LICENSE_PRODUCT_ID,
  LICENSE_SCHEMA_VERSION,
  LICENSE_TOKEN_PREFIX,
  normalizeMachineCode,
  type LicensePayload,
} from '../../../shared/license';

/**
 * 默认构建公钥（Ed25519 SPKI PEM）。
 * 正式发版前应替换为线上签发私钥对应的公钥，或通过环境变量 `QY_LICENSE_PUBLIC_KEY` 覆盖。
 */
export const DEFAULT_LICENSE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAydYmRO5YM9alh4j/cFX6T4OVXddiwjDll4jOm0+94fE=',
  '-----END PUBLIC KEY-----',
].join('\n');

function isProductionBuild(): boolean {
  if (process.env.VITEST === 'true') return false;
  if (process.env.NODE_ENV === 'production') return true;
  const proc = process as NodeJS.Process & { resourcesPath?: string; defaultApp?: boolean };
  return Boolean(proc.resourcesPath && !proc.defaultApp);
}

export function resolvePublicKeyPem(override?: string): string {
  const envKey = isProductionBuild() ? undefined : process.env.QY_LICENSE_PUBLIC_KEY?.trim();
  const raw = override?.trim() || envKey;
  if (!raw) return DEFAULT_LICENSE_PUBLIC_KEY_PEM;
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

export function encodeLicensePayload(payload: LicensePayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export interface ParsedLicenseToken {
  signingInput: string;
  payload: LicensePayload;
  signature: Buffer;
}

function isValidPayload(obj: unknown): obj is LicensePayload {
  if (!obj || typeof obj !== 'object') return false;
  const p = obj as Record<string, unknown>;
  if (p.v !== LICENSE_SCHEMA_VERSION) return false;
  if (typeof p.pid !== 'string' || p.pid.trim().length === 0) return false;
  if (typeof p.lid !== 'string' || p.lid.trim().length === 0) return false;
  if (typeof p.keyHint !== 'string') return false;
  if (p.plan !== 'pro') return false;
  if (
    p.features !== undefined &&
    (!Array.isArray(p.features) || !p.features.every((f) => typeof f === 'string'))
  ) {
    return false;
  }
  if (typeof p.mid !== 'string') return false;
  if (p.mid !== '' && !normalizeMachineCode(p.mid)) return false;
  if (typeof p.iat !== 'number' || !Number.isFinite(p.iat) || p.iat <= 0) return false;
  if (p.exp !== null && (typeof p.exp !== 'number' || !Number.isFinite(p.exp) || p.exp <= 0)) {
    return false;
  }
  if (
    p.maxDevices !== undefined &&
    (typeof p.maxDevices !== 'number' || !Number.isInteger(p.maxDevices) || p.maxDevices <= 0)
  ) {
    return false;
  }
  return true;
}

export function parseLicenseToken(rawToken: string): ParsedLicenseToken | null {
  if (typeof rawToken !== 'string') return null;
  const compact = rawToken.replace(/\s+/g, '');
  if (!compact) return null;

  const parts = compact.split('.');
  if (parts.length !== 3) return null;
  const [prefix, payloadB64, sigB64] = parts;
  if (prefix !== LICENSE_TOKEN_PREFIX || !payloadB64 || !sigB64) return null;

  try {
    const payloadJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const parsedPayload = JSON.parse(payloadJson) as unknown;
    if (!isValidPayload(parsedPayload)) return null;
    const signature = Buffer.from(sigB64, 'base64url');
    if (signature.length === 0) return null;
    return {
      signingInput: `${prefix}.${payloadB64}`,
      payload: parsedPayload,
      signature,
    };
  } catch {
    // 非法 base64url 或 JSON 格式损坏
    return null;
  }
}

export type VerifyFailureReason =
  | 'MALFORMED'
  | 'INVALID_SIGNATURE'
  | 'PRODUCT_MISMATCH'
  | 'MACHINE_MISMATCH'
  | 'EXPIRED'
  | 'CLOCK_ROLLBACK';

export type VerifyResult =
  | { valid: true; payload: LicensePayload }
  | { valid: false; reason: VerifyFailureReason; message: string };

export interface VerifyLicenseOptions {
  machineId: string;
  productId?: string;
  publicKeyPem?: string;
  nowSec?: number;
  lastClockSeenSec?: number;
}

export function verifyLicenseToken(rawToken: string, opts: VerifyLicenseOptions): VerifyResult {
  const parsed = parseLicenseToken(rawToken);
  if (!parsed) {
    return { valid: false, reason: 'MALFORMED', message: '授权凭证格式无效' };
  }

  let signatureOk = false;
  try {
    const pubKey = createPublicKey(resolvePublicKeyPem(opts.publicKeyPem));
    signatureOk = verify(null, Buffer.from(parsed.signingInput, 'utf8'), pubKey, parsed.signature);
  } catch {
    // 公钥解析或验签过程异常视为签名无效
    signatureOk = false;
  }

  if (!signatureOk) {
    return { valid: false, reason: 'INVALID_SIGNATURE', message: '授权签名校验失败，请确认激活码来源' };
  }

  const { payload } = parsed;
  const expectedProductId = opts.productId ?? LICENSE_PRODUCT_ID;
  if (payload.pid !== expectedProductId) {
    return {
      valid: false,
      reason: 'PRODUCT_MISMATCH',
      message: '该授权凭证不属于当前软件产品',
    };
  }
  if (payload.mid !== '') {
    const tokenMid = normalizeMachineCode(payload.mid);
    const localMid = normalizeMachineCode(opts.machineId);
    if (!tokenMid || !localMid || tokenMid !== localMid) {
      return {
        valid: false,
        reason: 'MACHINE_MISMATCH',
        message: '该离线授权码与当前设备机器码不匹配',
      };
    }
  }

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (payload.exp !== null) {
    if (
      typeof opts.lastClockSeenSec === 'number' &&
      Number.isFinite(opts.lastClockSeenSec) &&
      nowSec + LICENSE_CLOCK_ROLLBACK_TOLERANCE_SEC < opts.lastClockSeenSec
    ) {
      return {
        valid: false,
        reason: 'CLOCK_ROLLBACK',
        message: '检测到系统时间异常回退，请校准系统时间后重新验证授权',
      };
    }
    if (nowSec > payload.exp) {
      return { valid: false, reason: 'EXPIRED', message: '当前授权已过期，请续期或重新激活' };
    }
  }

  return { valid: true, payload };
}
