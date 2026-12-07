/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getCachedHomeData,
  setCachedHomeData,
  getCachedLibraryItems,
  setCachedLibraryItems,
} from '../../src/renderer/utils/media-cache';

describe('media-cache utils', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('reads and writes home cache data with timestamps', () => {
    expect(getCachedHomeData()).toBeNull();

    setCachedHomeData({
      continueWatching: [
        {
          id: '1',
          name: '流浪地球',
          type: 'Movie',
        },
      ],
    });

    const cached = getCachedHomeData();
    expect(cached).not.toBeNull();
    expect(cached?.continueWatching).toHaveLength(1);
    expect(cached?.continueWatching?.[0].name).toBe('流浪地球');
    expect(typeof cached?.timestamp).toBe('number');
  });

  it('incrementally merges home cache updates', () => {
    setCachedHomeData({
      continueWatching: [
        {
          id: '1',
          name: '流浪地球',
          type: 'Movie',
        },
      ],
    });

    setCachedHomeData({
      recentAdditions: [
        {
          id: '2',
          name: '星际穿越',
          type: 'Movie',
        },
      ],
    });

    const cached = getCachedHomeData();
    expect(cached?.continueWatching).toHaveLength(1);
    expect(cached?.recentAdditions).toHaveLength(1);
    expect(cached?.recentAdditions?.[0].name).toBe('星际穿越');
  });

  it('reads and writes library items up to 100 entries', () => {
    expect(getCachedLibraryItems(1, 'folder1')).toBeNull();

    const dummyItems = Array.from({ length: 120 }, (_, idx) => ({
      id: `item-${idx}`,
      name: `Movie ${idx}`,
      type: 'Movie',
    }));

    setCachedLibraryItems(1, 'folder1', dummyItems);

    const cached = getCachedLibraryItems(1, 'folder1');
    expect(cached).not.toBeNull();
    expect(cached).toHaveLength(100);
    expect(cached?.[0].name).toBe('Movie 0');
  });

  it('handles invalid json in localStorage gracefully', () => {
    window.localStorage.setItem('qy_cache_home_v1', 'invalid-json{{{');
    expect(getCachedHomeData()).toBeNull();

    window.localStorage.setItem('qy_cache_lib_v1_1_test', 'not-json');
    expect(getCachedLibraryItems(1, 'test')).toBeNull();
  });

  it('expires home and library cache entries older than 24 hours', () => {
    const staleAt = Date.now() - 25 * 60 * 60 * 1000;
    window.localStorage.setItem(
      'qy_cache_home_v1',
      JSON.stringify({ continueWatching: [{ id: '1', name: 'Old', type: 'Movie' }], timestamp: staleAt })
    );
    expect(getCachedHomeData()).toBeNull();
    expect(window.localStorage.getItem('qy_cache_home_v1')).toBeNull();

    window.localStorage.setItem(
      'qy_cache_lib_v1_1_stale',
      JSON.stringify({ items: [{ id: '2', name: 'OldLib', type: 'Movie' }], timestamp: staleAt })
    );
    expect(getCachedLibraryItems(1, 'stale')).toBeNull();
    expect(window.localStorage.getItem('qy_cache_lib_v1_1_stale')).toBeNull();
  });

  it('evicts oldest library cache entries beyond 10 libraries (LRU cap)', () => {
    const baseTs = Date.now() - 60_000;
    for (let i = 0; i < 12; i += 1) {
      window.localStorage.setItem(
        `qy_cache_lib_v1_1_view-${i}`,
        JSON.stringify({
          items: [{ id: `m-${i}`, name: `Movie ${i}`, type: 'Movie' }],
          timestamp: baseTs + i * 1000,
        })
      );
    }
    setCachedLibraryItems(1, 'view-new', [{ id: 'm-new', name: 'Newest', type: 'Movie' }]);
    const remainingKeys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('qy_cache_lib_v1_')) remainingKeys.push(k);
    }
    expect(remainingKeys).toHaveLength(10);
    expect(getCachedLibraryItems(1, 'view-new')?.[0].name).toBe('Newest');
    expect(getCachedLibraryItems(1, 'view-0')).toBeNull();
    expect(getCachedLibraryItems(1, 'view-1')).toBeNull();
    expect(getCachedLibraryItems(1, 'view-2')).toBeNull();
    expect(getCachedLibraryItems(1, 'view-3')?.[0].name).toBe('Movie 3');
  });
});
