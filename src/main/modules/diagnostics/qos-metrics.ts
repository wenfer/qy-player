export interface QosMetricsSnapshot {
  ttffLastMs: number | null;
  ttffAvgMs: number | null;
  ttffP95Ms: number | null;
  ttffSampleCount: number;
  bufferingCount: number;
  directPlayCount: number;
  transcodeCount: number;
  hwdecCount: number;
  swdecCount: number;
  apiP95Ms: number | null;
  apiSampleCount: number;
}

function percentile95(samples: ReadonlyArray<number>): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return Math.round(sorted[idx]);
}

export class QosMetricsCollector {
  private readonly ttffSamples: number[] = [];
  private readonly apiSamples: number[] = [];
  private bufferingCount = 0;
  private lastBufferingState = false;
  private pendingLoadStartedAt: number | null = null;
  private directPlayCount = 0;
  private transcodeCount = 0;
  private hwdecCount = 0;
  private swdecCount = 0;

  markLoadStart(now = performance.now()): void {
    this.pendingLoadStartedAt = now;
    this.lastBufferingState = false;
  }

  markFileLoaded(now = performance.now()): number | null {
    if (this.pendingLoadStartedAt === null) return null;
    const elapsed = Math.max(1, Math.round(now - this.pendingLoadStartedAt));
    this.pendingLoadStartedAt = null;
    this.ttffSamples.push(elapsed);
    if (this.ttffSamples.length > 50) this.ttffSamples.shift();
    return elapsed;
  }

  recordPauseForCache(isBuffering: boolean): void {
    if (isBuffering && !this.lastBufferingState) {
      this.bufferingCount += 1;
    }
    this.lastBufferingState = isBuffering;
  }

  recordPlaybackProfile(opts: { transcode: boolean; hwdec: string }): void {
    if (opts.transcode) this.transcodeCount += 1;
    else this.directPlayCount += 1;
    if (opts.hwdec && opts.hwdec !== 'no') this.hwdecCount += 1;
    else this.swdecCount += 1;
  }

  recordApiLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.apiSamples.push(Math.round(ms));
    if (this.apiSamples.length > 100) this.apiSamples.shift();
  }

  getSnapshot(): QosMetricsSnapshot {
    const len = this.ttffSamples.length;
    const sum = this.ttffSamples.reduce((a, b) => a + b, 0);
    return {
      ttffLastMs: len > 0 ? this.ttffSamples[len - 1] : null,
      ttffAvgMs: len > 0 ? Math.round(sum / len) : null,
      ttffP95Ms: percentile95(this.ttffSamples),
      ttffSampleCount: len,
      bufferingCount: this.bufferingCount,
      directPlayCount: this.directPlayCount,
      transcodeCount: this.transcodeCount,
      hwdecCount: this.hwdecCount,
      swdecCount: this.swdecCount,
      apiP95Ms: percentile95(this.apiSamples),
      apiSampleCount: this.apiSamples.length,
    };
  }
}
