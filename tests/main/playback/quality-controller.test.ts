import { describe, it, expect, vi } from 'vitest';
import {
  buildQualityUoscMenu,
  shouldAutoFallbackToTranscode,
  switchVideoQualitySession,
  type ActiveVideoSession,
} from '../../../src/main/modules/playback-state/quality-controller';
import { QUALITY_PRESETS, getQualityPreset } from '../../../src/shared/quality-presets';
import { JellyfinClient } from '../../../src/main/modules/online-connector/jellyfin-client';

describe('QYP4-009: 6-tier quality presets, mid-stream switching & direct fallback', () => {
  it('defines all 6 quality tiers and passes MaxStreamingBitrate into JellyfinClient transcode URLs', () => {
    expect(QUALITY_PRESETS.map((p) => p.id)).toEqual([
      'direct',
      '1080p-10m',
      '1080p-6m',
      '720p-4m',
      '720p-2m',
      '480p-1m',
    ]);
    expect(getQualityPreset('720p_4m').maxBitrate).toBe(4_000_000);

    const client = new JellyfinClient('http://nas:8096', 'tok', 'u1');
    const url = client.getStreamingUrl('item-1', 'ms-1', 'transcode', 'ps-99', 4_000_000);
    expect(url).toContain('MaxStreamingBitrate=4000000');
    expect(url).toContain('PlaySessionId=ps-99');
  });

  it('releases old PlaySessionId and reloads at exact currentTime when switching quality', async () => {
    const session: ActiveVideoSession = {
      mediaType: 'jellyfin',
      mediaId: 'movie-1',
      serverId: 1,
      mediaSourceId: 'ms-1',
      playSessionId: 'old-ps-1',
      qualityPreset: '1080p-10m',
      mediaContext: { mediaType: 'jellyfin', mediaId: 'movie-1', title: '测试影片' },
      fallbackTried: false,
      switching: false,
    };

    const callOrder: string[] = [];
    const nextPreset = await switchVideoQualitySession(session, '720p-4m', {
      getCurrentTime: async () => 1234.8,
      stopRemoteSession: async (cur, pos) => {
        callOrder.push(`stop:${cur.playSessionId}@${pos}`);
      },
      resolveNewStream: async (_cur, target) => {
        callOrder.push(`resolve:${target}`);
        return {
          url: 'http://nas:8096/Videos/movie-1/master.m3u8?MaxStreamingBitrate=4000000',
          playSessionId: 'new-ps-2',
          mediaSourceId: 'ms-1',
        };
      },
      reloadAtPosition: async (url, pos) => {
        callOrder.push(`load:${pos}:${url}`);
      },
      showOsd: async (msg) => {
        callOrder.push(`osd:${msg}`);
      },
    });

    expect(nextPreset).toBe('720p-4m');
    expect(session.playSessionId).toBe('new-ps-2');
    expect(session.qualityPreset).toBe('720p-4m');
    expect(callOrder[0]).toBe('stop:old-ps-1@1234');
    expect(callOrder[1]).toBe('resolve:720p-4m');
    expect(callOrder[2]).toContain('load:1234:');
    expect(callOrder[3]).toContain('720P');
  });

  it('triggers single-shot auto-fallback on direct stream end-file error and builds uosc menu', async () => {
    const session: ActiveVideoSession = {
      mediaType: 'emby',
      mediaId: 'ep-1',
      serverId: 2,
      mediaSourceId: 'ms-9',
      playSessionId: 'ps-direct',
      qualityPreset: 'direct',
      mediaContext: { mediaType: 'emby', mediaId: 'ep-1' },
      fallbackTried: false,
      switching: false,
    };

    expect(shouldAutoFallbackToTranscode(session, { reason: 'error' })).toBe(true);
    expect(shouldAutoFallbackToTranscode(session, { reason: 'eof' })).toBe(false);

    await switchVideoQualitySession(
      session,
      '1080p-6m',
      {
        getCurrentTime: async () => 5,
        stopRemoteSession: vi.fn(async () => undefined),
        resolveNewStream: async () => ({
          url: 'http://emby:8096/master.m3u8',
          playSessionId: 'ps-fb',
        }),
        reloadAtPosition: vi.fn(async () => undefined),
        showOsd: vi.fn(async () => undefined),
      },
      { isFallback: true }
    );

    expect(session.fallbackTried).toBe(true);
    expect(shouldAutoFallbackToTranscode(session, { reason: 'error' })).toBe(false);

    const menu = buildQualityUoscMenu(session.qualityPreset);
    const items = menu.items as Array<{ active?: boolean; hint?: string }>;
    expect(items).toHaveLength(6);
    expect(items.find((i) => i.active)?.hint).toBe('当前');
  });
});
