#!/usr/bin/env node
/**
 * 多产品通用 Ed25519 密钥生成与离线授权凭证签发 CLI。
 *
 * 协议与 src/main/modules/license/verifier.ts 100% 对齐：
 *   lic1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) {
      opts[key] = true;
    } else {
      opts[key] = next;
      i += 1;
    }
  }
  return { command, opts };
}

function normalizeMid(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const stripped = raw
    .trim()
    .toUpperCase()
    .replace(/^MID-?/, '')
    .replace(/[^A-F0-9]/g, '');
  if (!/^[A-F0-9]{16}$/.test(stripped)) {
    throw new Error(`机器码格式无效: ${raw}（应为 MID-XXXX-XXXX-XXXX-XXXX 或 16 位 hex）`);
  }
  return stripped.toLowerCase();
}

function printUsage() {
  console.log(`用法:
  node scripts/license-keygen.mjs gen-keys [--out-dir <dir>]
  node scripts/license-keygen.mjs issue --priv <private.pem> [--pid qy-player] [--plan pro] [--features a,b] [--mid <MID-...>] [--days <N>] [--key-hint <hint>] [--lid <id>] [--max-devices 6] [--out <file.lic>]
  node scripts/license-keygen.mjs verify --pub <public.pem> --token <lic1...> [--pid qy-player]`);
}

function cmdGenKeys(opts) {
  const outDir = resolve(typeof opts['out-dir'] === 'string' ? opts['out-dir'] : '.');
  mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const privPath = resolve(outDir, 'license-private.pem');
  const pubPath = resolve(outDir, 'license-public.pem');
  writeFileSync(privPath, privateKey, { encoding: 'utf8', mode: 0o600 });
  writeFileSync(pubPath, publicKey, { encoding: 'utf8' });
  console.log(`已生成 Ed25519 密钥对：
  私钥: ${privPath}  (请按产品妥善保管，切勿提交到代码仓库！)
  公钥: ${pubPath}  (配置到对应客户端或 QY_LICENSE_PUBLIC_KEY)`);
}

function cmdIssue(opts) {
  if (typeof opts.priv !== 'string') {
    throw new Error('缺少 --priv <private.pem> 参数');
  }
  const privPem = readFileSync(resolve(opts.priv), 'utf8');
  const privKey = createPrivateKey(privPem);

  const pid = typeof opts.pid === 'string' && opts.pid.trim() ? opts.pid.trim() : 'qy-player';
  const plan = typeof opts.plan === 'string' && opts.plan.trim() ? opts.plan.trim() : 'pro';
  const features =
    typeof opts.features === 'string' && opts.features.trim()
      ? opts.features
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

  const mid = typeof opts.mid === 'string' ? normalizeMid(opts.mid) : '';
  if (!mid) {
    console.warn('[警告] 未指定 --mid，将签发不绑机的通用测试授权码，切勿直接用于正式商业发码！');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  let exp = null;
  if (opts.days !== undefined) {
    const days = Number(opts.days);
    if (!Number.isFinite(days) || days <= 0) {
      throw new Error(`--days 参数无效: ${opts.days}`);
    }
    exp = nowSec + Math.round(days * 86400);
  }

  const maxDevices = opts['max-devices'] !== undefined ? Number(opts['max-devices']) : 6;
  if (!Number.isInteger(maxDevices) || maxDevices <= 0) {
    throw new Error(`--max-devices 参数无效: ${opts['max-devices']}`);
  }

  const lid =
    typeof opts.lid === 'string' && opts.lid.trim()
      ? opts.lid.trim()
      : `lic_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const keyHint =
    typeof opts['key-hint'] === 'string' && opts['key-hint'].trim()
      ? opts['key-hint'].trim()
      : 'OFFLINE-PRO';

  const payload = {
    v: 1,
    pid,
    lid,
    keyHint,
    plan,
    ...(features && features.length > 0 ? { features } : {}),
    mid,
    iat: nowSec,
    exp,
    maxDevices,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `lic1.${payloadB64}`;
  const signatureB64 = sign(null, Buffer.from(signingInput, 'utf8'), privKey).toString('base64url');
  const token = `${signingInput}.${signatureB64}`;

  if (typeof opts.out === 'string' && opts.out.trim()) {
    const outPath = resolve(opts.out.trim());
    writeFileSync(outPath, `${token}\n`, 'utf8');
    console.log(`已写出离线授权文件: ${outPath}`);
  } else {
    console.log(token);
  }
}

function cmdVerify(opts) {
  if (typeof opts.pub !== 'string' || typeof opts.token !== 'string') {
    throw new Error('缺少 --pub <public.pem> 或 --token <lic1...> 参数');
  }
  const pubPem = readFileSync(resolve(opts.pub), 'utf8');
  const pubKey = createPublicKey(pubPem);
  const compact = opts.token.replace(/\s+/g, '');
  const parts = compact.split('.');
  if (parts.length !== 3 || parts[0] !== 'lic1') {
    throw new Error('授权凭证格式错误');
  }
  const signingInput = `${parts[0]}.${parts[1]}`;
  const sig = Buffer.from(parts[2], 'base64url');
  const ok = verify(null, Buffer.from(signingInput, 'utf8'), pubKey, sig);
  if (!ok) {
    throw new Error('Ed25519 签名验证失败');
  }
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (typeof opts.pid === 'string' && opts.pid.trim() && payload.pid !== opts.pid.trim()) {
    throw new Error(`产品标识不匹配: 期望 ${opts.pid.trim()}，实际 ${payload.pid}`);
  }
  console.log(JSON.stringify({ valid: true, payload }, null, 2));
}

try {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (command === 'gen-keys') cmdGenKeys(opts);
  else if (command === 'issue') cmdIssue(opts);
  else if (command === 'verify') cmdVerify(opts);
  else {
    printUsage();
    process.exit(command ? 1 : 0);
  }
} catch (err) {
  console.error('[license-keygen] 错误:', err instanceof Error ? err.message : err);
  process.exit(1);
}
