import { hostname } from 'node:os';
import {
  LICENSE_MAX_DEVICES,
  LICENSE_PRODUCT_ID,
  LICENSE_SERVER_URL_CONFIG_KEY,
  LICENSE_SOFT_CHECK_INTERVAL_MS,
  formatMachineCode,
  getFeatureMeta,
  hasFeature as planHasFeature,
  type FeatureId,
  type LicenseActivationSource,
  type LicenseDiagnosticsInfo,
  type LicenseStatus,
} from '../../../shared/license';
import { err, ok, type ActionResult } from '../../../shared/types/actions';
import { decodeConfigValue, encodeConfigValue } from '../storage/config-value';
import { createLicenseServerClient, type LicenseServerClient } from './client';
import { resolveMachineId, type MachineIdStorage } from './machine-id';
import { verifyLicenseToken } from './verifier';

const TOKEN_KEY = 'license.token';
const SOURCE_KEY = 'license.source';
const LAST_CHECKED_AT_KEY = 'license.lastCheckedAt';
const LAST_CLOCK_SEEN_KEY = 'license.lastClockSeen';

export interface LicenseStorage extends MachineIdStorage {
  getConfig(key: string): string | undefined | null;
  setConfig(key: string, value: string): void;
}

export interface LicenseServiceOptions {
  storage: LicenseStorage;
  productId?: string;
  machineId?: string;
  publicKeyPem?: string;
  defaultServerUrl?: string;
  client?: LicenseServerClient;
  now?: () => number;
  appVersion?: string;
  deviceName?: string;
  platform?: NodeJS.Platform;
  onChange?: (status: LicenseStatus) => void;
}

function normalizeServerUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname);
  } catch {
    // 非法 URL 字符串统一忽略，返回空串
    return '';
  }
}

export class LicenseService {
  private readonly storage: LicenseStorage;
  private readonly productId: string;
  private readonly machineId: string;
  private readonly machineCode: string;
  private readonly publicKeyPem?: string;
  private readonly defaultServerUrl: string;
  private readonly client: LicenseServerClient;
  private readonly now: () => number;
  private readonly appVersion: string;
  private readonly deviceName: string;
  private readonly platform: NodeJS.Platform;
  private readonly onChange?: (status: LicenseStatus) => void;

  private cachedStatus: LicenseStatus;

  constructor(options: LicenseServiceOptions) {
    this.storage = options.storage;
    this.productId = options.productId ?? LICENSE_PRODUCT_ID;
    this.machineId = options.machineId ?? resolveMachineId({ storage: options.storage });
    this.machineCode = formatMachineCode(this.machineId);
    this.publicKeyPem = options.publicKeyPem;
    this.defaultServerUrl = normalizeServerUrl(
      options.defaultServerUrl ?? process.env.QY_LICENSE_SERVER_URL ?? ''
    );
    this.client = options.client ?? createLicenseServerClient();
    this.now = options.now ?? (() => Date.now());
    this.appVersion = options.appVersion ?? '0.0.0';
    this.deviceName = options.deviceName ?? (hostname() || 'QY Player Desktop');
    this.platform = options.platform ?? process.platform;
    this.onChange = options.onChange;
    this.cachedStatus = this.reloadFromStorage();
  }

  private readStringConfig(key: string): string {
    const decoded = decodeConfigValue(this.storage.getConfig(key) ?? undefined);
    return typeof decoded === 'string' ? decoded : '';
  }

  private readNumberConfig(key: string): number | undefined {
    const decoded = decodeConfigValue(this.storage.getConfig(key) ?? undefined);
    return typeof decoded === 'number' && Number.isFinite(decoded) ? decoded : undefined;
  }

  private writeConfig(key: string, value: unknown): void {
    this.storage.setConfig(key, encodeConfigValue(value));
  }

  private getConfiguredServerUrl(): string {
    const saved = normalizeServerUrl(this.readStringConfig(LICENSE_SERVER_URL_CONFIG_KEY));
    return saved || this.defaultServerUrl;
  }

  private buildFreeStatus(warning?: string): LicenseStatus {
    return {
      plan: 'free',
      isPro: false,
      source: 'none',
      machineId: this.machineId,
      machineCode: this.machineCode,
      maxDevices: LICENSE_MAX_DEVICES,
      serverUrl: this.getConfiguredServerUrl(),
      ...(warning ? { warning } : {}),
    };
  }

