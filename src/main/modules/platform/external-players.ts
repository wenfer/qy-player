import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join as posixJoin, win32 as win32Path } from 'node:path';

export type ExternalPlayerId =
  | 'vlc'
  | 'iina'
  | 'potplayer'
  | 'celluloid'
  | 'smplayer'
  | 'mpv'
  | 'custom';

export interface ExternalPlayerInfo {
  id: ExternalPlayerId;
  name: string;
  path: string | null;
  available: boolean;
  isCustom?: boolean;
}

export interface ExternalPlayerDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  spawnProc?: (
    command: string,
    args: string[],
    options: { detached: boolean; stdio: 'ignore'; windowsHide: boolean }
  ) => Pick<ChildProcess, 'pid' | 'unref'>;
}

export interface LaunchExternalPlayerInput {
  playerId: ExternalPlayerId;
  customPath?: string;
  url: string;
  startPosition?: number;
  title?: string;
  headers?: string[];
}

export type LaunchExternalPlayerResult =
  | { ok: true; path: string; pid?: number }
  | { ok: false; code: 'VALIDATION_FAILED' | 'NOT_FOUND' | 'UNAVAILABLE'; message: string };

interface CandidateSpec {
  id: Exclude<ExternalPlayerId, 'custom'>;
  name: string;
  paths: (platform: NodeJS.Platform, env: NodeJS.ProcessEnv) => string[];
}

function joinPath(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === 'win32' ? win32Path.join(...parts) : posixJoin(...parts);
}

const CANDIDATE_SPECS: readonly CandidateSpec[] = [
  {
    id: 'vlc',
    name: 'VLC Media Player',
    paths: (platform, env) => {
      if (platform === 'darwin') {
        return ['/Applications/VLC.app/Contents/MacOS/VLC', '/opt/homebrew/bin/vlc', '/usr/local/bin/vlc'];
      }
      if (platform === 'win32') {
        const list: string[] = [];
        if (env.PROGRAMFILES) list.push(joinPath('win32', env.PROGRAMFILES, 'VideoLAN', 'VLC', 'vlc.exe'));
        if (env['PROGRAMFILES(X86)']) list.push(joinPath('win32', env['PROGRAMFILES(X86)'], 'VideoLAN', 'VLC', 'vlc.exe'));
        return list;
      }
      return [
        '/usr/bin/vlc',
        '/usr/local/bin/vlc',
        '/snap/bin/vlc',
        '/var/lib/flatpak/exports/bin/org.videolan.VLC',
      ];
    },
  },
  {
    id: 'iina',
    name: 'IINA',
    paths: (platform) => {
      if (platform === 'darwin') {
        return [
          '/Applications/IINA.app/Contents/MacOS/IINA',
          '/Applications/IINA.app/Contents/MacOS/iina-cli',
          '/opt/homebrew/bin/iina-cli',
          '/usr/local/bin/iina-cli',
        ];
      }
      return [];
    },
  },
  {
    id: 'potplayer',
    name: 'PotPlayer',
    paths: (platform, env) => {
      if (platform !== 'win32') return [];
      const list: string[] = [];
      if (env.PROGRAMFILES) {
        list.push(joinPath('win32', env.PROGRAMFILES, 'DAUM', 'PotPlayer', 'PotPlayerMini64.exe'));
        list.push(joinPath('win32', env.PROGRAMFILES, 'DAUM', 'PotPlayer', 'PotPlayerMini.exe'));
      }
      if (env['PROGRAMFILES(X86)']) {
        list.push(joinPath('win32', env['PROGRAMFILES(X86)'], 'DAUM', 'PotPlayer', 'PotPlayerMini.exe'));
      }
      return list;
    },
  },
  {
    id: 'celluloid',
    name: 'Celluloid',
    paths: (platform) =>
      platform === 'linux'
        ? [
            '/usr/bin/celluloid',
            '/usr/local/bin/celluloid',
            '/var/lib/flatpak/exports/bin/io.github.celluloid_player.Celluloid',
          ]
        : [],
  },
  {
    id: 'smplayer',
    name: 'SMPlayer',
    paths: (platform, env) => {
      if (platform === 'win32') {
        return env.PROGRAMFILES ? [joinPath('win32', env.PROGRAMFILES, 'SMPlayer', 'smplayer.exe')] : [];
      }
      if (platform === 'linux') {
        return ['/usr/bin/smplayer', '/usr/local/bin/smplayer'];
      }
      return [];
    },
  },
  {
    id: 'mpv',
    name: '系统 MPV',
    paths: (platform, env) => {
      if (platform === 'darwin') {
        return ['/Applications/mpv.app/Contents/MacOS/mpv', '/opt/homebrew/bin/mpv', '/usr/local/bin/mpv'];
      }
      if (platform === 'win32') {
        const list: string[] = [];
        if (env.LOCALAPPDATA) list.push(joinPath('win32', env.LOCALAPPDATA, 'mpv', 'mpv.exe'));
        if (env.PROGRAMFILES) list.push(joinPath('win32', env.PROGRAMFILES, 'mpv', 'mpv.exe'));
        return list;
      }
      const homeDir = env.HOME ?? '/home';
      return [joinPath('linux', homeDir, '.local', 'bin', 'mpv'), '/usr/bin/mpv', '/usr/local/bin/mpv'];
    },
  },
];

