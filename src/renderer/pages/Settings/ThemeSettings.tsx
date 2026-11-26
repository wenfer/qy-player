import { Monitor, Moon, Sun } from 'lucide-react';
import { useThemeStore, type ThemeMode } from '../../stores/theme-store';
import { useToastStore } from '../../stores/toast-store';

const OPTIONS: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
];

export default function ThemeSettings() {
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const addToast = useToastStore((s) => s.addToast);

  const handleSelect = async (next: ThemeMode): Promise<void> => {
    await setTheme(next);
    const label = OPTIONS.find((o) => o.value === next)?.label ?? next;
    addToast(`外观主题已切换为「${label}」`, 'success');
  };

  return (
    <div className="flex flex-col gap-2 bg-card border border-border rounded-xl p-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <span className="text-sm font-medium">外观主题</span>
          <p className="text-xs text-muted-foreground mt-0.5">
            支持浅色、深色或跟随操作系统自动切换；桌面歌词透明浮窗不受背景色影响。
          </p>
        </div>
        <div role="radiogroup" aria-label="外观主题" className="flex flex-wrap gap-1.5">
          {OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void handleSelect(opt.value)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                  active
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-secondary text-foreground border-border hover:bg-accent'
                }`}
              >
                <Icon size={12} />
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
