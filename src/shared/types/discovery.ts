export interface DetectedServerInfo {
  serverType: 'jellyfin' | 'emby';
  serverName: string;
  normalizedUrl: string;
  version?: string;
  serverId?: string;
}

export interface LanDiscoveredServer {
  id: string;
  name: string;
  url: string;
  serverType: 'jellyfin' | 'emby' | 'openlist';
  version?: string;
  source: 'udp' | 'probe';
}

export interface SourcePingResult {
  key: string;
  ok: boolean;
  rttMs: number | null;
  status: 'online' | 'offline';
}
