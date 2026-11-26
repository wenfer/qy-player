import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(tmpdir(), 'qy-vp-test', name) },
}));

import { createStorage, openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createVideoPlaylistService } from '../../../src/main/modules/storage/video-playlists';

describe('QYP4-003 Migrations 015-016 & video playlists', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  function openTempDb() {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-003-'));
    dirs.push(dir);
    return openDatabaseAtPath(join(dir, 'test.db'));
  }

  it('Migration 015 persists server_id in watch_history and server_ref_id in playback_progress', () => {
    const db = openTempDb();
    try {
      const storage = createStorage(db);
      storage.addWatchHistory({
        mediaType: 'emby',
        mediaId: 'item-100',
        title: 'Test Movie',
        position: 120,
        duration: 3600,
        serverId: 2,
      });
      storage.saveProgress({
        mediaType: 'emby',
        mediaId: 'item-100',
        serverRefId: 2,
        position: 120,
        duration: 3600,
        isFinished: false,
      });

      const history = storage.getWatchHistory(10);
      expect(history[0].server_id).toBe(2);

      const progRow = db.prepare('SELECT server_ref_id FROM playback_progress WHERE server_id = ?').get('item-100') as {
        server_ref_id: number;
      };
      expect(progRow.server_ref_id).toBe(2);
    } finally {
      db.close();
    }
  });

  it('Migration 016 isolates video_playlists from music playlists and supports CRUD + reorder', () => {
    const db = openTempDb();
    try {
      const svc = createVideoPlaylistService(db);
      const created = svc.create('周末必看');
      expect(created.name).toBe('周末必看');
      expect(created.itemCount).toBe(0);

      // 音乐 playlists 表不受影响
      const musicRows = db.prepare('SELECT * FROM playlists').all();
      expect(musicRows).toHaveLength(0);

      const added = svc.addItems(created.id, [
        { targetId: 'jellyfin:1:m1', provider: 'jellyfin', serverId: 1, itemId: 'm1', title: '电影 A', year: 2023 },
        { targetId: 'jellyfin:1:m2', provider: 'jellyfin', serverId: 1, itemId: 'm2', title: '电影 B', year: 2024 },
        // 重复项自动去重
        { targetId: 'jellyfin:1:m1', provider: 'jellyfin', serverId: 1, itemId: 'm1', title: '电影 A', year: 2023 },
      ]);
      expect(added).toBe(2);

      svc.reorder(created.id, 0, 1);
      let items = svc.getItems(created.id);
      expect(items.map((i) => i.title)).toEqual(['电影 B', '电影 A']);
      expect(items.map((i) => i.position)).toEqual([0, 1]);

      svc.rename(created.id, '精选片单');
      expect(svc.list()[0].name).toBe('精选片单');

      svc.removeItem(created.id, 0);
      items = svc.getItems(created.id);
      expect(items.map((i) => i.title)).toEqual(['电影 A']);
      expect(items[0].position).toBe(0);

      svc.delete(created.id);
      expect(svc.list()).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});