function firstExisting(candidates: string[], exists: (p: string) => boolean): string | null {
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}

/**
 * 探测本机已安装的外部桌面播放器，并可选附带用户自定义路径。
 */
export function detectExternalPlayers(
  deps?: ExternalPlayerDeps & { customPath?: string }
): ExternalPlayerInfo[] {
  const platform = deps?.platform ?? process.platform;
  const env = deps?.env ?? process.env;
  const exists = deps?.exists ?? ((p: string) => existsSync(p));

  const results: ExternalPlayerInfo[] = CANDIDATE_SPECS.map((spec) => {
    const resolvedPath = firstExisting(spec.paths(platform, env), exists);
    return {
      id: spec.id,
      name: spec.name,
      path: resolvedPath,
      available: resolvedPath !== null,
    };
  });

  const trimmedCustom = typeof deps?.customPath === 'string' ? deps.customPath.trim() : '';
  if (trimmedCustom) {
    results.push({
      id: 'custom',
      name: '自定义播放器',
      path: trimmedCustom,
      available: exists(trimmedCustom),
      isCustom: true,
    });
  }

  return results;
}

/**
 * 为指定外部播放器生成安全的 CLI 参数数组（禁用 shell 拼接）。
 */
export function buildExternalPlayerArgs(
  id: ExternalPlayerId,
  target: { url: string; startPosition?: number; headers?: string[]; title?: string }
): string[] {
  const args: string[] = [];
  const startSec =
    typeof target.startPosition === 'number' && Number.isFinite(target.startPosition) && target.startPosition > 1
      ? Math.floor(target.startPosition)
      : 0;

  if (id === 'mpv') {
    if (startSec > 0) args.push(`--start=${startSec}`);
    if (target.title) args.push(`--force-media-title=${target.title}`);
    if (target.headers && target.headers.length > 0) {
      args.push(`--http-header-fields=${target.headers.join(',')}`);
    }
    args.push('--', target.url);
    return args;
  }

  if (id === 'vlc') {
    if (startSec > 0) args.push(`--start-time=${startSec}`);
    if (target.title) args.push(`--meta-title=${target.title}`);
    args.push('--', target.url);
    return args;
  }

  if (id === 'iina') {
    args.push('--no-stdin', '--', target.url);
    return args;
  }

  if (id === 'celluloid') {
    args.push('--', target.url);
    return args;
  }

  if (id === 'smplayer') {
    if (startSec > 0) args.push('-pos', String(startSec));
    args.push(target.url);
    return args;
  }

  if (id === 'potplayer') {
    args.push(target.url);
    if (startSec > 0) args.push(`/seek=${startSec}`);
    return args;
  }

  args.push(target.url);
  return args;
}

/**
 * 验证目标地址并以分离进程方式拉起系统外部播放器。
 */
export function launchExternalPlayer(
  input: LaunchExternalPlayerInput,
  deps?: ExternalPlayerDeps
): LaunchExternalPlayerResult {
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!url) {
    return { ok: false, code: 'VALIDATION_FAILED', message: '媒体播放地址不能为空' };
  }
  if (/[\r\n\0]/.test(url)) {
    return { ok: false, code: 'VALIDATION_FAILED', message: '媒体地址包含非法控制字符' };
  }
  if (url.startsWith('-')) {
    return { ok: false, code: 'VALIDATION_FAILED', message: '媒体地址不能以短横线开头' };
  }

  const exists = deps?.exists ?? ((p: string) => existsSync(p));
  const isHttp = /^https?:\/\//i.test(url);
  if (!isHttp && !exists(url)) {
    return { ok: false, code: 'VALIDATION_FAILED', message: '仅支持 HTTP(S) 串流地址或存在的本地媒体文件' };
  }
  const custom = typeof input.customPath === 'string' ? input.customPath.trim() : '';

  let executable: string | null = null;
  if (input.playerId === 'custom') {
    if (!custom) {
      return { ok: false, code: 'VALIDATION_FAILED', message: '未填写自定义播放器路径' };
    }
    if (!exists(custom)) {
      return { ok: false, code: 'NOT_FOUND', message: `自定义播放器不存在: ${custom}` };
    }
    executable = custom;
  } else {
    const detected = detectExternalPlayers(deps).find((item) => item.id === input.playerId);
    if (!detected?.available || !detected.path) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: `未检测到 ${detected?.name ?? input.playerId}，请先安装或配置自定义播放器路径`,
      };
    }
    executable = detected.path;
  }

  const args = buildExternalPlayerArgs(input.playerId, {
    url,
    startPosition: input.startPosition,
    title: input.title,
    headers: input.headers,
  });

  const runSpawn =
    deps?.spawnProc ??
    ((cmd: string, spawnArgs: string[], opts: { detached: boolean; stdio: 'ignore'; windowsHide: boolean }) =>
      spawn(cmd, spawnArgs, opts));

  try {
    const child = runSpawn(executable, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    (child as { on?: (ev: string, cb: () => void) => void }).on?.('error', () => {
      // 外部播放器异步启动失败（如 EACCES），避免未捕获异常崩溃主进程
    });
    child.unref();
    return { ok: true, path: executable, pid: child.pid };
  } catch (error) {
    return {
      ok: false,
      code: 'UNAVAILABLE',
      message: error instanceof Error ? error.message : '启动外部播放器失败',
    };
  }
}
