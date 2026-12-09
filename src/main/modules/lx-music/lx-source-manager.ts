import http from 'node:http';
import https from 'node:https';
import type { Database } from 'better-sqlite3';
import { LXSandbox, type LXMusicUrlResult } from './lx-sandbox';
import { DEFAULT_LX_SOURCE_SCRIPT } from './default-source';
import { resolveSafePublicTarget } from '../security/net-guard';
import type { LXQuality, LXSourceStatus, OnlineMusicItem } from '../../../shared/types/lx-music';

const MAX_SCRIPT_REDIRECTS = 5;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;

export interface LXSourceManagerDeps {
  db: Database;
}

export class LXSourceManager {
  private db: Database;
  private currentSandbox: LXSandbox | null = null;
  private currentScript = '';
  private currentUrl = '';
  private enabled = false;
  private lastError: string | null = null;

  constructor(deps: LXSourceManagerDeps) {
    this.db = deps.db;
  }

  public async init(): Promise<void> {
    try {
      const enabledRow = this.db.prepare('SELECT value FROM app_config WHERE key = ?').get('lx_music.enabled') as { value: string } | undefined;
      this.enabled = enabledRow ? enabledRow.value === 'true' || enabledRow.value === '1' : false;

      const urlRow = this.db.prepare('SELECT value FROM app_config WHERE key = ?').get('lx_music.sourceUrl') as { value: string } | undefined;
      this.currentUrl = urlRow?.value || '';

      if (!this.enabled) {
        return;
      }

      await this.ensureSandboxLoaded();
    } catch (e) {
      console.error('[LXSourceManager] 初始化失败:', e);
      this.lastError = e instanceof Error ? e.message : String(e);
    }
  }

  private async ensureSandboxLoaded(): Promise<void> {
    try {
      const urlRow = this.db.prepare('SELECT value FROM app_config WHERE key = ?').get('lx_music.sourceUrl') as { value: string } | undefined;
      const scriptRow = this.db.prepare('SELECT value FROM app_config WHERE key = ?').get('lx_music.customScript') as { value: string } | undefined;

      this.currentUrl = urlRow?.value || '';
      let scriptToRun = scriptRow?.value;

      if (!scriptToRun && this.currentUrl) {
        try {
          scriptToRun = await this.fetchScriptFromUrl(this.currentUrl);
          this.saveScriptToDb(scriptToRun);
        } catch (err) {
          console.error('[LXSourceManager] 从 URL 加载音源失败:', err);
        }
      }

      // 仅在库中完全没有持久化脚本时回退到内置默认脚本（本地导入脚本 currentUrl 为空也应保留）
      if (!scriptToRun) {
        scriptToRun = DEFAULT_LX_SOURCE_SCRIPT;
      }

      await this.applyScript(scriptToRun, this.currentUrl);
    } catch (e) {
      console.error('[LXSourceManager] 沙箱初始化失败，使用默认音源:', e);
      try {
        await this.applyScript(DEFAULT_LX_SOURCE_SCRIPT, '');
      } catch (fallbackErr) {
        this.lastError = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      }
    }
  }

  private async fetchScriptFromUrl(urlStr: string, redirectCount = 0): Promise<string> {
    if (redirectCount > MAX_SCRIPT_REDIRECTS) {
      throw new Error('下载音源跳转次数过多');
    }
    const { url: parsed, pinnedAddress, pinnedFamily } = await resolveSafePublicTarget(urlStr);
    return new Promise((resolve, reject) => {
      const lib = parsed.protocol === 'https:' ? https : http;
      const req = lib.get(
        parsed,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) QYPlayer/1.5.5',
          },
          timeout: 10000,
          ...(pinnedAddress
            ? {
                lookup: (_hostname, _opts, cb) => {
                  cb(null, pinnedAddress, pinnedFamily ?? 4);
                },
              }
            : {}),
        },
        (res) => {
          if (
            res.statusCode &&
            [301, 302, 303, 307, 308].includes(res.statusCode) &&
            res.headers.location
          ) {
            res.resume();
            let nextUrl: string;
            try {
              nextUrl = new URL(res.headers.location, parsed).toString();
            } catch {
              reject(new Error('下载音源跳转地址无效'));
              return;
            }
            this.fetchScriptFromUrl(nextUrl, redirectCount + 1).then(resolve, reject);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`下载音源失败，状态码: ${res.statusCode}`));
            return;
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (c: Buffer) => {
            bytes += c.length;
            if (bytes > MAX_SCRIPT_BYTES) {
              req.destroy(new Error('音源脚本超过 2MB 上限'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('下载音源超时')));
    });
  }

