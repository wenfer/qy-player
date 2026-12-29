import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';

// vi.mock 工厂会被提升，无法引用外部 const；用 vi.hoisted 定义可引用的 mock。
const h = vi.hoisted(() => {
  const spawnMock = vi.fn((_cmd: string, _args: string[], _opts: unknown) => ({
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
    kill: vi.fn(),
  }));
  return { spawnMock };
});

// 在导入被测模块前 mock 掉 spawn 与 fs，避免真实拉起 mpv / 触碰磁盘。
vi.mock('child_process', () => ({ spawn: h.spawnMock, execFileSync: vi.fn(() => '') }));
// mpv-process 内部会调 getGeneratedConfPath → app.getPath('userData')，node 环境下无 app，mock 掉。
vi.mock('../../../src/main/modules/ui-shell/mpv-bindings', () => ({
  getGeneratedConfPath: () => '/tmp/qy-mock/mpv-input.conf',
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    // 让 MpvProcessManager 的 socket 存在检查通过，从而 start() 立刻 resolve
    existsSync: vi.fn((p: string) => String(p).endsWith('.sock')),
    mkdirSync: vi.fn(),
    rmSync: vi.fn(),
  };
});

import { MpvProcessManager } from '../../../src/main/modules/player-core/mpv-process';
import {
  filterSupportedMpvArgs,
  isMpvVersionAtLeast,
  parseMpvOptions,
  parseMpvVersion,
} from '../../../src/main/modules/player-core/mpv-capabilities';

describe('MpvProcessManager (QYP3-032)', () => {
  it('starts mpv without forcing the window (music must not show a black window)', async () => {
    const mgr = new MpvProcessManager();
    const socket = await mgr.start();
    expect(socket).toContain('mpv-');
    const spawnArgs = h.spawnMock.mock.calls[0]?.[1] as string[] | undefined;
    expect(spawnArgs).toBeDefined();
    expect(spawnArgs).toContain('--force-window=no');
    expect(spawnArgs).not.toContain('--force-window=immediate');
    expect(spawnArgs).toContain('--hwdec=no');
    expect(spawnArgs).toContain('--geometry=50%:50%');
    expect(spawnArgs).toContain('--autofit=1920x1080');
    expect(spawnArgs).toContain('--autofit-larger=95%x95%');
    expect(spawnArgs).toContain('--autofit-smaller=854x480');
    expect(spawnArgs).toContain('--auto-window-resize=yes');
    expect(spawnArgs).toContain('--keepaspect-window=yes');
    expect(spawnArgs).toContain('--hidpi-window-scale=yes');
    // 色彩管理高版本专有参数（mpv 0.35+）不应注入，确保老系统 mpv 0.32 不闪退
    expect(spawnArgs).not.toContain('--gamut-mapping-mode=auto');
    expect(spawnArgs).not.toContain('--target-colorspace-hint=yes');
    // 未探测到能力时绝不注入 mpv 0.36+ 才有的 --sub-fonts-dir
    expect(spawnArgs?.some((a) => a.startsWith('--sub-fonts-dir='))).toBe(false);
  });

  it('respects configured hwdec mode (QYP3-070)', async () => {
    const mgr = new MpvProcessManager();
    await mgr.start({ hwdec: 'auto-safe' });
    const lastCall = h.spawnMock.mock.calls[h.spawnMock.mock.calls.length - 1];
    const spawnArgs = lastCall?.[1] as string[] | undefined;
    expect(spawnArgs).toContain('--hwdec=auto-safe');
    expect(spawnArgs).not.toContain('--hwdec=no');
  });

  it('injects macOS-specific fullscreen and activation policy flags on darwin', async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    try {
      const mgr = new MpvProcessManager();
      await mgr.start();
      const lastCall = h.spawnMock.mock.calls[h.spawnMock.mock.calls.length - 1];
      const spawnArgs = lastCall?.[1] as string[] | undefined;
      expect(spawnArgs).toContain('--native-fs=no');
      expect(spawnArgs).toContain('--macos-app-activation-policy=regular');
      expect(spawnArgs).toContain('--input-doubleclick-time=450');
      expect(spawnArgs).not.toContain('--macos-fs-animation-duration=0');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });

  it('loads mpv-config via --config-dir without duplicating thumbfast/reload scripts and injects QY_MPV_BINARY', async () => {
    const existsMock = vi.mocked(existsSync);
    const prevImpl = existsMock.getMockImplementation();
    existsMock.mockImplementation((p: Parameters<typeof existsSync>[0]) => {
      const s = String(p);
      return s.endsWith('.sock') || s.endsWith('mpv-config') || s.endsWith('thumbfast.lua') || s.endsWith('reload.lua');
    });
    try {
      const mgr = new MpvProcessManager();
      await mgr.start();
      const lastCall = h.spawnMock.mock.calls[h.spawnMock.mock.calls.length - 1];
      const spawnArgs = lastCall?.[1] as string[] | undefined;
      const spawnOpts = lastCall?.[2] as { env?: NodeJS.ProcessEnv } | undefined;
      expect(spawnArgs?.some((a) => a.startsWith('--config-dir='))).toBe(true);
      expect(spawnArgs?.some((a) => a.includes('thumbfast.lua'))).toBe(false);
      expect(spawnArgs?.some((a) => a.includes('reload.lua'))).toBe(false);
      expect(spawnOpts?.env?.QY_MPV_BINARY).toBeTruthy();
    } finally {
      if (prevImpl) existsMock.mockImplementation(prevImpl);
      else existsMock.mockImplementation((p: Parameters<typeof existsSync>[0]) => String(p).endsWith('.sock'));
    }
  });
});

