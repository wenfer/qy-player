/**
 * QY Player 授权契约与 Feature Gate（免费基础版 + Pro 付费全解锁）。
 *
 * - Token 格式：`lic1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>`
 * - 多产品解耦：payload 通过 `pid` 绑定产品标识（本端为 `qy-player`），防跨软件串用
 * - 默认每码支持最多 6 台设备（`LICENSE_MAX_DEVICES = 6`）
 * - 日常启动全离线毫秒级验签，绝不因断网误锁正版用户
 */

export const LICENSE_TOKEN_PREFIX = 'lic1';
export const LICENSE_PRODUCT_ID = 'qy-player';
export const LICENSE_SCHEMA_VERSION = 1;
export const LICENSE_MAX_DEVICES = 6;
export const FREE_MAX_SERVERS = 1;
export const LICENSE_SOFT_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const LICENSE_CLOCK_ROLLBACK_TOLERANCE_SEC = 3600;
export const LICENSE_SERVER_URL = 'https://auth.192815.xyz';
export const LICENSE_SERVER_URL_CONFIG_KEY = 'license.serverUrl';

/** 受保护的授权持久化键：禁止通过通用 SETTINGS.GET/SET 读写。 */
export const LICENSE_PROTECTED_CONFIG_KEYS = new Set([
  'license.token',
  'license.source',
  'license.installId',
  'license.lastCheckedAt',
  'license.lastClockSeen',
  'license.serverUrl',
]);

export function isProtectedLicenseConfigKey(key: string): boolean {
  return LICENSE_PROTECTED_CONFIG_KEYS.has(key);
}

export type LicensePlan = 'free' | 'pro';
export type LicenseActivationSource = 'online' | 'offline' | 'none';

export type FeatureId =
  | 'unlimited-servers'
  | 'remote-mounts'
  | 'dual-subtitles'
  | 'online-subtitles'
  | 'danmaku'
  | 'audio-only'
  | 'quality-switch'
  | 'dlna-cast'
  | 'trakt-sync'
  | 'audio-fx'
  | 'desk-lyrics'
  | 'music-spectrum'
  | 'compact-mode'
  | 'subsonic-and-custom-music'
  | 'metadata-editor'
  | 'offline-downloads'
  | 'safe-delete'
  | 'custom-shortcuts';

export interface FeatureMeta {
  id: FeatureId;
  name: string;
  description: string;
  category: 'video' | 'music' | 'library';
}