  private saveScriptToDb(script: string): void {
    this.db.prepare(
      `INSERT INTO app_config (key, value, updated_at) VALUES ('lx_music.customScript', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`
    ).run(script);
  }

  private saveUrlToDb(url: string): void {
    this.db.prepare(
      `INSERT INTO app_config (key, value, updated_at) VALUES ('lx_music.sourceUrl', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`
    ).run(url);
  }

  private saveEnabledToDb(enabled: boolean): void {
    this.db.prepare(
      `INSERT INTO app_config (key, value, updated_at) VALUES ('lx_music.enabled', ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`
    ).run(enabled ? 'true' : 'false');
  }

  public async applyScript(code: string, url = ''): Promise<LXSourceStatus> {
    const sandbox = new LXSandbox();
    try {
      await sandbox.run(code);
      if (this.currentSandbox) {
        this.currentSandbox.destroy();
      }
      this.currentSandbox = sandbox;
      this.currentScript = code;
      this.currentUrl = url;
      this.lastError = null;

      // 持久化
      this.saveScriptToDb(code);
      this.saveUrlToDb(url);

      return this.getStatus();
    } catch (err) {
      sandbox.destroy();
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      throw new Error(`音源加载失败: ${message}`);
    }
  }

  public async loadSource(urlOrScript: string, isUrl: boolean): Promise<LXSourceStatus> {
    let scriptContent = urlOrScript;
    let url = '';
    if (isUrl) {
      url = urlOrScript.trim();
      scriptContent = await this.fetchScriptFromUrl(url);
    }
    return await this.applyScript(scriptContent, url);
  }

  public async resetToDefault(): Promise<LXSourceStatus> {
    return await this.applyScript(DEFAULT_LX_SOURCE_SCRIPT, '');
  }

  public async setEnabled(enabled: boolean): Promise<LXSourceStatus> {
    this.enabled = enabled;
    this.saveEnabledToDb(enabled);
    if (enabled) {
      if (!this.currentSandbox?.inited) {
        await this.ensureSandboxLoaded();
      }
    } else {
      this.destroy();
      this.lastError = null;
    }
    return this.getStatus();
  }

  public getStatus(): LXSourceStatus {
    return {
      enabled: this.enabled,
      inited: this.currentSandbox?.inited ?? false,
      url: this.currentUrl,
      metadata: this.currentSandbox?.metadata,
      sources: this.currentSandbox?.sources ?? undefined,
      error: this.lastError ?? undefined,
    };
  }

  public getCurrentScript(): string {
    return this.currentScript;
  }

  public async getMusicUrl(
    source: string,
    musicInfo: OnlineMusicItem | Record<string, unknown>,
    quality: LXQuality = '128k'
  ): Promise<LXMusicUrlResult> {
    if (!this.enabled) {
      throw new Error('自定义音源已停用');
    }
    if (!this.currentSandbox || !this.currentSandbox.inited) {
      throw new Error('自定义音源尚未初始化成功');
    }

    const sources = this.currentSandbox.sources;
    if (sources && Object.keys(sources).length > 0 && !sources[source]) {
      throw new Error(`当前音源不支持 ${source} 平台，请在设置中切换音源或更换平台`);
    }

    const order: LXQuality[] = ['flac24bit', 'flac', '320k', '128k'];
    const startIdx = Math.max(0, order.indexOf(quality));
    const downLadder = order.slice(startIdx);
    const declared = sources?.[source]?.qualitys;
    const candidates =
      Array.isArray(declared) && declared.length > 0
        ? downLadder.filter((q) => declared.includes(q))
        : downLadder;
    const tryQualities: LXQuality[] = candidates.length > 0 ? candidates : [quality];

    let lastErr: unknown = null;
    for (const q of tryQualities) {
      try {
        return await this.currentSandbox.getMusicUrl(source, musicInfo, q);
      } catch (e) {
        lastErr = e;
      }
    }

    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr || '');
    throw new Error(!msg || msg === 'Error' ? '获取在线播放链接失败，请尝试切换音源' : msg);
  }

  public destroy(): void {
    if (this.currentSandbox) {
      this.currentSandbox.destroy();
      this.currentSandbox = null;
    }
  }
}