  private updateLastClockSeen(nowSec: number): number | undefined {
    const prev = this.readNumberConfig(LAST_CLOCK_SEEN_KEY);
    if (prev === undefined || nowSec > prev) {
      this.writeConfig(LAST_CLOCK_SEEN_KEY, nowSec);
    }
    return prev;
  }

  private emitChange(): void {
    this.onChange?.(this.getStatus());
  }

  reloadFromStorage(warningOverride?: string): LicenseStatus {
    const nowSec = Math.floor(this.now() / 1000);
    const prevClockSec = this.updateLastClockSeen(nowSec);
    const token = this.readStringConfig(TOKEN_KEY).trim();
    const rawSource = this.readStringConfig(SOURCE_KEY);
    const source: LicenseActivationSource =
      rawSource === 'online' || rawSource === 'offline' ? rawSource : 'offline';

    if (!token) {
      this.cachedStatus = this.buildFreeStatus(warningOverride);
      return this.cachedStatus;
    }

    const verified = verifyLicenseToken(token, {
      machineId: this.machineId,
      productId: this.productId,
      publicKeyPem: this.publicKeyPem,
      nowSec,
      lastClockSeenSec: prevClockSec,
    });

    if (!verified.valid) {
      this.cachedStatus = this.buildFreeStatus(warningOverride ?? verified.message);
      return this.cachedStatus;
    }

    const { payload } = verified;
    this.cachedStatus = {
      plan: 'pro',
      isPro: true,
      source,
      machineId: this.machineId,
      machineCode: this.machineCode,
      maxDevices: payload.maxDevices ?? LICENSE_MAX_DEVICES,
      licenseId: payload.lid,
      keyHint: payload.keyHint,
      activatedAt: payload.iat,
      expiresAt: payload.exp,
      serverUrl: this.getConfiguredServerUrl(),
      ...(warningOverride ? { warning: warningOverride } : {}),
    };
    return this.cachedStatus;
  }

  getStatus(): LicenseStatus {
    return { ...this.cachedStatus };
  }

  getDiagnostics(): LicenseDiagnosticsInfo {
    const st = this.cachedStatus;
    return {
      plan: st.plan,
      source: st.source,
      ...(st.keyHint ? { keyHint: st.keyHint } : {}),
      ...(st.expiresAt !== undefined ? { expiresAt: st.expiresAt } : {}),
    };
  }

  isPro(): boolean {
    return this.cachedStatus.isPro;
  }

  hasFeature(feature: FeatureId): boolean {
    return planHasFeature(this.cachedStatus.plan, feature);
  }

  requireFeature(feature: FeatureId): ActionResult<true> {
    if (this.hasFeature(feature)) return ok(true);
    const meta = getFeatureMeta(feature);
    return err('LICENSE_REQUIRED', `「${meta.name}」为 Pro 专属功能，请先激活解锁`, {
      details: { feature, featureName: meta.name },
    });
  }

  activateOffline(rawToken: string): ActionResult<LicenseStatus> {
    const trimmed = typeof rawToken === 'string' ? rawToken.replace(/\s+/g, '') : '';
    if (!trimmed) {
      return err('VALIDATION_FAILED', '请输入离线授权码');
    }

    const nowSec = Math.floor(this.now() / 1000);
    const prevClockSec = this.readNumberConfig(LAST_CLOCK_SEEN_KEY);
    const verified = verifyLicenseToken(trimmed, {
      machineId: this.machineId,
      productId: this.productId,
      publicKeyPem: this.publicKeyPem,
      nowSec,
      lastClockSeenSec: prevClockSec,
    });

    if (!verified.valid) {
      return err('VALIDATION_FAILED', verified.message);
    }

    this.writeConfig(TOKEN_KEY, trimmed);
    this.writeConfig(SOURCE_KEY, 'offline');
    this.reloadFromStorage();
    this.emitChange();
    return ok(this.getStatus());
  }

