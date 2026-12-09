import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

// 两个都是 plain .mjs（CI 里由 node 直接跑），动态 import 以便给定类型声明。
const { extractReleaseNotes } = await import('../../scripts/release-notes.mjs');
const { mergeMacUpdateInfo, parseUpdateInfo } = await import('../../scripts/merge-mac-update-info.mjs');
const { computeNextWeeklyVersion, formatDisplayVersion } = await import('../../scripts/bump-version.mjs');

const require = createRequire(import.meta.url);
const { afterPack, collectSignTargets, isMachOHeader } = require('../../scripts/adhoc-sign-mac.cjs') as {
  afterPack: (context: { electronPlatformName?: string; appOutDir?: string; packager?: unknown }) => Promise<void>;
  collectSignTargets: (appPath: string) => string[];
  isMachOHeader: (buf: Buffer) => boolean;
};

// 结构与真实产物一致（取自 v1.5.1 发布的 latest-mac.yml）
const X64 = `version: 1.5.1
files:
  - url: qy-player-1.5.1-x64.dmg
    sha512: AAAA
    size: 134334618
path: qy-player-1.5.1-x64.dmg
sha512: AAAA
releaseDate: '2026-09-24T02:56:44.581Z'
`;

const ARM64 = `version: 1.5.1
files:
  - url: qy-player-1.5.1-arm64.dmg
    sha512: BBBB
    size: 133900000
path: qy-player-1.5.1-arm64.dmg
sha512: BBBB
releaseDate: '2026-09-24T02:59:10.114Z'
`;

const CHANGELOG = `# Changelog

## 1.5.10（假的未来版本）

### 变更
- 不应该被 1.5.1 抽到

## 1.5.1（界面减负）

### 变更
- 第一行
- 第二行

## 1.4.0（更早）

### 变更
- 更早就有的内容
`;

describe('macOS 更新元数据合并', () => {
  it('解析出顶层标量与 files 列表', () => {
    const info = parseUpdateInfo(X64);
    expect(info.version).toBe('1.5.1');
    // 顶层 path/sha512 不能被误认成 files 列表里那一条的字段
    expect(info.path).toBe('qy-player-1.5.1-x64.dmg');
    expect(info.sha512).toBe('AAAA');
    expect(info.releaseDate).toBe('2026-09-24T02:56:44.581Z');
    expect(info.files).toHaveLength(1);
    expect(info.files[0]).toEqual({
      url: 'qy-player-1.5.1-x64.dmg',
      sha512: 'AAAA',
      size: '134334618',
    });
  });

  it('合并后两个架构都在 files 里，releaseDate 取较早的那份', () => {
    const merged = mergeMacUpdateInfo([X64, ARM64]);
    expect(merged).toContain('- url: qy-player-1.5.1-x64.dmg');
    expect(merged).toContain('- url: qy-player-1.5.1-arm64.dmg');
    expect(merged.indexOf('x64.dmg')).toBeLessThan(merged.indexOf('arm64.dmg'));
    expect(merged).toContain("releaseDate: '2026-09-24T02:56:44.581Z'");
    expect(merged.startsWith('version: 1.5.1\nfiles:\n')).toBe(true);
  });

  it('同一 url 重复只留一条', () => {
    const merged = mergeMacUpdateInfo([X64, X64]);
    expect(merged.match(/- url:/g)).toHaveLength(1);
  });

  it('输入里没有 files 条目要报错，而不是产出半个元数据文件', () => {
    expect(() => mergeMacUpdateInfo(['version: 1.5.1\n'])).toThrow(/files/);
  });

  it('blockMapSize 有值时要跟着一起输出（Windows/AppImage 那种条目）', () => {
    const withBlockMap = X64.replace('    size: 134334618\n', '    size: 134334618\n    blockMapSize: 112086\n');
    expect(mergeMacUpdateInfo([withBlockMap, ARM64])).toContain('    blockMapSize: 112086');
  });
});

