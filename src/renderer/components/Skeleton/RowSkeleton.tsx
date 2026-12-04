import { PosterCardSkeleton } from './PosterSkeleton';

interface RowSkeletonProps {
  count?: number;
}

export default function RowSkeleton({ count = 6 }: RowSkeletonProps) {
  return (
    <div className="mb-8" aria-busy="true" aria-label="加载内容行">
      <div className="h-6 bg-muted rounded animate-pulse w-32 mb-4" />
      <div className="flex flex-wrap gap-3">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="w-[110px] sm:w-[120px] md:w-[130px] flex-shrink-0">
            <PosterCardSkeleton />
          </div>
        ))}
      </div>
    </div>
  );
}
