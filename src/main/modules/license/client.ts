import axios from 'axios';
import { resolveAxiosProxy } from '../security/net-guard';
import { LICENSE_MAX_DEVICES } from '../../../shared/license';
import { err, ok, type ActionResult } from '../../../shared/types/actions';

export interface ActivateRequestBody {
  productId: string;
  licenseKey: string;
  machineId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
}

export interface ActivateResponseData {
  token: string;
  maxDevices?: number;
}

export interface DeactivateRequestBody {
  productId: string;
  licenseId: string;
  machineId: string;
}

export interface CheckStatusParams {
  productId: string;
  licenseId: string;
  machineId: string;
}

export interface CheckStatusResponseData {
  status: 'active' | 'revoked' | 'expired';
  token?: string;
}

export interface LicenseServerClient {
  activate(serverUrl: string, body: ActivateRequestBody): Promise<ActionResult<ActivateResponseData>>;
  deactivate(
    serverUrl: string,
    body: DeactivateRequestBody
  ): Promise<ActionResult<{ deactivated: boolean }>>;
  checkStatus(
    serverUrl: string,
    params: CheckStatusParams
  ): Promise<ActionResult<CheckStatusResponseData>>;
}

interface ServerErrorBody {
  code?: string;
  error?: string;
  message?: string;
  maxDevices?: number;
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

function mapServerFailure<T>(error: unknown): ActionResult<T> {
  if (!axios.isAxiosError(error)) {
    return err('NETWORK_ERROR', error instanceof Error ? error.message : '请求激活服务器失败', {
      retryable: true,
    });
  }

  if (error.code === 'ECONNABORTED' || error.message.toLowerCase().includes('timeout')) {
    return err('TIMEOUT', '连接激活服务器超时，请检查网络或稍后重试', { retryable: true });
  }

  const status = error.response?.status;
  const body = (error.response?.data ?? {}) as ServerErrorBody;
  const code = body.code ?? body.error ?? '';

  if (code === 'MAX_DEVICES_REACHED' || status === 409) {
    const limit = typeof body.maxDevices === 'number' ? body.maxDevices : LICENSE_MAX_DEVICES;
    return err(
      'CONFLICT',
      `已达到设备激活上限（最多 ${limit} 台），请先在旧设备解绑或前往网页门户移除旧设备`
    );
  }
  if (code === 'PRODUCT_MISMATCH') {
    return err('VALIDATION_FAILED', body.message || '该激活码不属于当前软件产品');
  }
  if (code === 'INVALID_KEY' || status === 400 || status === 404) {
    return err('VALIDATION_FAILED', body.message || '激活码无效，请检查是否输入有误');
  }
  if (code === 'LICENSE_REVOKED' || status === 403) {
    return err('AUTH_REQUIRED', body.message || '该激活码已被停用或退款吊销');
  }
  if (code === 'LICENSE_EXPIRED') {
    return err('AUTH_REQUIRED', body.message || '该激活码已过期');
  }
  if (code === 'RATE_LIMITED' || status === 429) {
    return err('RATE_LIMITED', '请求过于频繁，请稍后再试', { retryable: true });
  }

  if (!error.response) {
    return err('NETWORK_ERROR', '无法连接到激活服务器，可改用离线激活码解锁', { retryable: true });
  }

  return err('INVALID_RESPONSE', body.message || `激活服务器返回异常 (HTTP ${status})`, {
    retryable: status !== undefined && status >= 500,
  });
}

export function createLicenseServerClient(timeoutMs = 10_000): LicenseServerClient {
  return {
    async activate(serverUrl, body) {
      try {
        const targetUrl = joinUrl(serverUrl, '/v1/license/activate');
        const res = await axios.post<{ token?: string; maxDevices?: number }>(
          targetUrl,
          body,
          { timeout: timeoutMs, proxy: resolveAxiosProxy(targetUrl) }
        );
        if (!res.data || typeof res.data.token !== 'string' || !res.data.token.trim()) {
          return err('INVALID_RESPONSE', '激活服务器未返回有效授权凭证');
        }
        return ok({
          token: res.data.token.trim(),
          ...(typeof res.data.maxDevices === 'number' ? { maxDevices: res.data.maxDevices } : {}),
        });
      } catch (e) {
        return mapServerFailure(e);
      }
    },

    async deactivate(serverUrl, body) {
      try {
        const targetUrl = joinUrl(serverUrl, '/v1/license/deactivate');
        const res = await axios.post<{ deactivated?: boolean }>(
          targetUrl,
          body,
          { timeout: timeoutMs, proxy: resolveAxiosProxy(targetUrl) }
        );
        return ok({ deactivated: res.data?.deactivated !== false });
      } catch (e) {
        return mapServerFailure(e);
      }
    },

    async checkStatus(serverUrl, params) {
      try {
        const targetUrl = joinUrl(serverUrl, '/v1/license/status');
        const res = await axios.get<{ status?: string; token?: string }>(
          targetUrl,
          {
            params,
            timeout: timeoutMs,
            proxy: resolveAxiosProxy(targetUrl),
          }
        );
        const st = res.data?.status;
        if (st !== 'active' && st !== 'revoked' && st !== 'expired') {
          return err('INVALID_RESPONSE', '授权状态响应格式无效');
        }
        return ok({
          status: st,
          ...(typeof res.data?.token === 'string' && res.data.token.trim()
            ? { token: res.data.token.trim() }
            : {}),
        });
      } catch (e) {
        return mapServerFailure(e);
      }
    },
  };
}