describe('发布说明抽取', () => {
  it('抽到对应版本段落，且不带 ## 标题行', () => {
    const notes = extractReleaseNotes(CHANGELOG, '1.5.1');
    expect(notes).toBe('### 变更\n- 第一行\n- 第二行\n');
  });

  it('不会把 1.5.1 匹配到 1.5.10', () => {
    const notes = extractReleaseNotes(CHANGELOG, '1.5.1');
    expect(notes).not.toContain('1.5.10');
    // 反过来：1.5.10 要能抽到自己的段落
    expect(extractReleaseNotes(CHANGELOG, '1.5.10')).toBe('### 变更\n- 不应该被 1.5.1 抽到\n');
  });

  it('版本不存在时返回 null（CLI 据此报错退出）', () => {
    expect(extractReleaseNotes(CHANGELOG, '9.9.9')).toBeNull();
  });

  it('段落内容为空也返回 null', () => {
    expect(extractReleaseNotes('# Changelog\n\n## 1.0.0\n\n', '1.0.0')).toBeNull();
  });

  it('周版本 SemVer（26.48.1 / 27.1.1）能抽到补零标题段落且不误匹配 26.48.10', () => {
    const weeklyChangelog = `# Changelog

## 26.48.10（同周第十版）

- 第十版

## 26.48.01（本周首版）

- 弹幕与缓存修复

## 27.01.01（新年首周）

- 跨年版本
`;
    expect(extractReleaseNotes(weeklyChangelog, '26.48.1')).toBe('- 弹幕与缓存修复\n');
    expect(extractReleaseNotes(weeklyChangelog, '27.1.1')).toBe('- 跨年版本\n');
    expect(extractReleaseNotes(weeklyChangelog, '26.48.10')).toBe('- 第十版\n');
  });
});

describe('周版本号规则计算（YY.WW.NN / YY.W.N）', () => {
  it('从 1.7.0 迁入当前周，且同周自增、跨周重置', () => {
    const nov29 = new Date('2026-11-29T12:00:00+08:00');
    expect(computeNextWeeklyVersion('1.7.0', nov29)).toEqual({
      semver: '26.48.1',
      display: '26.48.01',
    });
    expect(computeNextWeeklyVersion('26.48.1', nov29)).toEqual({
      semver: '26.48.2',
      display: '26.48.02',
    });
    expect(computeNextWeeklyVersion('26.48.09', nov29)).toEqual({
      semver: '26.48.10',
      display: '26.48.10',
    });

    const nextMonday = new Date('2026-11-30T09:00:00+08:00');
    expect(computeNextWeeklyVersion('26.48.2', nextMonday)).toEqual({
      semver: '26.49.1',
      display: '26.49.01',
    });
  });

  it('新年第一周正确计算并补零', () => {
    const jan4 = new Date('2027-01-04T10:00:00+08:00');
    expect(computeNextWeeklyVersion('26.53.3', jan4)).toEqual({
      semver: '27.1.1',
      display: '27.01.01',
    });
    expect(formatDisplayVersion('27.1.1')).toBe('27.01.01');
    expect(formatDisplayVersion('0.0.0-test')).toBe('0.0.0-test');
  });
});

function writeMachOMock(filePath: string, magicBE = 0xcffaedfe) {
  const buf = Buffer.alloc(16);
  buf.writeUInt32BE(magicBE, 0);
  writeFileSync(filePath, buf);
}

