import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(tmpdir(), 'qy-unified-nextup', name) },
}));

import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createUnifiedQueryService } from '../../../src/main/modules/catalog/unified-query';

describe('QYP4-004 unified Next Up & BoxSets', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('deduplicates Next Up episodes already present in Continue Watching by full MediaRef', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-004-'));
    dirs.push(dir);
    const db = openDatabaseAtPath(join(dir, 'test.db'));
    try {
      const svc = createUnifiedQueryService({
        db,
        onlineContinueWatching: async () => [
          {
            provider: 'jellyfin',
            serverId: 1,
            itemId: 'ep-101',
            title: '第一集',
            kind: 'Episode',
            seriesName: '三体',
            seasonNumber: 1,
            episodeNumber: 1,
            positionTicks: 6_000_000_000,
          },
        ],
        onlineNextUp: async () => [
          {
            provider: 'jellyfin',
            serverId: 1,
            itemId: 'ep-101',
            title: '第一集',
            kind: 'Episode',
            seriesName: '三体',
          },
          {
            provider: 'jellyfin',
            serverId: 1,
            itemId: 'ep-102',
            title: '第二集',
            kind: 'Episode',
            seriesName: '三体',
          },
          // 不同服务器同 id 不应被错误合并去重
          {
            provider: 'jellyfin',
            serverId: 2,
            itemId: 'ep-101',
            title: '第一集 (副服)',
            kind: 'Episode',
            seriesName: '三体',
          },
        ],
        onlineBoxSets: async () => [
          {
            provider: 'jellyfin',
            serverId: 1,
            itemId: 'box-1',
            title: '漫威宇宙合集',
            kind: 'BoxSet',
          },
        ],
        onlineSearch: async () => [],
        onlineRecent: async () => [],
      });

      const next = await svc.nextUp(20);
      expect(
        next.map((c) => `${c.ref.provider}:${'serverId' in c.ref ? c.ref.serverId : c.ref.sourceId}:${c.ref.itemId}`)
      ).toEqual([
        'jellyfin:1:ep-102',
        'jellyfin:2:ep-101',
      ]);

      const boxes = await svc.boxSets(20);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].title).toBe('漫威宇宙合集');
    } finally {
      db.close();
    }
  });
});