  async activateOnline(
    licenseKey: string,
    serverUrlOverride?: string
  ): Promise<ActionResult<LicenseStatus>> {
    const cleanKey = typeof licenseKey === 'string' ? licenseKey.trim() : '';
    if (!cleanKey) {
      return err('VALIDATION_FAILED', '请输入激活码');
    }

    if (typeof serverUrlOverride === 'string' && serverUrlOverride.trim()) {
      const normalized = normalizeServerUrl(serverUrlOverride);
      if (!normalized) {
        return err('VALIDATION_FAILED', '激活服务器地址格式无效，需以 http:// 或 https:// 开头');
      }
      this.writeConfig(LICENSE_SERVER_URL_CONFIG_KEY, normalized);
    }

    const serverUrl = this.getConfiguredServerUrl();
    if (!serverUrl) {
      return err(
        'UNAVAILABLE',
        '尚未配置在线激活服务器地址，请使用离线激活码或展开高级设置填写激活服务器地址'
      );
    }

    const res = await this.client.activate(serverUrl, {
      productId: this.productId,
      licenseKey: cleanKey,
      machineId: this.machineId,
      deviceName: this.deviceName,
      platform: this.platform,
      appVersion: this.appVersion,
    });
    if (!res.ok) return res;

    const nowSec = Math.floor(this.now() / 1000);
    const verified = verifyLicenseToken(res.data.token, {
      machineId: this.machineId,
      productId: this.productId,
      publicKeyPem: this.publicKeyPem,
      nowSec,
    });
    if (!verified.valid) {
      return err('INVALID_RESPONSE', `服务器签发的授权凭证验签失败：${verified.message}`);
    }

    this.writeConfig(TOKEN_KEY, res.data.token.replace(/\s+/g, ''));
    this.writeConfig(SOURCE_KEY, 'online');
    this.writeConfig(LAST_CHECKED_AT_KEY, this.now());
    this.reloadFromStorage();
    this.emitChange();
    return ok(this.getStatus());
  }

  async deactivate(opts: { forceLocal?: boolean } = {}): Promise<ActionResult<LicenseStatus>> {
    const current = this.cachedStatus;
    if (current.source === 'online' && current.licenseId && current.serverUrl) {
      const remote = await this.client.deactivate(current.serverUrl, {
        productId: this.productId,
        licenseId: current.licenseId,
        machineId: this.machineId,
      });
      if (!remote.ok && !opts.forceLocal) {
        return remote;
      }
    }

    this.writeConfig(TOKEN_KEY, '');
    this.writeConfig(SOURCE_KEY, 'none');
    this.writeConfig(LAST_CHECKED_AT_KEY, 0);
    this.reloadFromStorage();
    this.emitChange();
    return ok(this.getStatus());
  }

  async checkOnlineStatus(opts: { force?: boolean } = {}): Promise<ActionResult<LicenseStatus>> {
    const current = this.cachedStatus;
    if (!current.isPro || current.source !== 'online' || !current.licenseId || !current.serverUrl) {
      return ok(this.getStatus());
    }

    if (!opts.force) {
      const lastCheckedAt = this.readNumberConfig(LAST_CHECKED_AT_KEY) ?? 0;
      if (this.now() - lastCheckedAt < LICENSE_SOFT_CHECK_INTERVAL_MS) {
        return ok(this.getStatus());
      }
    }

    const res = await this.client.checkStatus(current.serverUrl, {
      productId: this.productId,
      licenseId: current.licenseId,
      machineId: this.machineId,
    });

    if (!res.ok) {
      // 网络失败绝不误锁正版用户：仅手动检查时把网络提示返回给 UI
      return opts.force ? res : ok(this.getStatus());
    }

    this.writeConfig(LAST_CHECKED_AT_KEY, this.now());

    if (res.data.status === 'revoked' || res.data.status === 'expired') {
      this.writeConfig(TOKEN_KEY, '');
      this.writeConfig(SOURCE_KEY, 'none');
      const warn =
        res.data.status === 'revoked'
          ? '该激活码已被停用或退款吊销，已恢复免费基础版'
          : '该授权已到期，已恢复免费基础版';
      this.reloadFromStorage(warn);
      this.emitChange();
      return ok(this.getStatus());
    }

    if (res.data.token) {
      const nowSec = Math.floor(this.now() / 1000);
      const verified = verifyLicenseToken(res.data.token, {
        machineId: this.machineId,
        productId: this.productId,
        publicKeyPem: this.publicKeyPem,
        nowSec,
      });
      if (verified.valid) {
        this.writeConfig(TOKEN_KEY, res.data.token.replace(/\s+/g, ''));
        this.reloadFromStorage();
        this.emitChange();
      }
    }

    return ok(this.getStatus());
  }
}
