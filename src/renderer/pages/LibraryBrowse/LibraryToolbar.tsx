import { ArrowDown, ArrowUp, LayoutGrid, List, RectangleHorizontal, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  SORT_OPTIONS,
  STATUS_FILTER_OPTIONS,
  YEAR_FILTER_OPTIONS,
  RATING_FILTER_OPTIONS,
  type LibraryFilterState,
  type LibraryGridDensity,
  type LibraryViewMode,
  type MinRatingKey,
  type SortOptionKey,
  type StatusFilterKey,
  type YearRangeKey,
} from '../../../shared/library-filter';

interface LibraryToolbarProps {
  isCatalog: boolean;
  viewMode: LibraryViewMode;
  onViewModeChange: (mode: LibraryViewMode) => void;
  gridDensity: LibraryGridDensity;
  onGridDensityChange: (density: LibraryGridDensity) => void;
  showResolutionBadge: boolean;
  onToggleResolutionBadge: () => void;
  showRatingBadge: boolean;
  onToggleRatingBadge: () => void;
  showYear: boolean;
  onToggleYear: () => void;
  filters: LibraryFilterState;
  onFiltersChange: (next: LibraryFilterState) => void;
  onResetFilters: () => void;
  activeFilterCount: number;
  genres: string[];
}

export default function LibraryToolbar({
  isCatalog,
  viewMode,
  onViewModeChange,
  gridDensity,
  onGridDensityChange,
  showResolutionBadge,
  onToggleResolutionBadge,
  showRatingBadge,
  onToggleRatingBadge,
  showYear,
  onToggleYear,
  filters,
  onFiltersChange,
  onResetFilters,
  activeFilterCount,
  genres,
}: LibraryToolbarProps) {
  const statusOptions = isCatalog
    ? STATUS_FILTER_OPTIONS.filter((o) => o.key !== 'favorite')
    : STATUS_FILTER_OPTIONS;

  return (
    <div className="mb-6 flex flex-col gap-3 bg-card border border-border rounded-xl p-3">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        {/* 视图切换 + 排版密度 */}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="视图模式" className="inline-flex items-center rounded-lg bg-secondary/70 p-0.5 border border-border">
            {([
              { id: 'poster', label: '海报墙', icon: LayoutGrid },
              { id: 'backdrop', label: '横图', icon: RectangleHorizontal },
              { id: 'list', label: '列表', icon: List },
            ] as const).map((v) => {
              const Icon = v.icon;
              const active = viewMode === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onViewModeChange(v.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md transition-colors focus-ring ${
                    active
                      ? 'bg-card text-foreground font-medium shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon size={13} />
                  {v.label}
                </button>
              );
            })}
          </div>

          {viewMode !== 'list' && (
            <div role="group" aria-label="排版密度" className="inline-flex items-center rounded-lg bg-secondary/70 p-0.5 border border-border">
              {([
                { id: 'compact', label: '紧凑' },
                { id: 'standard', label: '标准' },
                { id: 'comfortable', label: '舒展' },
              ] as const).map((d) => {
                const active = gridDensity === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onGridDensityChange(d.id)}
                    className={`px-2 py-1 text-xs rounded-md transition-colors focus-ring ${
                      active
                        ? 'bg-card text-foreground font-medium shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 角标开关 */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <SlidersHorizontal size={12} />
            角标：
          </span>
          <button
            type="button"
            aria-pressed={showResolutionBadge}
            onClick={onToggleResolutionBadge}
            className={`px-2 py-1 rounded-md border transition-colors focus-ring ${
              showResolutionBadge
                ? 'bg-primary/15 text-primary border-primary/30'
                : 'bg-secondary/60 text-muted-foreground border-border hover:text-foreground'
            }`}
          >
            分辨率
          </button>
          <button
            type="button"
            aria-pressed={showRatingBadge}
            onClick={onToggleRatingBadge}
            className={`px-2 py-1 rounded-md border transition-colors focus-ring ${
              showRatingBadge
                ? 'bg-primary/15 text-primary border-primary/30'
                : 'bg-secondary/60 text-muted-foreground border-border hover:text-foreground'
            }`}
          >
            评分
          </button>
          <button
            type="button"
            aria-pressed={showYear}
            onClick={onToggleYear}
            className={`px-2 py-1 rounded-md border transition-colors focus-ring ${
              showYear
                ? 'bg-primary/15 text-primary border-primary/30'
                : 'bg-secondary/60 text-muted-foreground border-border hover:text-foreground'
            }`}
          >
            年份
          </button>
        </div>
      </div>

      {/* 多维排序与筛选 */}
      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
        <div className="inline-flex items-center gap-1">
          <select
            aria-label="排序方式"
            value={filters.sortBy}
            onChange={(e) => {
              const sortBy = e.target.value as SortOptionKey;
              const opt = SORT_OPTIONS.find((o) => o.key === sortBy);
              onFiltersChange({
                ...filters,
                sortBy,
                sortOrder: opt?.defaultOrder ?? filters.sortOrder,
              });
            }}
            className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                按{opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={filters.sortOrder === 'Ascending' ? '升序（点击切换降序）' : '降序（点击切换升序）'}
            title={filters.sortOrder === 'Ascending' ? '升序' : '降序'}
            onClick={() =>
              onFiltersChange({
                ...filters,
                sortOrder: filters.sortOrder === 'Ascending' ? 'Descending' : 'Ascending',
              })
            }
            className="p-1.5 bg-secondary text-foreground border border-border rounded-lg hover:bg-accent transition-colors focus-ring"
          >
            {filters.sortOrder === 'Ascending' ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
          </button>
        </div>

        <select
          aria-label="类型筛选"
          value={filters.genre}
          onChange={(e) => onFiltersChange({ ...filters, genre: e.target.value })}
          className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
        >
          <option value="全部">全部类型</option>
          {genres
            .filter((g) => g !== '全部')
            .map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
        </select>

        <select
          aria-label="观看状态"
          value={filters.status}
          onChange={(e) => onFiltersChange({ ...filters, status: e.target.value as StatusFilterKey })}
          className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
        >
          {statusOptions.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="年代筛选"
          value={filters.yearRange}
          onChange={(e) => onFiltersChange({ ...filters, yearRange: e.target.value as YearRangeKey })}
          className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
        >
          {YEAR_FILTER_OPTIONS.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="评分筛选"
          value={filters.minRating}
          onChange={(e) => onFiltersChange({ ...filters, minRating: e.target.value as MinRatingKey })}
          className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
        >
          {RATING_FILTER_OPTIONS.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>

        {activeFilterCount > 0 && (
          <button
            type="button"
            onClick={onResetFilters}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-primary bg-primary/10 hover:bg-primary/15 border border-primary/20 rounded-lg transition-colors focus-ring"
          >
            <RotateCcw size={12} />
            重置筛选 ({activeFilterCount})
          </button>
        )}
      </div>
    </div>
  );
}
