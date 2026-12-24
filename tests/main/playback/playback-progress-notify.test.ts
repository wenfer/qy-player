import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { PlaybackStateManager, type ProgressSyncPayload } from '../../../src/main/modules/playback-state';
import type { PlayerCore } from '../../../src/main/modules/player-core';
import type { Storage } from '../../../src/main/modules/storage/db';

function makeMockPlayer(initialTime = 0, duration = 2400) {
  const ee = new EventEmitter();
  const state = {
    currentTime: initialTime,
    duration,
    isPlaying: true,
    mediaTimeReady: true,
  };
  const player = Object.assign(ee, {
    getState: () => ({ ...state }),
    markMediaSwitching: () => undefined,
  });
  return {
    player: player as unknown as PlayerCore,
    ee,
    setTime(time: number) {
      state.currentTime = time;
    },
  };
}

function makeMockStorage() {
  return {
    addWatchHistory: vi.fn(),
    saveProgress: vi.fn(),
    getProgress: vi.fn(() => null),
    getWatchHistoryEntry: vi.fn(() => null),
  } as unknown as Storage;
}

describe('PlaybackStateManager onProgressUpdated notification', () => {
  it('waits for online progress sync before firing onProgressUpdated on disconnect / eof', async () => {
    const { player, ee, setTime } = makeMockPlayer(2350, 2400);
    const storage = makeMockStorage();
    const mgr = new PlaybackStateManager(player, storage);
    mgr.init();

    let resolveSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });
    const events: string[] = [];
    const updatedPayloads: ProgressSyncPayload[] = [];

    mgr.setOnProgressSaved(async (payload) => {
      events.push(`saved:${payload.mediaId}:${payload.final ? 'final' : 'mid'}`);
      await syncGate;
    });
    mgr.setOnProgressUpdated((payload) => {
      events.push(`updated:${payload.mediaId}:${payload.isFinished ? 'finished' : 'partial'}`);
      updatedPayloads.push(payload);
    });

    mgr.setCurrentMedia('jellyfin', 'ep-1', '第一集', '测试剧', undefined, 1, 1, 'ms-1', 'ps-1', 1);
    setTime(2380);
    ee.emit('disconnect');

    // Has NOT fired onProgressUpdated yet while remote Stopped sync is still in flight
    expect(events).toEqual(['saved:ep-1:final']);
    expect(updatedPayloads).toHaveLength(0);

    resolveSync();
    await mgr.destroy();

    expect(events).toEqual(['saved:ep-1:final', 'updated:ep-1:finished']);
    expect(updatedPayloads[0]).toMatchObject({
      mediaType: 'jellyfin',
      mediaId: 'ep-1',
      position: 2380,
      duration: 2400,
      isFinished: true,
      serverId: 1,
      final: true,
    });
  });

  it('notifies immediately for local playback on disconnect and skips music sessions', async () => {
    const { player, ee, setTime } = makeMockPlayer(120, 600);
    const storage = makeMockStorage();
    let music = false;
    const mgr = new PlaybackStateManager(player, storage, undefined, () => music);
    mgr.init();

    const updated: ProgressSyncPayload[] = [];
    mgr.setOnProgressUpdated((p) => updated.push(p));

    mgr.setCurrentMedia('local', '/movies/test.mp4', '测试视频');
    setTime(580);
    ee.emit('disconnect');
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      mediaType: 'local',
      mediaId: '/movies/test.mp4',
      position: 580,
      duration: 600,
      isFinished: true,
      final: true,
    });

    music = true;
    mgr.setCurrentMedia('jellyfin', 'track-1', '歌曲');
    setTime(200);
    ee.emit('disconnect');
    expect(updated).toHaveLength(1);

    await mgr.destroy();
  });
});
