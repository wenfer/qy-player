import { useEffect, useState } from 'react';
import { MessageSquareQuote, Star } from 'lucide-react';

interface DoubanLookupData {
  id: string;
  title: string;
  ratingValue: number | null;
  ratingCount: number | null;
  shortComments: string[];
}

/**
 * 详情页豆瓣评分与短评展示组件（QYP4-025）：
 * 仅当实验插件在设置中显式开启时查询，默认关闭状态下完全静默渲染 null。
 */
export default function DoubanInsightBadge({ title, year }: { title: string; year?: number }) {
  const [data, setData] = useState<DoubanLookupData | null>(null);
  const [openComments, setOpenComments] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!title.trim() || typeof window.electronAPI?.lookupDouban !== 'function') return;
    void window.electronAPI
      .lookupDouban({ title, year })
      .then((res) => {
        if (cancelled) return;
        const typed = res as { ok?: boolean; data?: DoubanLookupData | null };
        if (typed?.ok && typed.data) setData(typed.data);
        else setData(null);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [title, year]);

  if (!data) return null;

  return (
    <div className="mt-3 p-3 bg-card/70 border border-border rounded-lg text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-emerald-500">豆瓣评分</span>
          {data.ratingValue !== null ? (
            <span className="inline-flex items-center gap-1 font-semibold text-foreground">
              <Star size={12} className="fill-emerald-500 text-emerald-500" />
              {data.ratingValue.toFixed(1)}
              {data.ratingCount ? (
                <span className="text-[10px] text-muted-foreground font-normal">
                  ({data.ratingCount} 人评价)
                </span>
              ) : null}
            </span>
          ) : (
            <span className="text-muted-foreground">暂无评分</span>
          )}
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">实验插件</span>
        </div>
        {data.shortComments.length > 0 && (
          <button
            type="button"
            onClick={() => setOpenComments((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border hover:bg-accent focus-ring"
          >
            <MessageSquareQuote size={12} />
            {openComments ? '收起短评' : `查看短评 (${data.shortComments.length})`}
          </button>
        )}
      </div>
      {openComments && data.shortComments.length > 0 && (
        <ul className="space-y-1.5 pt-1 border-t border-border/60 text-muted-foreground">
          {data.shortComments.map((comment, idx) => (
            <li key={idx} className="leading-relaxed">
              · {comment}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
