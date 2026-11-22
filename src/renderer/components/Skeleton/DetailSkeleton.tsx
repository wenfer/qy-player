export default function DetailSkeleton() {
  return (
    <div className="min-h-screen" aria-busy="true" aria-label="加载详情">
      <div className="flex gap-6">
        {/* Poster */}
        <div className="flex-shrink-0 w-[170px] md:w-[200px]">
          <div className="aspect-[2/3] bg-muted rounded-lg animate-pulse" />
          <div className="mt-4 h-11 bg-muted rounded-xl animate-pulse" />
          <div className="mt-2 h-9 bg-muted rounded-lg animate-pulse" />
        </div>
        {/* Info */}
        <div className="flex-1 space-y-4">
          <div className="h-9 bg-muted rounded-lg animate-pulse w-1/2" />
          <div className="flex gap-3">
            <div className="h-5 bg-muted rounded animate-pulse w-16" />
            <div className="h-5 bg-muted rounded animate-pulse w-12" />
            <div className="h-5 bg-muted rounded animate-pulse w-20" />
          </div>
          <div className="space-y-2 pt-2">
            <div className="h-4 bg-muted rounded animate-pulse w-full" />
            <div className="h-4 bg-muted rounded animate-pulse w-5/6" />
            <div className="h-4 bg-muted rounded animate-pulse w-3/4" />
          </div>
        </div>
      </div>
    </div>
  );
}