describe('macOS ad-hoc 签名钩子', () => {
  it('准确识别 thin/fat Mach-O 魔数并排除 PNG、文本、短缓冲与 Java class', () => {
    for (const magic of [0xcffaedfe, 0xfeedfacf, 0xcefaedfe, 0xfeedface]) {
      const thin = Buffer.alloc(8);
      thin.writeUInt32BE(magic, 0);
      expect(isMachOHeader(thin)).toBe(true);
    }

    const fat = Buffer.alloc(8);
    fat.writeUInt32BE(0xcafebabe, 0);
    fat.writeUInt32BE(2, 4);
    expect(isMachOHeader(fat)).toBe(true);

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(isMachOHeader(png)).toBe(false);
    expect(isMachOHeader(Buffer.from('hello world'))).toBe(false);
    expect(isMachOHeader(Buffer.from([0xcf, 0xfa, 0xed]))).toBe(false);

    const javaClass = Buffer.alloc(8);
    javaClass.writeUInt32BE(0xcafebabe, 0);
    javaClass.writeUInt32BE(0x00000034, 4);
    expect(isMachOHeader(javaClass)).toBe(false);
  });

  it('按由内而外顺序收集 Mach-O 与子包且跳过软链接和普通文件', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'qy-adhoc-sign-'));
    try {
      const appPath = join(tmpRoot, 'QY Player.app');
      const mainBin = join(appPath, 'Contents', 'MacOS', 'QY Player');
      const fwDir = join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework');
      const fwBin = join(fwDir, 'Versions', 'A', 'Electron Framework');
      const fwLib = join(fwDir, 'Versions', 'A', 'Libraries', 'libffmpeg.dylib');
      const fwCurrentLink = join(fwDir, 'Versions', 'Current');
      const helperApp = join(appPath, 'Contents', 'Frameworks', 'QY Player Helper.app');
      const helperBin = join(helperApp, 'Contents', 'MacOS', 'QY Player Helper');
      const sqliteNode = join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'better_sqlite3.node');
      const mpvBin = join(appPath, 'Contents', 'Resources', 'mpv', 'mpv');
      const mpvLib = join(appPath, 'Contents', 'Resources', 'mpv', 'lib', 'libmpv.dylib');
      const readme = join(appPath, 'Contents', 'Resources', 'readme.txt');

      mkdirSync(join(appPath, 'Contents', 'MacOS'), { recursive: true });
      mkdirSync(join(fwDir, 'Versions', 'A', 'Libraries'), { recursive: true });
      mkdirSync(join(helperApp, 'Contents', 'MacOS'), { recursive: true });
      mkdirSync(join(appPath, 'Contents', 'Resources', 'app.asar.unpacked'), { recursive: true });
      mkdirSync(join(appPath, 'Contents', 'Resources', 'mpv', 'lib'), { recursive: true });

      writeMachOMock(mainBin);
      writeMachOMock(fwBin);
      writeMachOMock(fwLib);
      symlinkSync('A', fwCurrentLink);
      writeMachOMock(helperBin);
      writeMachOMock(sqliteNode);
      writeMachOMock(mpvBin);
      writeMachOMock(mpvLib);
      writeFileSync(readme, 'not a binary');

      const targets = collectSignTargets(appPath);

      expect(targets).not.toContain(readme);
      expect(targets).not.toContain(fwCurrentLink);
      expect(targets).toContain(sqliteNode);
      expect(targets).toContain(mpvBin);
      expect(targets).toContain(mpvLib);
      expect(targets.indexOf(fwLib)).toBeLessThan(targets.indexOf(fwDir));
      expect(targets.indexOf(helperBin)).toBeLessThan(targets.indexOf(helperApp));
      expect(targets[targets.length - 1]).toBe(appPath);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('非 darwin 平台或设置跳过环境变量时安静返回', async () => {
    await expect(afterPack({ electronPlatformName: 'linux' })).resolves.toBeUndefined();

    const prev = process.env.QY_SKIP_MAC_ADHOC_SIGN;
    process.env.QY_SKIP_MAC_ADHOC_SIGN = '1';
    try {
      await expect(afterPack({ electronPlatformName: 'darwin' })).resolves.toBeUndefined();
    } finally {
      if (prev === undefined) {
        delete process.env.QY_SKIP_MAC_ADHOC_SIGN;
      } else {
        process.env.QY_SKIP_MAC_ADHOC_SIGN = prev;
      }
    }
  });
});
