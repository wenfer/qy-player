/**
 * 界面服务器地址脱敏辅助（QYP4-011）：
 * 当 `security.maskServerUrl` 开启时，将 UI 展示用的服务器/WebDAV 地址主域名与 IP
 * 掩码替换为 `***`（保留协议与端口，便于区分实例而不泄露内网拓扑或公网域名）。
 */
export function maskServerAddress(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '***';
  try {
    const parsed = new URL(trimmed);
    const portSuffix = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//***${portSuffix}`;
  } catch {
    return '***';
  }
}
