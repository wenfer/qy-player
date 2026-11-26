import { QUALITY_PRESETS, getQualityPreset, type QualityPresetId } from '../../../shared/quality-presets';
import type { MediaContext } from '../../../shared/types';

export interface ActiveVideoSession {
  mediaType: string;
  mediaId: string;
  serverId?: number;
  mediaSourceId?: string;
  playSessionId: string | null;
  qualityPreset: QualityPresetId;
  mediaContext: MediaContext;
  fallbackTried: boolean;
  switching: boolean;
}

export interface QualitySwitchDeps {
  getCurrentTime: () => Promise<number>;
  stopRemoteSession: (session: ActiveVideoSession, positionSec: number) => Promise<void>;
  resolveNewStream: (session: ActiveVideoSession, targetPreset: QualityPresetId) => Promise<{
    url: string;
    httpHeaders?: string;
    playSessionId: string | null;
    mediaSourceId?: string;
  }>;
  reloadAtPosition: (
    url: string,
    positionSec: number,
    httpHeaders: string | undefined,
    session: ActiveVideoSession
  ) => Promise<void>;
  showOsd: (text: string) => Promise<void>;
}

export function buildQualityUoscMenu(activePreset: QualityPresetId): Record<string, unknown> {
  return {
    type: 'qy-quality',
    title: '画质 / 转码档位',
    items: QUALITY_PRESETS.map((preset) => ({
      title: preset.label,
      hint: preset.id === activePreset ? '当前' : preset.shortLabel,
      active: preset.id === activePreset,
      value: ['script-message', 'qy-set-quality', preset.id],
    })),
  };
}

export function shouldAutoFallbackToTranscode(
  session: ActiveVideoSession | null,
  event: { reason?: string }
): boolean {
  if (!session) return false;
  if (session.switching || session.fallbackTried) return false;
  if (session.qualityPreset !== 'direct') return false;
  if (event.reason !== 'error') return false;
  return session.mediaType === 'jellyfin' || session.mediaType === 'emby';
}

export async function switchVideoQualitySession(
  session: ActiveVideoSession,
  targetPresetId: string,
  deps: QualitySwitchDeps,
  options: { isFallback?: boolean } = {}
): Promise<QualityPresetId> {
  const preset = getQualityPreset(targetPresetId);
  if (session.switching) return session.qualityPreset;
  session.switching = true;
  try {
    const rawPos = await deps.getCurrentTime();
    const positionSec = Number.isFinite(rawPos) && rawPos > 0 ? Math.floor(rawPos) : 0;

    if (session.playSessionId) {
      await deps.stopRemoteSession(session, positionSec).catch(() => {});
    }

    const resolved = await deps.resolveNewStream(session, preset.id);
    session.qualityPreset = preset.id;
    session.playSessionId = resolved.playSessionId;
    if (resolved.mediaSourceId) session.mediaSourceId = resolved.mediaSourceId;
    session.mediaContext = {
      ...session.mediaContext,
      qualityPreset: preset.id,
      ...(resolved.mediaSourceId ? { mediaSourceId: resolved.mediaSourceId } : {}),
    };
    if (options.isFallback) session.fallbackTried = true;

    await deps.reloadAtPosition(resolved.url, positionSec, resolved.httpHeaders, session);
    await deps.showOsd(
      options.isFallback
        ? `直连流异常，已自动切换至 ${preset.shortLabel}`
        : `画质已切换: ${preset.label}`
    );
    return preset.id;
  } finally {
    session.switching = false;
  }
}
