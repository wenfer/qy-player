export type DanmakuDisplayArea = '1/4' | '1/2' | '3/4' | 'full';

export interface DanmakuSettings {
  enabled: boolean;
  autoMatch: boolean;
  opacity: number;
  fontSize: number;
  speed: number;
  displayArea: DanmakuDisplayArea;
  blockTopBottom: boolean;
  timeOffset: number;
  apiBaseUrl: string;
}

export const DEFAULT_DANMAKU_API_BASE = 'https://dm.wodenas.xin/xiatianembydmwc';

export const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  enabled: true,
  autoMatch: true,
  opacity: 0.85,
  fontSize: 34,
  speed: 12,
  displayArea: '1/2',
  blockTopBottom: false,
  timeOffset: 0,
  apiBaseUrl: DEFAULT_DANMAKU_API_BASE,
};

export function normalizeDanmakuSettings(raw: unknown): DanmakuSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_DANMAKU_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const area = obj.displayArea;
  const displayArea: DanmakuDisplayArea =
    area === '1/4' || area === '1/2' || area === '3/4' || area === 'full' ? area : '1/2';
  const clampNum = (v: unknown, min: number, max: number, fallback: number, step = 1) => {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return fallback;
    const bounded = Math.min(max, Math.max(min, n));
    return Math.round(bounded / step) * step;
  };
  return {
    enabled: obj.enabled !== false,
    autoMatch: obj.autoMatch !== false,
    opacity: Math.round(clampNum(obj.opacity, 0.2, 1.0, DEFAULT_DANMAKU_SETTINGS.opacity, 0.05) * 100) / 100,
    fontSize: clampNum(obj.fontSize, 18, 64, DEFAULT_DANMAKU_SETTINGS.fontSize, 2),
    speed: clampNum(obj.speed, 5, 20, DEFAULT_DANMAKU_SETTINGS.speed, 1),
    displayArea,
    blockTopBottom: obj.blockTopBottom === true,
    timeOffset: Math.round(clampNum(obj.timeOffset, -30, 30, 0, 0.5) * 10) / 10,
    apiBaseUrl:
      typeof obj.apiBaseUrl === 'string' && obj.apiBaseUrl.trim().startsWith('http')
        ? obj.apiBaseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_DANMAKU_API_BASE,
  };
}

export function buildDanmakuUoscMenu(
  settings: DanmakuSettings,
  loadedCount: number
): Record<string, unknown> {
  const areaLabel: Record<DanmakuDisplayArea, string> = {
    '1/4': '1/4 屏',
    '1/2': '半屏',
    '3/4': '3/4 屏',
    full: '全屏',
  };
  return {
    type: 'qy-danmaku',
    title: `弹幕控制 (${loadedCount} 条 · D 开关)`,
    items: [
      {
        title: settings.enabled ? '关闭弹幕渲染 (D)' : '开启弹幕渲染 (D)',
        hint: settings.enabled ? '当前开启' : '已关闭',
        active: settings.enabled,
        value: ['script-message', 'qy-danmaku-toggle'],
      },
      ...(['1/4', '1/2', '3/4', 'full'] as const).map((area) => ({
        title: `显示区域: ${areaLabel[area]}`,
        active: settings.displayArea === area,
        value: ['script-message', 'qy-danmaku-area', area],
      })),
      {
        title: '透明度 -15%',
        hint: `${Math.round(settings.opacity * 100)}%`,
        value: ['script-message', 'qy-danmaku-opacity', '-0.15'],
      },
      {
        title: '透明度 +15%',
        hint: `${Math.round(settings.opacity * 100)}%`,
        value: ['script-message', 'qy-danmaku-opacity', '0.15'],
      },
      {
        title: '时间偏移 -1.0s',
        hint: `${settings.timeOffset >= 0 ? '+' : ''}${settings.timeOffset.toFixed(1)}s`,
        value: ['script-message', 'qy-danmaku-offset', '-1'],
      },
      {
        title: '时间偏移 +1.0s',
        hint: `${settings.timeOffset >= 0 ? '+' : ''}${settings.timeOffset.toFixed(1)}s`,
        value: ['script-message', 'qy-danmaku-offset', '1'],
      },
      {
        title: settings.blockTopBottom ? '允许顶/底固定弹幕' : '屏蔽顶/底固定弹幕',
        active: settings.blockTopBottom,
        value: ['script-message', 'qy-danmaku-block-fixed'],
      },
    ],
  };
}
