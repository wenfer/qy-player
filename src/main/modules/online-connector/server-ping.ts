import axios from 'axios';
import type Database from 'better-sqlite3';
import { createHttpsAgentPair, pickHttpsAgent, resolveAxiosProxy } from '../security/net-guard';
import type { SourcePingResult } from '../../../shared/types/discovery';

const pingHttpsAgents = createHttpsAgentPair({ keepAlive: false });

export interface PingTarget {
  key: string;
  url: string;
}

export async function measureHttpRtt(
  key: string,
  url: string,
  options: { timeoutMs?: number; requestFn?: (targetUrl: string, timeoutMs: number) => Promise<boolean> } = {}
): Promise<SourcePingResult> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const started = performance.now();
  try {
    if (options.requestFn) {
      const ok = await options.requestFn(url, timeoutMs);
      const rttMs = Math.max(1, Math.round(performance.now() - started));
      return ok
        ? { key, ok: true, rttMs, status: 'online' }
        : { key, ok: false, rttMs: null, status: 'offline' };
    }
    const res = await axios.get(url, {
      timeout: timeoutMs,
      maxRedirects: 2,
      httpsAgent: pickHttpsAgent(url, pingHttpsAgents),
      proxy: resolveAxiosProxy(url),
      validateStatus: (status) => status >= 200 && status < 500,
    });
    const rttMs = Math.max(1, Math.round(performance.now() - started));
    if (res.status >= 200 && res.status < 500) {
      return { key, ok: true, rttMs, status: 'online' };
    }
    return { key, ok: false, rttMs: null, status: 'offline' };
  } catch {
    return { key, ok: false, rttMs: null, status: 'offline' };
  }
}

export async function pingTargets(
  targets: PingTarget[],
  options: { timeoutMs?: number; concurrency?: number; requestFn?: (targetUrl: string, timeoutMs: number) => Promise<boolean> } = {}
): Promise<Record<string, SourcePingResult>> {
  const out: Record<string, SourcePingResult> = {};
  if (targets.length === 0) return out;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, targets.length));
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < targets.length) {
      const item = targets[cursor++];
      if (!item) break;
      out[item.key] = await measureHttpRtt(item.key, item.url, options);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 并发测量当前全部启用中的在线服务器与远程媒体源 RTT。
 * 返回不透明 key 映射（`server-<id>` / `source-<id>`），不向渲染层暴露凭据。
 */
export async function pingActiveSources(
  db: Database.Database,
  options: { timeoutMs?: number; concurrency?: number; requestFn?: (targetUrl: string, timeoutMs: number) => Promise<boolean> } = {}
): Promise<Record<string, SourcePingResult>> {
  const servers = db
    .prepare('SELECT id, type, base_url FROM servers WHERE is_active = 1')
    .all() as Array<{ id: number; type: string; base_url: string }>;
  const remoteSources = db
    .prepare("SELECT id, root FROM library_sources WHERE enabled = 1 AND kind IN ('webdav', 'openlist')")
    .all() as Array<{ id: number; root: string }>;

  const targets: PingTarget[] = [];
  for (const s of servers) {
    const base = s.base_url.replace(/\/+$/, '');
    const probePath = s.type === 'emby' ? `${base}/emby/System/Info/Public` : `${base}/System/Info/Public`;
    targets.push({ key: `server-${s.id}`, url: probePath });
  }
  for (const src of remoteSources) {
    if (src.root && /^https?:\/\//i.test(src.root)) {
      targets.push({ key: `source-${src.id}`, url: src.root });
    }
  }
  return pingTargets(targets, options);
}
