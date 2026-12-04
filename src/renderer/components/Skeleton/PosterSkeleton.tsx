export function PosterCardSkeleton() {
  return (
    <div className="w-full" aria-hidden="true">
      <div className="aspect-[2/3] bg-muted rounded-lg animate-pulse" />
      <div className="mt-2 space-y-1.5">
        <div className="h-4 bg-muted rounded animate-pulse w-3/4" />
        <div className="h-3 bg-muted rounded animate-pulse w-1/2" />
      </div>
    </div>
  );
}

export default function PosterSkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-x-3 gap-y-4" aria-busy="true" aria-label="加载海报">
      {Array.from({ length: count }).map((_, i) => (
        <PosterCardSkeleton key={i} />
      ))}
    </div>
  );
}
