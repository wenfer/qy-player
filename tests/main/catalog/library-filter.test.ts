import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabaseAtPath } from '../../../src/main/modules/storage/db';
import { createCatalogRepository } from '../../../src/main/modules/catalog/repository';
import { createCatalogQueryService } from '../../../src/main/modules/catalog/query-service';

describe('QYP4-002 catalog SQL sorting & multi-dimensional filtering', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  function setupCatalog() {
    const dir = mkdtempSync(join(tmpdir(), 'qyp4-002-'));
    dirs.push(dir);
    const db = openDatabaseAtPath(join(dir, 'test.db'));
    const repo = createCatalogRepository(db);
    const sourceId = repo.createSource({ kind: 'local', name: 'Movies', root: '/movies', purpose: 'video' });

    const a = repo.upsertItem({ sourceId, sourceKey: 'a', kind: 'movie', title: 'Alpha', year: 2024 });
    const b = repo.upsertItem({ sourceId, sourceKey: 'b', kind: 'movie', title: 'Beta', year: 2015 });
    const c = repo.upsertItem({ sourceId, sourceKey: 'c', kind: 'movie', title: 'Gamma', year: 1998 });

    repo.upsertMetadataSource(a, 'rating', 'nfo', 8.8);
    repo.upsertMetadataSource(b, 'rating', 'nfo', 7.2);
    repo.upsertMetadataSource(c, 'rating', 'nfo', 9.1);

    repo.upsertMetadataSource(a, 'genres', 'nfo', ['科幻', '动作']);
    repo.upsertMetadataSource(b, 'genres', 'nfo', ['剧情']);
    repo.upsertMetadataSource(c, 'genres', 'nfo', ['科幻']);

    repo.upsertUserState({ itemId: b, position: 1000, duration: 1000, isFinished: true });
    return { db, sourceId, service: createCatalogQueryService(db) };
  }

  it('sorts by CommunityRating and PremiereDate cleanly', () => {
    const { db, sourceId, service } = setupCatalog();
    try {
      const byRatingDesc = service.listPage({ sourceId, sortBy: 'CommunityRating', sortOrder: 'Descending' });
      expect(byRatingDesc.items.map((i) => i.title)).toEqual(['Gamma', 'Alpha', 'Beta']);

      const byYearAsc = service.listPage({ sourceId, sortBy: 'PremiereDate', sortOrder: 'Ascending' });
      expect(byYearAsc.items.map((i) => i.title)).toEqual(['Gamma', 'Beta', 'Alpha']);
    } finally {
      db.close();
    }
  });

  it('filters by genre, status, year range, and minimum rating with accurate pagination', () => {
    const { db, sourceId, service } = setupCatalog();
    try {
      const sciFi = service.listPage({ sourceId, genre: '科幻' });
      expect(sciFi.items.map((i) => i.title)).toEqual(['Alpha', 'Gamma']);

      const played = service.listPage({ sourceId, status: 'played' });
      expect(played.items.map((i) => i.title)).toEqual(['Beta']);

      const unplayed = service.listPage({ sourceId, status: 'unplayed' });
      expect(unplayed.items.map((i) => i.title)).toEqual(['Alpha', 'Gamma']);

      const combo = service.listPage({
        sourceId,
        genre: '科幻',
        yearFrom: 2020,
        minRating: 8.5,
        pageSize: 1,
        page: 1,
      });
      expect(combo.items.map((i) => i.title)).toEqual(['Alpha']);
      expect(combo.nextCursor).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
