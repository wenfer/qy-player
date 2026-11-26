/**
 * 媒体库排序与多维筛选契约（QYP4-002）。
 * 纯函数与选项常量，供主进程与渲染层共用。
 */
import type { MediaSourceLike } from './media-version';
import { extractMediaVersionSpec } from './media-version';

export type LibraryViewMode = 'poster' | 'backdrop' | 'list';
export type LibraryGridDensity = 'compact' | 'standard' | 'comfortable';

export type SortOptionKey = 'SortName' | 'DateCreated' | 'CommunityRating' | 'PremiereDate';
export type SortOrder = 'Ascending' | 'Descending';

export interface SortOption {
  key: SortOptionKey;
  label: string;
  defaultOrder: SortOrder;
}

export const SORT_OPTIONS: SortOption[] = [
  { key: 'SortName', label: '名称', defaultOrder: 'Ascending' },
  { key: 'DateCreated', label: '最近添加', defaultOrder: 'Descending' },
  { key: 'CommunityRating', label: '评分', defaultOrder: 'Descending' },
  { key: 'PremiereDate', label: '发行年份', defaultOrder: 'Descending' },
];

export type StatusFilterKey = 'all' | 'unplayed' | 'played' | 'favorite';

export const STATUS_FILTER_OPTIONS: Array<{ key: StatusFilterKey; label: string; apiFilter?: string }> = [
  { key: 'all', label: '全部状态' },
  { key: 'unplayed', label: '未播放', apiFilter: 'IsUnplayed' },
  { key: 'played', label: '已播放', apiFilter: 'IsPlayed' },
  { key: 'favorite', label: '我的收藏', apiFilter: 'IsFavorite' },
];

export type YearRangeKey = 'all' | '2020s' | '2010s' | '2000s' | '1990s' | 'classic';

export interface YearFilterOption {
  key: YearRangeKey;
  label: string;
  startYear?: number;
  endYear?: number;
  minPremiereDate?: string;
  maxPremiereDate?: string;
}

export const YEAR_FILTER_OPTIONS: YearFilterOption[] = [
  { key: 'all', label: '全部年代' },
  { key: '2020s', label: '2020年代', startYear: 2020, endYear: 2029, minPremiereDate: '2020-01-01T00:00:00Z' },
  {
    key: '2010s',
    label: '2010年代',
    startYear: 2010,
    endYear: 2019,
    minPremiereDate: '2010-01-01T00:00:00Z',
    maxPremiereDate: '2019-12-31T23:59:59Z',
  },
  {
    key: '2000s',
    label: '2000年代',
    startYear: 2000,
    endYear: 2009,
    minPremiereDate: '2000-01-01T00:00:00Z',
    maxPremiereDate: '2009-12-31T23:59:59Z',
  },
  {
    key: '1990s',
    label: '90年代',
    startYear: 1990,
    endYear: 1999,
    minPremiereDate: '1990-01-01T00:00:00Z',
    maxPremiereDate: '1999-12-31T23:59:59Z',
  },
  { key: 'classic', label: '经典 (<1990)', endYear: 1989, maxPremiereDate: '1989-12-31T23:59:59Z' },
];

export type MinRatingKey = 'all' | '7' | '8' | '8.5' | '9';

export const RATING_FILTER_OPTIONS: Array<{ key: MinRatingKey; label: string; minRating?: number }> = [
  { key: 'all', label: '全部评分' },
  { key: '7', label: '7.0分+', minRating: 7 },
  { key: '8', label: '8.0分+', minRating: 8 },
  { key: '8.5', label: '8.5分+', minRating: 8.5 },
  { key: '9', label: '9.0分+', minRating: 9 },
];

export interface LibraryFilterState {
  sortBy: SortOptionKey;
  sortOrder: SortOrder;
  genre: string;
  status: StatusFilterKey;
  yearRange: YearRangeKey;
  minRating: MinRatingKey;
}

export const DEFAULT_LIBRARY_FILTERS: LibraryFilterState = {
  sortBy: 'SortName',
  sortOrder: 'Ascending',
  genre: '全部',
  status: 'all',
  yearRange: 'all',
  minRating: 'all',
};

export function normalizeViewMode(raw: unknown): LibraryViewMode {
  if (raw === 'backdrop' || raw === 'list' || raw === 'poster') return raw;
  return 'poster';
}

