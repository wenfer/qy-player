import type { WebContents } from 'electron';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 为 Electron BrowserWindow 的 WebContents 绑定最小导航与弹窗防护：
 * 禁止新开窗口与 webview 挂载，仅允许同源开发服务器或应用自身的入口 HTML 导航。
 * 注：为兼容 Debian 10 / Deepin 20.9（常禁用 userns），不强制开启 Chromium sandbox。
 */
export function hardenWebContents(wc: WebContents, rendererEntryPath: string): void {
  if (!wc) return;
  const expectedEntry = resolve(rendererEntryPath);
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  let devOrigin: string | null = null;
  if (devServerUrl) {
    try {
      devOrigin = new URL(devServerUrl).origin;
    } catch {
      devOrigin = null;
    }
  }

  wc.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  wc.on?.('will-attach-webview', (event) => {
    event.preventDefault();
  });
  wc.on?.('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (devOrigin && parsed.origin === devOrigin) return;
      if (parsed.protocol === 'file:' && resolve(fileURLToPath(parsed)) === expectedEntry) {
        return;
      }
    } catch {
      // 无效 URL 一律拦截
    }
    event.preventDefault();
  });
}
