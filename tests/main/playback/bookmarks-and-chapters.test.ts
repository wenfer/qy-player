import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import {
  buildBookmarksUoscMenu,
  buildMpvChapterList,
  createBookmarkStore,
  formatBookmarkTime,
  injectServerChaptersIfMissing,
} from '../../../src/main/modules/playback-state/bookmarks';

describe('QYP4-012: media_bookmarks store, uosc menu & Jellyfin chapter injection', () => {
  it('runs Migration 018 and supports add/list/rename/remove sorted by position', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-012-bm-'));
    try {
      const db = openDatabaseAtPath(join(dir, 'test.db'));
      const store = createBookmarkStore(db);

      const b2 = store.add({
        mediaType: 'jellyfin',
        mediaId: 'ep-99',
        serverId: 2,
        positionSec: 125.4,
      });
      const b1 = store.add({
        mediaType: 'jellyfin',
        mediaId: 'ep-99',
        serverId: 2,
        positionSec: 42.1,
        label: '开场高能',
      });
      expect(b2.label).toBe('书签 02:05');
      expect(formatBookmarkTime(3665)).toBe('1:01:05');

      const listed = store.list('jellyfin', 'ep-99', 2);
      expect(listed.map((b) => b.id)).toEqual([b1.id, b2.id]);
      expect(store.list('jellyfin', 'ep-99', 1)).toHaveLength(0);

      expect(store.rename(b2.id, 'BOSS 战')).toBe(true);
      expect(store.list('jellyfin', 'ep-99', 2)[1].label).toBe('BOSS 战');

      const menu = buildBookmarksUoscMenu(store.list('jellyfin', 'ep-99', 2));
      expect(menu.type).toBe('qy-bookmarks');
      expect((menu.items as unknown[]).length).toBe(3);

      expect(store.remove(b1.id)).toBe(true);
      expect(store.list('jellyfin', 'ep-99', 2)).toHaveLength(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('converts Jellyfin Chapters to sorted MPV chapter-list and injects only when missing', async () => {
    const chapters = [
      { StartPositionTicks: 600_000_000, Name: '正片' },
      { StartPositionTicks: 0, Name: '片头' },
      { StartPositionTicks: -10, Name: 'Invalid' },
    ];
    expect(buildMpvChapterList(chapters)).toEqual([
      { title: '片头', time: 0 },
      { title: '正片', time: 60 },
    ]);

    const setProperty = vi.fn().mockResolvedValue(undefined);
    // Stream has no embedded chapters -> should inject
    const injected = await injectServerChaptersIfMissing(
      { getProperty: vi.fn().mockResolvedValue([]), setProperty },
      chapters
    );
    expect(injected).toBe(true);
    expect(setProperty).toHaveBeenCalledWith('chapter-list', [
      { title: '片头', time: 0 },
      { title: '正片', time: 60 },
    ]);

    // Stream already has embedded chapters -> must not overwrite
    setProperty.mockClear();
    const skipped = await injectServerChaptersIfMissing(
      { getProperty: vi.fn().mockResolvedValue([{ title: 'Embedded', time: 0 }]), setProperty },
      chapters
    );
    expect(skipped).toBe(false);
    expect(setProperty).not.toHaveBeenCalled();
  });
});
