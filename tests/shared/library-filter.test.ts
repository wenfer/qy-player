import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIBRARY_FILTERS,
  buildCatalogFilterParams,
  buildOnlineFilterParams,
  countActiveLibraryFilters,
  extractBadgeSpecsFromSources,
  filterOnlineItemsFallback,
  normalizeGridDensity,
  normalizeViewMode,
  type LibraryFilterState,
} from '../../src/shared/library-filter';

describe('shared/library-filter contract', () => {
  it('normalizes viewMode and gridDensity with safe defaults', () => {
    expect(normalizeViewMode('backdrop')).toBe('backdrop');
    expect(normalizeViewMode('list')).toBe('list');
    expect(normalizeViewMode('poster')).toBe('poster');
    expect(normalizeViewMode('unknown')).toBe('poster');

    expect(normalizeGridDensity('compact')).toBe('compact');
    expect(normalizeGridDensity('comfortable')).toBe('comfortable');
    expect(normalizeGridDensity('standard')).toBe('standard');
    expect(normalizeGridDensity(null)).toBe('standard');
  });

  it('counts active filters excluding sort fields', () => {
    expect(countActiveLibraryFilters(DEFAULT_LIBRARY_FILTERS)).toBe(0);
    expect(
      countActiveLibraryFilters({
        ...DEFAULT_LIBRARY_FILTERS,
        sortBy: 'CommunityRating',
        sortOrder: 'Descending',
      })
    ).toBe(0);
    expect(
      countActiveLibraryFilters({
        sortBy: 'SortName',
        sortOrder: 'Ascending',
        genre: '科幻',
        status: 'unplayed',
        yearRange: '2020s',
        minRating: '8',
      })
    ).toBe(4);
  });

  it('builds online and catalog filter params consistently', () => {
    const state: LibraryFilterState = {
      sortBy: 'DateCreated',
      sortOrder: 'Descending',
      genre: '动作',
      status: 'favorite',
      yearRange: '2010s',
      minRating: '8.5',
    };
    expect(buildOnlineFilterParams(state)).toEqual({
      sortBy: 'DateCreated',
      sortOrder: 'Descending',
      genres: '动作',
      filters: 'IsFavorite',
      minPremiereDate: '2010-01-01T00:00:00Z',
      maxPremiereDate: '2019-12-31T23:59:59Z',
      minCommunityRating: 8.5,
    });
    expect(buildCatalogFilterParams(state)).toEqual({
      sortBy: 'DateCreated',
      sortOrder: 'Descending',
      genre: '动作',
      yearFrom: 2010,
      yearTo: 2019,
      minRating: 8.5,
    });
  });

  it('applies client-side fallback filtering by yearRange and minRating', () => {
    const items = [
      { id: '1', ProductionYear: 2023, CommunityRating: 8.8 },
      { id: '2', ProductionYear: 2015, CommunityRating: 9.1 },
      { id: '3', ProductionYear: 2022, CommunityRating: 6.5 },
      { id: '4', CommunityRating: 9.5 },
    ];
    expect(
      filterOnlineItemsFallback(items, { yearRange: '2020s', minRating: '8' }).map((i) => i.id)
    ).toEqual(['1']);
    expect(filterOnlineItemsFallback(items, { yearRange: 'all', minRating: 'all' })).toHaveLength(4);
  });

  it('extracts resolution and HDR badges cleanly from MediaSources', () => {
    expect(extractBadgeSpecsFromSources(undefined)).toEqual({});
    expect(
      extractBadgeSpecsFromSources([
        {
          Id: 'ms-1',
          MediaStreams: [
            { Type: 'Video', Width: 3840, Height: 2160, VideoRangeType: 'HDR10' },
          ],
        },
      ])
    ).toEqual({
      resolution: '4K',
      hdr: 'HDR10',
    });
  });
});
