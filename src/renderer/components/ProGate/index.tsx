import { useCallback } from 'react';
import { Crown } from 'lucide-react';
import type { FeatureId } from '../../../shared/license';
import { guardProFeature, useLicenseStore } from '../../stores/license-store';

export function ProBadge({ showWhenPro = false }: { showWhenPro?: boolean }) {
  const isPro = useLicenseStore((s) => s.status.isPro);
  if (isPro && !showWhenPro) return null;
  return (
    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px] font-medium">
      <Crown size={10} />
      Pro
    </span>
  );
}

export function useProAction(feature: FeatureId) {
  return useCallback(
    <T extends unknown[]>(action: (...args: T) => void) =>
      (...args: T) => {
        if (!guardProFeature(feature)) return;
        action(...args);
      },
    [feature]
  );
}