describe('mpv-capabilities (legacy mpv 0.29/0.32 compatibility)', () => {
  it('parses option names including aliases from --list-options', () => {
    const out = [
      'Options:',
      '',
      ' --idle                           Choices: no yes once (default: no)',
      ' --cache-pause-wait               Float (0 to any) (default: 1)',
      ' --osd-shadow-color               alias for osd-back-color',
      ' --sub-fonts-dir                  String (default: ) [file]',
    ].join('\n');
    const opts = parseMpvOptions(out);
    expect(opts.has('idle')).toBe(true);
    expect(opts.has('cache-pause-wait')).toBe(true);
    expect(opts.has('osd-shadow-color')).toBe(true);
    expect(opts.has('sub-fonts-dir')).toBe(true);
  });

  it('parses mpv --version and checks version thresholds', () => {
    expect(parseMpvVersion('mpv 0.29.1 Copyright')).toEqual({ major: 0, minor: 29 });
    expect(parseMpvVersion('mpv v0.40.0 Copyright')).toEqual({ major: 0, minor: 40 });
    expect(parseMpvVersion('mpv 0.32.0-12-gabc')).toEqual({ major: 0, minor: 32 });
    expect(parseMpvVersion('mpv git-2026-01-01')).toBeNull();

    expect(isMpvVersionAtLeast({ major: 0, minor: 29 }, 0, 33)).toBe(false);
    expect(isMpvVersionAtLeast({ major: 0, minor: 32 }, 0, 33)).toBe(false);
    expect(isMpvVersionAtLeast({ major: 0, minor: 33 }, 0, 33)).toBe(true);
    expect(isMpvVersionAtLeast({ major: 0, minor: 40 }, 0, 33)).toBe(true);
    expect(isMpvVersionAtLeast(null, 0, 33)).toBe(true);
  });

  it('filters unsupported flags for legacy mpv 0.29 while keeping supported and --no-* flags', () => {
    const legacySupported = new Set(['idle', 'hwdec', 'osc', 'config-dir', 'input-ipc-server']);
    const rawArgs = [
      '--input-ipc-server=/tmp/mpv.sock',
      '--idle',
      '--hwdec=no',
      '--no-osc',
      '--sub-fonts-dir=/tmp/fonts',
      '--cache-pause-wait=1',
      '--cache-pause-initial=no',
      '--stream-buffer-size=512KiB',
    ];
    expect(filterSupportedMpvArgs(rawArgs, legacySupported)).toEqual([
      '--input-ipc-server=/tmp/mpv.sock',
      '--idle',
      '--hwdec=no',
      '--no-osc',
    ]);
  });
});
