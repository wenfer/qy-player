import { describe, expect, it } from 'vitest';
import {
  extractMediaVersionSpec,
  rankMediaVersions,
  selectBestMediaVersion,
} from '../../../src/main/modules/playback-state/version-selector';
import { resolvePlayback } from '../../../src/main/modules/player-core/playback-resolver';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createStorage } from '../../../src/main/modules/storage/db';
import {
  createSecretStore,
  createStreamHeaderCache,
  MEDIA_SERVER_NAMESPACE,
  type SecretCipher,
} from '../../../src/main/modules/security/secret-store';
import { createStreamRouteCache } from '../../../src/main/modules/security/stream-route-cache';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function testCipher(): SecretCipher {
  const xor = (b: Buffer): Buffer => {
    const out = Buffer.from(b);
    for (let i = 0; i < out.length; i += 1) out[i] ^= 0x5a;
    return out;
  };
  return {
    isEncryptionAvailable: () => true,
    encrypt: (plain) => xor(Buffer.from(plain, 'utf-8')),
    decrypt: (payload) => xor(Buffer.from(payload)).toString('utf-8'),
  };
}

describe('QYP4-001 version-selector', () => {
  const source4kHevc = {
    Id: 'ms-4k-hevc',
    Name: '4K HEVC HDR10 50M',
    Size: 28 * 1024 * 1024 * 1024,
    Bitrate: 50_000_000,
    Container: 'mkv',
    MediaStreams: [
      { Type: 'Video', Width: 3840, Height: 2160, Codec: 'hevc', VideoRangeType: 'HDR10', BitRate: 48_000_000 },
      { Type: 'Audio', Codec: 'truehd', Channels: 8 },
    ],
  };

  const source1080H264 = {
    Id: 'ms-1080-h264',
    Name: '1080P H264 10M',
    Size: 6 * 1024 * 1024 * 1024,
    Bitrate: 10_000_000,
    Container: 'mp4',
    MediaStreams: [
      { Type: 'Video', Width: 1920, Height: 1080, Codec: 'h264', VideoRangeType: 'SDR', BitRate: 9_800_000 },
      { Type: 'Audio', Codec: 'aac', Channels: 2 },
    ],
  };

  const source720H264 = {
    Id: 'ms-720-h264',
    Name: '720P H264 4M',
    Size: 2 * 1024 * 1024 * 1024,
    Bitrate: 4_000_000,
    Container: 'mp4',
    MediaStreams: [
      { Type: 'Video', Width: 1280, Height: 720, Codec: 'h264', VideoRangeType: 'SDR', BitRate: 3_800_000 },
      { Type: 'Audio', Codec: 'aac', Channels: 2 },
    ],
  };

  const sourceDvP5 = {
    Id: 'ms-dv-p5',
    Name: '4K DV Profile 5',
    Size: 25 * 1024 * 1024 * 1024,
    Bitrate: 40_000_000,
    MediaStreams: [
      { Type: 'Video', Width: 3840, Height: 2160, Codec: 'hevc', VideoRange: 'DolbyVision', ExtendedVideoType: 'DolbyVision' },
    ],
  };

  it('extracts MediaVersionSpec accurately', () => {
    const spec = extractMediaVersionSpec(source4kHevc);
    expect(spec.resolutionLabel).toBe('4K');
    expect(spec.videoCodec).toBe('hevc');
    expect(spec.videoRangeType).toBe('HDR10');
    expect(spec.audioCodec).toBe('TRUEHD');
    expect(spec.audioChannelsLabel).toBe('7.1');
    expect(spec.bitrateLabel).toBe('50.0 Mbps');
    expect(spec.sizeLabel).toBe('28.0 GB');
    expect(spec.isSingleLayerDv).toBe(false);
  });

  it('selects 1080P H264 10M under hwdec=no + auto over 4K HEVC 50M', () => {
    const sources = [source4kHevc, source1080H264];
    const ranked = rankMediaVersions(sources, { preference: 'auto', hwdec: 'no' });
    expect(ranked.recommendedId).toBe('ms-1080-h264');
    expect(ranked.ranked[0].isRecommended).toBe(true);
    expect(ranked.ranked[0].badgeLabel).toBe('软解推荐');
  });

  it('selects 4K HEVC under hardware decode + auto', () => {
    const sources = [source1080H264, source4kHevc];
    const best = selectBestMediaVersion(sources, { preference: 'auto', hwdec: 'auto-safe' });
    expect(best?.Id).toBe('ms-4k-hevc');
  });

  it('selects highest resolution and dynamic range under quality preference', () => {
    const sources = [source1080H264, source4kHevc, sourceDvP5];
    const best = selectBestMediaVersion(sources, { preference: 'quality', hwdec: 'no' });
    expect(best?.Id).toBe('ms-4k-hevc');
  });

  it('selects lowest-bitrate smooth 1080P/720P H264 under low-latency preference', () => {
    const sources = [source4kHevc, source1080H264, source720H264];
    const best = selectBestMediaVersion(sources, { preference: 'low-latency', hwdec: 'no' });
    expect(best?.Id).toBe('ms-720-h264');
  });

  it('respects explicit preferredId regardless of strategy', () => {
    const sources = [source1080H264, source4kHevc];
    const best = selectBestMediaVersion(sources, { preference: 'auto', hwdec: 'no', preferredId: 'ms-4k-hevc' });
    expect(best?.Id).toBe('ms-4k-hevc');
  });

  it('resolvePlayback honors playback.versionPreference and manual mediaSourceId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-001-'));
    try {
      const db = openDatabaseAtPath(join(dir, 'test.db'));
      const storage = createStorage(db);
      const secretStore = createSecretStore(db, testCipher());
      const serverId = storage.saveServer({
        type: 'jellyfin',
        name: 'J',
        baseUrl: 'http://j.local:8096',
        userId: 'u1',
        isActive: true,
      });
      secretStore.setSecret(MEDIA_SERVER_NAMESPACE, String(serverId), 'tok');
      storage.setConfig('playback.hwdec', JSON.stringify('no'));
      storage.setConfig('playback.versionPreference', JSON.stringify('auto'));

      const deps = {
        db,
        storage,
        secretStore,
        streamHeaders: createStreamHeaderCache(),
        streamRoutes: createStreamRouteCache(),
        getResumePosition: () => 0,
        createOnlineClient: () =>
          ({
            getItemDetails: async () => ({
              Id: 'movie-1',
              Name: 'Movie',
              Type: 'Movie',
              MediaSources: [source4kHevc, source1080H264],
            }),
            getItems: async () => [],
            getStreamingUrl: (itemId: string, msId: string) =>
              `http://j.local:8096/Videos/${itemId}/stream?MediaSourceId=${msId}`,
          }) as unknown as ReturnType<typeof import('../../../src/main/modules/online-connector').createClient>,
      };

      const autoRes = await resolvePlayback(deps, {
        ref: { provider: 'jellyfin', serverId, itemId: 'movie-1' },
      });
      expect(autoRes.mediaContext.mediaSourceId).toBe('ms-1080-h264');
      expect(autoRes.url).toContain('MediaSourceId=ms-1080-h264');

      const manualRes = await resolvePlayback(deps, {
        ref: { provider: 'jellyfin', serverId, itemId: 'movie-1' },
        mediaSourceId: 'ms-4k-hevc',
      });
      expect(manualRes.mediaContext.mediaSourceId).toBe('ms-4k-hevc');
      expect(manualRes.url).toContain('MediaSourceId=ms-4k-hevc');
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
