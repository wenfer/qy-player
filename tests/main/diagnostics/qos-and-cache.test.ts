import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheManager } from '../../../src/main/modules/cache/cache-manager';
import { QosMetricsCollector } from '../../../src/main/modules/diagnostics/qos-metrics';
import { maskServerAddress } from '../../../src/shared/mask-url';

describe('QYP4-011: QoS metrics collector, protected cache sweep & URL masking', () => {
  it('records TTFF samples (avg/p95), buffering transitions, playback profile counts, and API P95', () => {
    const collector = new QosMetricsCollector();
    collector.markLoadStart(100);
    expect(collector.markFileLoaded(320)).toBe(220);
    // Repeated markFileLoaded without new start is ignored
    expect(collector.markFileLoaded(500)).toBeNull();

    collector.markLoadStart(1000);
    collector.markFileLoaded(1480);

    // Consecutive true buffering states count as one stall event
    collector.recordPauseForCache(true);
    collector.recordPauseForCache(true);
    collector.recordPauseForCache(false);
    collector.recordPauseForCache(true);

    collector.recordPlaybackProfile({ transcode: false, hwdec: 'no' });
    collector.recordPlaybackProfile({ transcode: true, hwdec: 'auto-safe' });

    collector.recordApiLatency(40);
    collector.recordApiLatency(120);
    collector.recordApiLatency(260);

    const snap = collector.getSnapshot();
    expect(snap.ttffLastMs).toBe(480);
    expect(snap.ttffAvgMs).toBe(350);
    expect(snap.ttffP95Ms).toBe(480);
    expect(snap.ttffSampleCount).toBe(2);
    expect(snap.bufferingCount).toBe(2);
    expect(snap.directPlayCount).toBe(1);
    expect(snap.transcodeCount).toBe(1);
    expect(snap.hwdecCount).toBe(1);
    expect(snap.swdecCount).toBe(1);
    expect(snap.apiP95Ms).toBe(260);
    expect(snap.apiSampleCount).toBe(3);
  });

  it('never sweeps sweepable=false partitions like subtitles and online-subtitles', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-011-cache-'));
    try {
      const subDir = join(dir, 'subtitles');
      const onlineSubDir = join(dir, 'online-subtitles');
      const imgDir = join(dir, 'image-cache');
      const subFile = join(subDir, 'keep.srt');
      const onlineSubFile = join(onlineSubDir, 'keep.ass');
      const imgFile = join(imgDir, 'poster.jpg');
      mkdirSync(subDir, { recursive: true });
      mkdirSync(onlineSubDir, { recursive: true });
      mkdirSync(imgDir, { recursive: true });
      writeFileSync(subFile, 'subtitle-content');
      writeFileSync(onlineSubFile, 'online-subtitle');
      writeFileSync(imgFile, 'x'.repeat(256));

      const cm = new CacheManager();
      cm.register({ id: 'subtitles', description: 'subs', rootDir: subDir, quota: {}, sweepable: false });
      cm.register({ id: 'online-subtitles', description: 'online subs', rootDir: onlineSubDir, quota: {}, sweepable: false });
      cm.register({ id: 'image-cache', description: 'images', rootDir: imgDir, quota: { maxBytes: 128 }, sweepable: true });

      expect(cm.sweep('subtitles', Number.MAX_SAFE_INTEGER)).toEqual({
        partitionId: 'subtitles',
        deletedFiles: 0,
        freedBytes: 0,
      });
      expect(cm.sweep('online-subtitles', Number.MAX_SAFE_INTEGER)).toEqual({
        partitionId: 'online-subtitles',
        deletedFiles: 0,
        freedBytes: 0,
      });
      const swept = cm.sweep('image-cache', Number.MAX_SAFE_INTEGER);
      expect(swept.deletedFiles).toBe(1);
      expect(swept.freedBytes).toBe(256);
      expect(existsSync(subFile)).toBe(true);
      expect(existsSync(onlineSubFile)).toBe(true);
      expect(existsSync(imgFile)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sweepToQuota only deletes oldest files exceeding maxBytes instead of clearing whole quota', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-011-quota-'));
    try {
      const f1 = join(dir, 'old.qys');
      const f2 = join(dir, 'mid.qys');
      const f3 = join(dir, 'new.qys');
      writeFileSync(f1, 'a'.repeat(100));
      writeFileSync(f2, 'b'.repeat(100));
      writeFileSync(f3, 'c'.repeat(100));
      // Ensure distinct mtimes
      const { utimesSync } = require('node:fs') as typeof import('node:fs');
      utimesSync(f1, 1000, 1000);
      utimesSync(f2, 2000, 2000);
      utimesSync(f3, 3000, 3000);

      const cm = new CacheManager();
      cm.register({ id: 'music-spectrum', description: 'spectrum', rootDir: dir, quota: { maxBytes: 200 }, sweepable: true });

      const under = cm.sweepToQuota('music-spectrum', 500);
      expect(under.deletedFiles).toBe(0);

      const swept = cm.sweepToQuota('music-spectrum', 200);
      expect(swept.deletedFiles).toBe(1);
      expect(swept.freedBytes).toBe(100);
      expect(existsSync(f1)).toBe(false);
      expect(existsSync(f2)).toBe(true);
      expect(existsSync(f3)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('masks server hostnames while keeping protocol and port for display privacy', () => {
    expect(maskServerAddress('https://emby.example.com:8920/emby')).toBe('https://***:8920');
    expect(maskServerAddress('http://192.168.1.50:8096')).toBe('http://***:8096');
    expect(maskServerAddress('https://media.internal')).toBe('https://***');
    expect(maskServerAddress('not-a-url')).toBe('***');
  });
});