export const PRO_FEATURES: Record<FeatureId, FeatureMeta> = {
  'unlimited-servers': {
    id: 'unlimited-servers',
    name: '无限媒体服务器',
    description: '免费版支持添加 1 个 Jellyfin / Emby 服务器，Pro 不限数量。',
    category: 'library',
  },
  'remote-mounts': {
    id: 'remote-mounts',
    name: '远程网盘与 WebDAV 挂载',
    description: '解锁 WebDAV、OpenList、115 网盘直览与远程媒体库扫描。',
    category: 'library',
  },
  'dual-subtitles': {
    id: 'dual-subtitles',
    name: '双语副字幕',
    description: '支持同时加载主/副双语字幕与独立延迟微调。',
    category: 'video',
  },
  'online-subtitles': {
    id: 'online-subtitles',
    name: '在线字幕搜索与下载',
    description: '在详情页一键检索并挂载远程字幕。',
    category: 'video',
  },
  danmaku: {
    id: 'danmaku',
    name: '实时弹幕',
    description: '支持匹配在线弹幕与导入本地 XML/JSON 弹幕渲染。',
    category: 'video',
  },
  'audio-only': {
    id: 'audio-only',
    name: '纯听剧省电模式',
    description: '关闭视频渲染仅保留音频，适合后台听剧或长时挂机。',
    category: 'video',
  },
  'quality-switch': {
    id: 'quality-switch',
    name: '动态清晰度切换',
    description: '播放过程中无缝切换直连原画与多档转码清晰度。',
    category: 'video',
  },
  'dlna-cast': {
    id: 'dlna-cast',
    name: 'DLNA 局域网投屏',
    description: '发现并投送本地与在线媒体到电视/盒子等 DLNA 设备。',
    category: 'video',
  },
  'trakt-sync': {
    id: 'trakt-sync',
    name: 'Trakt 观影同步',
    description: '自动同步播放状态与已看记录到 Trakt 账号。',
    category: 'video',
  },
  'audio-fx': {
    id: 'audio-fx',
    name: '参量均衡器与声场音效',
    description: '解锁 10 段参量 EQ、声场增强、削波保护与 ReplayGain。',
    category: 'music',
  },
  'desk-lyrics': {
    id: 'desk-lyrics',
    name: '桌面悬浮歌词',
    description: '独立透明置顶桌面歌词窗口，支持字号与位置锁定。',
    category: 'music',
  },
  'music-spectrum': {
    id: 'music-spectrum',
    name: '高帧率音频频谱',
    description: '解锁完整拾音器动效与离线精准频谱分析。',
    category: 'music',
  },
  'compact-mode': {
    id: 'compact-mode',
    name: '精简迷你浮窗',
    description: '将播放器原地收起为右上角紧凑浮窗模式。',
    category: 'music',
  },
  'subsonic-and-custom-music': {
    id: 'subsonic-and-custom-music',
    name: 'Subsonic 与自定义音源',
    description: '连接 Navidrome / Subsonic 服务器及受控扩展音乐脚本。',
    category: 'music',
  },
  'metadata-editor': {
    id: 'metadata-editor',
    name: 'NFO 元数据编辑器',
    description: '手动编辑并锁定影片标题、简介、海报与背景图。',
    category: 'library',
  },
  'offline-downloads': {
    id: 'offline-downloads',
    name: '离线缓存下载中心',
    description: '将服务器或远程挂载媒体批量下载到本地离线观看。',
    category: 'library',
  },
  'safe-delete': {
    id: 'safe-delete',
    name: '两阶段安全删除',
    description: '在库内直接预览并安全清理已看完的媒体文件。',
    category: 'library',
  },
  'custom-shortcuts': {
    id: 'custom-shortcuts',
    name: '高级自定义快捷键',
    description: '自定义全局应用快捷键与 MPV 窗口热键映射。',
    category: 'video',
  },
};

export interface LicensePayload {
  v: 1;
  pid: string;
  lid: string;
  keyHint: string;
  plan: string;
  /** 可选细粒度权益列表，留空由客户端按 plan 解释。 */
  features?: string[];
  /** 16 位小写 hex 机器指纹；空字符串表示不绑机的特权测试/演示票据。 */
  mid: string;
  /** 签发时间戳（Unix 秒）。 */
  iat: number;
  /** 过期时间戳（Unix 秒）；null 表示永久买断授权。 */
  exp: number | null;
  /** 许可最大设备数，缺省按 LICENSE_MAX_DEVICES (6) 展示。 */
  maxDevices?: number;
}

export interface LicenseStatus {
  plan: LicensePlan;
  isPro: boolean;
  source: LicenseActivationSource;
  machineId: string;
  machineCode: string;
  maxDevices: number;
  licenseId?: string;
  keyHint?: string;
  activatedAt?: number;
  expiresAt?: number | null;
  serverUrl: string;
  warning?: string;
}

export interface LicenseDiagnosticsInfo {
  plan: LicensePlan;
  source: LicenseActivationSource;
  keyHint?: string;
  expiresAt?: number | null;
}

export function hasFeature(plan: LicensePlan, _feature: FeatureId): boolean {
  return plan === 'pro';
}

export function getFeatureMeta(feature: FeatureId): FeatureMeta {
  return PRO_FEATURES[feature];
}

/** 将 16 位 hex 机器指纹格式化为易读短码：MID-XXXX-XXXX-XXXX-XXXX。 */
export function formatMachineCode(machineId: string): string {
  const clean = normalizeMachineCode(machineId);
  if (!clean) return 'MID-0000-0000-0000-0000';
  const upper = clean.toUpperCase();
  return `MID-${upper.slice(0, 4)}-${upper.slice(4, 8)}-${upper.slice(8, 12)}-${upper.slice(12, 16)}`;
}

/** 归一化机器码或 16 位 hex（非法输入返回空串）。 */
export function normalizeMachineCode(input: string): string {
  const stripped = input
    .trim()
    .toUpperCase()
    .replace(/^MID-?/, '')
    .replace(/[^A-F0-9]/g, '');
  if (!/^[A-F0-9]{16}$/.test(stripped)) return '';
  return stripped.toLowerCase();
}
