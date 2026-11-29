import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export interface AdvancedSectionProps {
  title: string;
  summary: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

/**
 * 渐进式披露折叠区：首屏仅展示标题与一行摘要，点击后再挂载/展开详细设置，
 * 减少设置页的视觉信息密度与新手使用门槛。
 */
export default function AdvancedSection({
  title,
  summary,
  defaultOpen = false,
  children,
}: AdvancedSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-accent/50 transition-colors focus-ring"
      >
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{title}</div>
          <p className="text-xs text-muted-foreground mt-0.5 truncate">{summary}</p>
        </div>
        <ChevronDown
          size={16}
          className={`text-muted-foreground flex-shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
      {open && (
        <div className="p-4 pt-3 border-t border-border/60 flex flex-col gap-3">
          {children}
        </div>
      )}
    </div>
  );
}
