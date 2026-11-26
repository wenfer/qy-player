import { useEffect, useMemo, useState } from 'react';
import { Keyboard, X } from 'lucide-react';
import { buildShortcutCheatsheet } from '../../../shared/shortcut-cheatsheet';
import { readSetting } from '../../utils/read-setting';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export default function ShortcutCheatsheetModal() {
  const [open, setOpen] = useState(false);
  const [globalOverrides, setGlobalOverrides] = useState<Record<string, string>>({});
  const [mpvOverrides, setMpvOverrides] = useState<Record<string, string>>({});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditableElement(e.target)) {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open || typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    Promise.all([readSetting<unknown>('shortcuts'), readSetting<unknown>('mpv-shortcuts')])
      .then(([g, m]) => {
        if (cancelled) return;
        setGlobalOverrides(typeof g === 'object' && g !== null ? (g as Record<string, string>) : {});
        setMpvOverrides(typeof m === 'object' && m !== null ? (m as Record<string, string>) : {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const entries = useMemo(
    () => buildShortcutCheatsheet({ globalOverrides, mpvOverrides, isMac }),
    [globalOverrides, mpvOverrides, isMac]
  );

  if (!open) return null;

  const groups = ['全局快捷键', 'MPV 播放快捷键', 'MPV 扩展与菜单'] as const;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快捷键速查表"
        className="w-full max-w-2xl max-h-[82vh] flex flex-col bg-card border border-border rounded-xl shadow-2xl overflow-hidden text-foreground"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-primary" />
            <h2 className="text-sm font-semibold">快捷键速查表（按 ? 开关）</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭速查表"
            className="p-1 rounded hover:bg-accent text-muted-foreground focus-ring"
          >
            <X size={15} />
          </button>
        </div>
        <div className="p-4 overflow-y-auto space-y-5 text-xs">
          {groups.map((grp) => (
            <div key={grp}>
              <h3 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                {grp}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {entries
                  .filter((e) => e.group === grp)
                  .map((e) => (
                    <div
                      key={`${e.group}:${e.label}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-secondary/40 border border-border/60"
                    >
                      <span className="truncate">{e.label}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[11px] flex-shrink-0">
                        {e.keys}
                      </kbd>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
