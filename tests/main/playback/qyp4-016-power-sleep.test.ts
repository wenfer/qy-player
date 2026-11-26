import { describe, expect, it, vi } from 'vitest';
import { AutoNextController } from '../../../src/main/modules/playback-state/auto-next';
import { SkipController } from '../../../src/main/modules/playback-state/skip-segments';
import { SleepTimer } from '../../../src/main/modules/ui-shell/sleep-timer';

describe('QYP4-016: countdown 3~15s, end-of-item sleep blocker & default skip seconds', () => {
  it('supports configurable 3~15s countdown, 1Hz OSD ticks, and immediate Enter fireNow', () => {
    vi.useFakeTimers();
    const events: unknown[] = [];
    const ticks: number[] = [];
    const ctrl = new AutoNextController({
      getCountdownMs: () => 20000, // clamped to 15s max
      isEnabled: () => true,
      onCountdownTick: (sec) => ticks.push(sec),
      broadcast: (evt) => events.push(evt),
    });

    ctrl.markLoaded({
      mediaType: 'jellyfin',
      mediaId: 'ep-1',
      seriesName: 'Show',
      seasonNumber: 1,
      episodeNumber: 1,
    });
    ctrl.handleEof();

    expect(events[0]).toMatchObject({ type: 'countdown', seconds: 15 });
    expect(ticks).toEqual([15]);

    vi.advanceTimersByTime(2000);
    expect(ticks).toEqual([15, 14, 13]);

    expect(ctrl.isPending()).toBe(true);
    expect(ctrl.fireNow()).toBe(true);
    expect(ctrl.isPending()).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: 'fire' });
    vi.useRealTimers();
  });

  it('end-of-item sleep timer expires at EOF and blocks autoNext', () => {
    const onExpire = vi.fn();
    const timer = new SleepTimer({
      now: () => 1000,
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (h) => clearTimeout(h),
      onExpire,
    });
    timer.set('end-of-item');
    expect(timer.state()).toEqual({
      active: true,
      mode: 'end-of-item',
      minutes: null,
      expiresAt: null,
      remainingMs: null,
    });

    const events: unknown[] = [];
    const autoNext = new AutoNextController({
      isEnabled: () => true,
      isBlockedBySleep: () => timer.isEndOfItem(),
      onBlockedBySleep: () => {
        timer.consumeEndOfItem();
      },
      broadcast: (evt) => events.push(evt),
    });
    autoNext.markLoaded({
      mediaType: 'jellyfin',
      mediaId: 'ep-1',
      seriesName: 'Show',
      seasonNumber: 1,
      episodeNumber: 1,
    });
    autoNext.handleEof();

    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(timer.state().active).toBe(false);
    expect(events.some((e: any) => e.type === 'countdown' || e.type === 'fire')).toBe(false);
    expect(events).toContainEqual({ type: 'cancelled', reason: 'setting' });
  });

  it('uses global default intro/outro seconds when explicit episode segments are absent', () => {
    const onSkip = vi.fn();
    const skip = new SkipController({
      isEnabled: () => true,
      getDefaultSkipSec: () => ({ introSec: 90, outroSec: 60 }),
      onSkip,
    });
    skip.begin('ep-10');

    expect(skip.onTime(12, 1400)).toEqual({ type: 'intro', seekTo: 90 });
    // Fires once per item
    expect(skip.onTime(20, 1400)).toBeNull();

    const outro = skip.onTime(1350, 1400);
    expect(outro?.type).toBe('outro');
    expect(outro?.seekTo).toBeCloseTo(1399.2, 1);
  });
});
