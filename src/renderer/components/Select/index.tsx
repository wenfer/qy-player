import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  id?: string;
  ariaLabel?: string;
  value: string;
  options: ReadonlyArray<SelectOption>;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  size?: 'sm' | 'md';
}

export default function Select({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
  className = '',
  size = 'md',
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(() =>
    Math.max(0, options.findIndex((o) => o.value === value))
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const listboxId = `${id ?? generatedId}-listbox`;
  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    setHighlightedIndex(Math.max(0, options.findIndex((o) => o.value === value)));

    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, options, value]);

  const triggerPadding = size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-xs';

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (disabled || options.length === 0) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) {
              setOpen(true);
            } else {
              setHighlightedIndex((i) => (i + 1) % options.length);
            }
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
              setOpen(true);
            } else {
              setHighlightedIndex((i) => (i - 1 + options.length) % options.length);
            }
          } else if (e.key === 'Enter' && open) {
            e.preventDefault();
            const target = options[highlightedIndex];
            if (target) {
              onChange(target.value);
              setOpen(false);
            }
          }
        }}
        className={`inline-flex items-center justify-between gap-2 w-full ${triggerPadding} rounded-lg border border-border bg-secondary/80 text-foreground hover:bg-accent/70 transition-colors focus-ring cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        <span className="truncate">{selected?.label ?? value}</span>
        <ChevronDown
          size={13}
          className={`shrink-0 text-muted-foreground transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="absolute right-0 z-50 mt-1.5 min-w-full w-max max-h-60 overflow-y-auto p-1 rounded-xl border border-border bg-card shadow-xl"
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHighlighted = idx === highlightedIndex;
            return (
              <li
                key={opt.value}
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-primary/15 text-primary font-medium'
                    : isHighlighted
                      ? 'bg-accent text-foreground'
                      : 'text-foreground hover:bg-accent/70'
                }`}
              >
                <span>{opt.label}</span>
                {isSelected && <Check size={12} className="shrink-0 text-primary" />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
