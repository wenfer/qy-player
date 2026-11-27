import { create } from 'zustand';
import {
  LICENSE_MAX_DEVICES,
  type FeatureId,
  type LicenseStatus,
} from '../../shared/license';
import type { ActionResult } from '../../shared/types';

function createDefaultFreeStatus(): LicenseStatus {
  return {
    plan: 'free',
    isPro: false,
    source: 'none',
    machineId: '',
    machineCode: 'MID-0000-0000-0000-0000',
    maxDevices: LICENSE_MAX_DEVICES,
    serverUrl: '',
  };
}

interface LicenseStoreState {
  status: LicenseStatus;
  loaded: boolean;
  busy: boolean;
  modalOpen: boolean;
  pendingFeature: FeatureId | null;
  init: () => Promise<() => void>;
  openModal: (feature?: FeatureId) => void;
  closeModal: () => void;
  activateOnline: (licenseKey: string, serverUrl?: string) => Promise<ActionResult<LicenseStatus>>;
  activateOffline: (token: string) => Promise<ActionResult<LicenseStatus>>;
  importLicenseFile: () => Promise<ActionResult<LicenseStatus>>;
  deactivate: (forceLocal?: boolean) => Promise<ActionResult<LicenseStatus>>;
  checkStatus: () => Promise<ActionResult<LicenseStatus>>;
}

function unavailableResult(): ActionResult<LicenseStatus> {
  return {
    ok: false,
    error: {
      code: 'UNAVAILABLE',
      message: '当前运行环境不支持授权接口',
      retryable: false,
    },
  };
}

export const useLicenseStore = create<LicenseStoreState>((set) => ({
  status: createDefaultFreeStatus(),
  loaded: false,
  busy: false,
  modalOpen: false,
  pendingFeature: null,

  init: async () => {
    const api = window.electronAPI;
    let unsubscribe: (() => void) | undefined;

    if (typeof api?.onLicenseChange === 'function') {
      unsubscribe = api.onLicenseChange((next) => {
        set({ status: next, loaded: true });
      });
    }

    if (typeof api?.getLicenseStatus === 'function') {
      try {
        const res = await api.getLicenseStatus();
        if (res?.ok && res.data) {
          set({ status: res.data, loaded: true });
        } else {
          set({ loaded: true });
        }
      } catch {
        // 测试或降级环境读取失败时保持默认免费态
        set({ loaded: true });
      }
    } else {
      set({ loaded: true });
    }

    return () => {
      unsubscribe?.();
    };
  },

  openModal: (feature) => set({ modalOpen: true, pendingFeature: feature ?? null }),
  closeModal: () => set({ modalOpen: false, pendingFeature: null }),

  activateOnline: async (licenseKey, serverUrl) => {
    const fn = window.electronAPI?.activateLicenseOnline;
    if (typeof fn !== 'function') return unavailableResult();
    set({ busy: true });
    try {
      const res = await fn(licenseKey, serverUrl);
      if (res?.ok && res.data) {
        set({ status: res.data, loaded: true });
      }
      return res;
    } finally {
      set({ busy: false });
    }
  },

  activateOffline: async (token) => {
    const fn = window.electronAPI?.activateLicenseOffline;
    if (typeof fn !== 'function') return unavailableResult();
    set({ busy: true });
    try {
      const res = await fn(token);
      if (res?.ok && res.data) {
        set({ status: res.data, loaded: true });
      }
      return res;
    } finally {
      set({ busy: false });
    }
  },

  importLicenseFile: async () => {
    const fn = window.electronAPI?.importLicenseFile;
    if (typeof fn !== 'function') return unavailableResult();
    set({ busy: true });
    try {
      const res = await fn();
      if (res?.ok && res.data) {
        set({ status: res.data, loaded: true });
      }
      return res;
    } finally {
      set({ busy: false });
    }
  },

  deactivate: async (forceLocal) => {
    const fn = window.electronAPI?.deactivateLicense;
    if (typeof fn !== 'function') return unavailableResult();
    set({ busy: true });
    try {
      const res = await fn(forceLocal ? { forceLocal: true } : undefined);
      if (res?.ok && res.data) {
        set({ status: res.data, loaded: true });
      }
      return res;
    } finally {
      set({ busy: false });
    }
  },

  checkStatus: async () => {
    const fn = window.electronAPI?.checkLicenseStatus;
    if (typeof fn !== 'function') return unavailableResult();
    set({ busy: true });
    try {
      const res = await fn();
      if (res?.ok && res.data) {
        set({ status: res.data, loaded: true });
      }
      return res;
    } finally {
      set({ busy: false });
    }
  },
}));

export function isLicenseRequiredError(result: unknown): FeatureId | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { ok?: boolean; error?: { code?: string; details?: { feature?: unknown } } };
  if (r.ok === false && r.error?.code === 'LICENSE_REQUIRED') {
    const feat = r.error.details?.feature;
    return typeof feat === 'string' ? (feat as FeatureId) : 'unlimited-servers';
  }
  return null;
}

export function guardProFeature(feature: FeatureId): boolean {
  const state = useLicenseStore.getState();
  if (state.status.isPro) return true;
  state.openModal(feature);
  return false;
}
