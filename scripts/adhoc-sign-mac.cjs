'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BUNDLE_EXTS = new Set(['.framework', '.app', '.xpc', '.appex', '.plugin', '.bundle']);

const THIN_MACH_O_MAGICS = new Set([
  0xfeedface, // MH_MAGIC
  0xcefaedfe, // MH_CIGAM
  0xfeedfacf, // MH_MAGIC_64
  0xcffaedfe, // MH_CIGAM_64
]);

/**
 * Determine whether a file header buffer starts with a Mach-O or Fat/Universal binary magic.
 */
function isMachOHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return false;
  }
  const magic = buf.readUInt32BE(0);
  if (THIN_MACH_O_MAGICS.has(magic)) {
    return true;
  }
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    if (buf.length < 8) return false;
    const nfat = buf.readUInt32BE(4);
    return nfat >= 1 && nfat <= 32;
  }
  if (magic === 0xbebafeca || magic === 0xbfbafeca) {
    if (buf.length < 8) return false;
    const nfat = buf.readUInt32LE(4);
    return nfat >= 1 && nfat <= 32;
  }
  return false;
}

function isMachOFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    return isMachOHeader(buf.subarray(0, bytesRead));
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/**
 * Collect all Mach-O binaries and nested bundles inside an .app in inside-out signing order,
 * with the outer app bundle placed last.
 */
function collectSignTargets(appPath) {
  const resolvedRoot = path.resolve(appPath);
  const collected = [];

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '_CodeSignature') {
          continue;
        }
        walk(fullPath);
        if (BUNDLE_EXTS.has(path.extname(entry.name).toLowerCase())) {
          const depth = path.relative(resolvedRoot, fullPath).split(path.sep).filter(Boolean).length;
          collected.push({ targetPath: fullPath, depth, isBundle: true });
        }
      } else if (entry.isFile() && isMachOFile(fullPath)) {
        const depth = path.relative(resolvedRoot, fullPath).split(path.sep).filter(Boolean).length;
        collected.push({ targetPath: fullPath, depth, isBundle: false });
      }
    }
  }

  walk(resolvedRoot);

  collected.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth;
    if (a.isBundle !== b.isBundle) return Number(a.isBundle) - Number(b.isBundle);
    return a.targetPath.localeCompare(b.targetPath);
  });

  return [...collected.map((item) => item.targetPath), resolvedRoot];
}

function defaultRunner(cmd, args) {
  try {
    return execFileSync(cmd, args, { stdio: 'pipe', encoding: 'utf8' });
  } catch (err) {
    const detail = String(err.stderr || err.stdout || err.message || err).trim();
    const target = args[args.length - 1] || '';
    throw new Error(`[adhoc-sign-mac] ${cmd} ${args.join(' ')} failed (${target}): ${detail}`);
  }
}

/**
 * Strip extended attributes, ad-hoc sign an .app bundle inside-out, and verify strictly.
 */
function adhocSignAppBundle(appPath, options = {}) {
  const runner = options.runner || defaultRunner;
  const resolvedApp = path.resolve(appPath);

  runner('xattr', ['-cr', resolvedApp]);

  const targets = collectSignTargets(resolvedApp);
  for (const target of targets) {
    runner('codesign', ['--force', '--sign', '-', '--timestamp=none', target]);
  }

  runner('codesign', ['--verify', '--deep', '--strict', '--verbose=2', resolvedApp]);

  return { appPath: resolvedApp, signedCount: targets.length };
}

/**
 * electron-builder afterPack hook: performs whole-bundle ad-hoc signing for macOS builds.
 */
async function afterPack(context) {
  if (!context || context.electronPlatformName !== 'darwin') {
    return;
  }
  if (process.env.QY_SKIP_MAC_ADHOC_SIGN === '1') {
    console.log('[adhoc-sign-mac] 检测到 QY_SKIP_MAC_ADHOC_SIGN=1，跳过 macOS ad-hoc 签名');
    return;
  }
  if (process.platform !== 'darwin') {
    console.log('[adhoc-sign-mac] 非 macOS 宿主环境，跳过 macOS ad-hoc 签名（codesign 不可用）');
    return;
  }

  const productFilename = context.packager && context.packager.appInfo && context.packager.appInfo.productFilename;
  if (!productFilename) {
    throw new Error('[adhoc-sign-mac] 无法从 packager.appInfo 获取 productFilename');
  }
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[adhoc-sign-mac] 未找到待签名应用包：${appPath}`);
  }

  const { signedCount } = adhocSignAppBundle(appPath);
  console.log(`[adhoc-sign-mac] ad-hoc 签名并校验通过：${path.basename(appPath)}（共 ${signedCount} 项）`);
}

module.exports = {
  afterPack,
  default: afterPack,
  isMachOHeader,
  collectSignTargets,
  adhocSignAppBundle,
};
