#!/usr/bin/env node
/**
 * 按「年两位.周两位.自增两位」规则计算并写入下一次发版版本号：
 * - 底层 package.json / package-lock.json 写入无前导零的 SemVer 兼容值（YY.W.N，如 26.48.1）
 * - 应用内展示与 CHANGELOG 使用两位补零格式（YY.WW.NN，如 26.48.01）
 *
 * 用法：
 *   node scripts/bump-version.mjs            # 计算并写入 package.json + package-lock.json
 *   node scripts/bump-version.mjs --dry-run  # 仅打印，不修改文件
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEEKLY_VERSION_RE = /^(\d{2})\.(\d{1,2})\.(\d{1,2})$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function parseWeeklyVersion(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(WEEKLY_VERSION_RE);
  if (!match) return null;
  const year2 = Number(match[1]);
  const week = Number(match[2]);
  const seq = Number(match[3]);
  if (year2 < 20 || week < 1 || week > 53 || seq < 1 || seq > 99) {
    return null;
  }
  return { year2, week, seq };
}

export function formatDisplayVersion(raw) {
  const parsed = parseWeeklyVersion(raw);
  if (!parsed) return raw;
  return `${pad2(parsed.year2)}.${pad2(parsed.week)}.${pad2(parsed.seq)}`;
}

export function getIsoYearWeek(date = new Date()) {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return {
    year2: utc.getUTCFullYear() % 100,
    week,
  };
}

export function computeNextWeeklyVersion(currentVersion, now = new Date()) {
  const { year2, week } = getIsoYearWeek(now);
  const parsed = parseWeeklyVersion(currentVersion);
  const seq = parsed && parsed.year2 === year2 && parsed.week === week ? parsed.seq + 1 : 1;
  if (seq > 99) {
    throw new Error(`同一周内自增编号已超过 99 上限（${year2}.${week}.${seq}）`);
  }
  return {
    semver: `${year2}.${week}.${seq}`,
    display: `${pad2(year2)}.${pad2(week)}.${pad2(seq)}`,
  };
}

function updateJsonVersion(filePath, newVersion, updateLockRoot = false) {
  const raw = readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw);
  parsed.version = newVersion;
  if (updateLockRoot && parsed.packages && parsed.packages['']) {
    parsed.packages[''].version = newVersion;
  }
  writeFileSync(filePath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const pkgPath = resolve(rootDir, 'package.json');
  const lockPath = resolve(rootDir, 'package-lock.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const next = computeNextWeeklyVersion(pkg.version);

  if (!dryRun) {
    updateJsonVersion(pkgPath, next.semver, false);
    updateJsonVersion(lockPath, next.semver, true);
  }

  process.stdout.write(
    `当前版本: ${pkg.version}\n` +
      `下一版本 (SemVer / Tag): ${next.semver} (v${next.semver})\n` +
      `下一版本 (展示 / CHANGELOG): ${next.display}\n` +
      `建议标签命令: git tag -a v${next.semver} -m "Release ${next.display} (v${next.semver})"\n`
  );
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv);
}
