import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeConfigValue, encodeConfigValue } from '../storage/config-value';

export interface MachineIdStorage {
  getConfig(key: string): string | undefined | null;
  setConfig(key: string, value: string): void;
}

export interface MachineIdDeps {
  platform?: NodeJS.Platform;
  readTextFile?: (path: string) => string | null;
  execText?: (cmd: string, args: string[]) => string | null;
  storage?: MachineIdStorage;
}

const INSTALL_ID_KEY = 'license.installId';

function defaultReadTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    // 部分精简容器/老系统无对应路径，静默回退下一候选源
    return null;
  }
}

function defaultExecText(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // 平台查询命令不可用或被沙箱拦截时回退兜底 UUID
    return null;
  }
}

export function hashMachineRaw(raw: string): string {
  return createHash('sha256')
    .update(`qyp-mid-v1:${raw.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
}

function readLinuxMachineRaw(readText: (path: string) => string | null): string | null {
  for (const candidate of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    const content = readText(candidate)?.trim();
    if (content && content.length >= 8) {
      return `linux:${content}`;
    }
  }
  return null;
}

function readWin32MachineRaw(execText: (cmd: string, args: string[]) => string | null): string | null {
  const out = execText('reg', [
    'query',
    'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
    '/v',
    'MachineGuid',
  ]);
  if (!out) return null;
  const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
  const guid = match?.[1]?.trim();
  return guid ? `win32:${guid}` : null;
}

function readDarwinMachineRaw(execText: (cmd: string, args: string[]) => string | null): string | null {
  const out = execText('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
  if (!out) return null;
  const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
  const uuid = match?.[1]?.trim();
  return uuid ? `darwin:${uuid}` : null;
}

function getOrCreateInstallId(storage?: MachineIdStorage): string {
  if (storage) {
    try {
      const existing = decodeConfigValue(storage.getConfig(INSTALL_ID_KEY) ?? undefined);
      if (typeof existing === 'string' && existing.trim().length >= 8) {
        return `install:${existing.trim()}`;
      }
      const generated = randomUUID();
      storage.setConfig(INSTALL_ID_KEY, encodeConfigValue(generated));
      return `install:${generated}`;
    } catch {
      // 存储异常时退回临时会话标识，保证不阻塞启动
      return `ephemeral:${randomUUID()}`;
    }
  }
  return `ephemeral:${randomUUID()}`;
}

/**
 * 跨平台解析稳定的 16 位 hex 机器指纹（避免依赖网卡 MAC 等易变参数）。
 */
export function resolveMachineId(deps: MachineIdDeps = {}): string {
  const platform = deps.platform ?? process.platform;
  const readText = deps.readTextFile ?? defaultReadTextFile;
  const execText = deps.execText ?? defaultExecText;

  let raw: string | null = null;
  if (platform === 'linux') {
    raw = readLinuxMachineRaw(readText);
  } else if (platform === 'win32') {
    raw = readWin32MachineRaw(execText);
  } else if (platform === 'darwin') {
    raw = readDarwinMachineRaw(execText);
  }

  if (!raw) {
    raw = getOrCreateInstallId(deps.storage);
  }

  return hashMachineRaw(raw);
}