export function normalizeGridDensity(raw: unknown): LibraryGridDensity {
  if (raw === 'compact' || raw === 'comfortable' || raw === 'standard') return raw;
  return 'standard';
}

export function countActiveLibraryFilters(state: LibraryFilterState): number {
  let count = 0;
  if (state.genre && state.genre !== '全部') count += 1;
  if (state.status !== 'all') count += 1;
  if (state.yearRange !== 'all') count += 1;
  if (state.minRating !== 'all') count += 1;
  return count;
}

export function buildOnlineFilterParams(state: LibraryFilterState): {
  sortBy: SortOptionKey;
  sortOrder: SortOrder;
  genres?: string;
  filters?: string;
  minPremiereDate?: string;
  maxPremiereDate?: string;
  minCommunityRating?: number;
} {
  const statusOpt = STATUS_FILTER_OPTIONS.find((s) => s.key === state.status);
  const yearOpt = YEAR_FILTER_OPTIONS.find((y) => y.key === state.yearRange);
  const ratingOpt = RATING_FILTER_OPTIONS.find((r) => r.key === state.minRating);
  return {
    sortBy: state.sortBy,
    sortOrder: state.sortOrder,
    ...(state.genre && state.genre !== '全部' ? { genres: state.genre } : {}),
    ...(statusOpt?.apiFilter ? { filters: statusOpt.apiFilter } : {}),
    ...(yearOpt?.minPremiereDate ? { minPremiereDate: yearOpt.minPremiereDate } : {}),
    ...(yearOpt?.maxPremiereDate ? { maxPremiereDate: yearOpt.maxPremiereDate } : {}),
    ...(ratingOpt?.minRating !== undefined ? { minCommunityRating: ratingOpt.minRating } : {}),
  };
}

export function buildCatalogFilterParams(state: LibraryFilterState): {
  sortBy: SortOptionKey;
  sortOrder: SortOrder;
  genre?: string;
  status?: 'all' | 'unplayed' | 'played';
  yearFrom?: number;
  yearTo?: number;
  minRating?: number;
} {
  const yearOpt = YEAR_FILTER_OPTIONS.find((y) => y.key === state.yearRange);
  const ratingOpt = RATING_FILTER_OPTIONS.find((r) => r.key === state.minRating);
  const status = state.status === 'played' || state.status === 'unplayed' ? state.status : 'all';
  return {
    sortBy: state.sortBy,
    sortOrder: state.sortOrder,
    ...(state.genre && state.genre !== '全部' ? { genre: state.genre } : {}),
    ...(status !== 'all' ? { status } : {}),
    ...(yearOpt?.startYear !== undefined ? { yearFrom: yearOpt.startYear } : {}),
    ...(yearOpt?.endYear !== undefined ? { yearTo: yearOpt.endYear } : {}),
    ...(ratingOpt?.minRating !== undefined ? { minRating: ratingOpt.minRating } : {}),
  };
}

export function filterOnlineItemsFallback<T extends { ProductionYear?: number; CommunityRating?: number }>(
  items: T[],
  state: Pick<LibraryFilterState, 'yearRange' | 'minRating'>
): T[] {
  const yearOpt = YEAR_FILTER_OPTIONS.find((y) => y.key === state.yearRange);
  const ratingOpt = RATING_FILTER_OPTIONS.find((r) => r.key === state.minRating);
  if ((!yearOpt || yearOpt.key === 'all') && (!ratingOpt || ratingOpt.key === 'all')) {
    return items;
  }
  return items.filter((item) => {
    if (yearOpt && yearOpt.key !== 'all') {
      const y = item.ProductionYear;
      if (!y) return false;
      if (yearOpt.startYear !== undefined && y < yearOpt.startYear) return false;
      if (yearOpt.endYear !== undefined && y > yearOpt.endYear) return false;
    }
    if (ratingOpt?.minRating !== undefined) {
      if (typeof item.CommunityRating !== 'number' || item.CommunityRating < ratingOpt.minRating) return false;
    }
    return true;
  });
}

export function extractBadgeSpecsFromSources(sources?: MediaSourceLike[]): {
  resolution?: string;
  hdr?: string;
} {
  if (!sources || sources.length === 0) return {};
  const spec = extractMediaVersionSpec(sources[0]);
  return {
    resolution: spec.resolutionLabel,
    hdr: spec.hdrLabel,
  };
}
