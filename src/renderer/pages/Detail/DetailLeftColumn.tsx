import type { ReactNode } from 'react';
import { ChevronDown, Download, Film, Loader2, Play } from 'lucide-react';
import { QUALITY_PRESETS, type QualityPresetId } from '../../../shared/quality-presets';
import type { rankMediaVersions } from '../../../shared/media-version';
import type { ResumeTarget } from '../../../shared/types/playback';
import ExternalCastActions from '../../components/ExternalCastActions';
import { useToastStore } from '../../stores/toast-store';
import EpisodeSwitchButtons from './EpisodeSwitchButtons';
import SeriesResumeButton from './SeriesResumeButton';
import { SkipOverrideTrigger } from './SkipOverrideDialog';

export interface DetailLeftColumnProps {
  itemId: string;
  title: string;
  itemType: string;
  seriesId?: string;
  seriesName?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  posterUrl?: string;
  typeBadge?: { icon: ReactNode; label: string };
  versionRanking: ReturnType<typeof rankMediaVersions> | null;
  selectedMediaSourceId?: string;
  onSelectMediaSourceId: (id: string) => void;
  qualityPreset: QualityPresetId;
  onChangeQualityPreset: (preset: QualityPresetId) => void;
  serverType: string;
  serverId: number;
  isStarting: boolean;
  startingMode?: 'direct' | 'transcode' | null;
  resolveResumeTarget: () => Promise<ResumeTarget | null>;
  resumeRefreshTrigger?: number;
  onPlay: (
    itemId?: string,
    mediaSourceId?: string,
    mode?: 'direct' | 'transcode',
    startPosition?: number
  ) => void | Promise<void>;
  onOpenSkipDialog: () => void;
  skipTriggerRef: React.RefObject<HTMLButtonElement>;
}

export default function DetailLeftColumn({
  itemId,
  title,
  itemType,
  seriesId,
  seriesName,
  seasonNumber,
  episodeNumber,
  posterUrl,
  typeBadge,
  versionRanking,
  selectedMediaSourceId,
  onSelectMediaSourceId,
  qualityPreset,
  onChangeQualityPreset,
  serverType,
  serverId,
  isStarting,
  startingMode,
  resolveResumeTarget,
  resumeRefreshTrigger,
  onPlay,
  onOpenSkipDialog,
  skipTriggerRef,
}: DetailLeftColumnProps) {
  const addToast = useToastStore((s) => s.addToast);
  const selectedVersion =
    versionRanking?.ranked.find((v) => v.spec.id === selectedMediaSourceId) ??
    versionRanking?.ranked[0];

  return (
    <div className="flex-shrink-0 w-[170px] md:w-[200px]">
      <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-card border border-border">
        {typeBadge && (
          <div className="absolute top-2 left-2 z-10 flex items-center gap-1 px-2 py-1 bg-black/80 text-white text-[10px] font-medium rounded-md">
            {typeBadge.icon}
            {typeBadge.label}
          </div>
        )}
        {posterUrl ? (
          <img src={posterUrl} alt={title} className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Film size={48} className="text-muted-foreground/30" />
          </div>
        )}
      </div>

      {itemType !== 'Series' && versionRanking && versionRanking.ranked.length > 1 && (
        <div className="mt-4 bg-card border border-border rounded-lg p-2.5" data-testid="version-selector">
          <div className="flex items-center justify-between gap-1 mb-1.5">
            <label htmlFor="detail-version-select" className="text-[11px] font-medium text-muted-foreground">
              片源版本 ({versionRanking.ranked.length})
            </label>
            {selectedVersion?.badgeLabel && (
              <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-medium">
                {selectedVersion.badgeLabel}
              </span>
            )}
          </div>
          <div className="relative">
            <select
              id="detail-version-select"
              aria-label="选择片源版本"
              value={selectedVersion?.spec.id ?? ''}
              onChange={(e) => onSelectMediaSourceId(e.target.value)}
              className="appearance-none w-full pr-7 bg-secondary/80 hover:bg-accent/70 transition-colors text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
            >
              {versionRanking.ranked.map((v) => (
                <option key={v.spec.id} value={v.spec.id}>
                  {v.isRecommended ? '[推荐] ' : ''}
                  {v.spec.name}
                </option>
              ))}
            </select>
            <ChevronDown
              size={13}
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
          </div>
          {selectedVersion && (
            <p className="text-[10px] text-muted-foreground mt-1.5 leading-relaxed break-words">
              {selectedVersion.spec.summary}
            </p>
          )}
        </div>
      )}

      {itemType !== 'BoxSet' && (
        <div className="mt-3 bg-card border border-border rounded-lg p-2.5">
          <label htmlFor="detail-quality-select" className="block text-[11px] font-medium text-muted-foreground mb-1.5">
            清晰度 / 转码档位
          </label>
          <div className="relative">
            <select
              id="detail-quality-select"
              aria-label="清晰度档位"
              value={qualityPreset}
              onChange={(e) => {
                const next = e.target.value as QualityPresetId;
                onChangeQualityPreset(next);
                if (
                  typeof window.electronAPI?.getMediaContext === 'function' &&
                  typeof window.electronAPI?.setPlaybackQuality === 'function'
                ) {
                  void (async () => {
                    try {
                      const snap = await window.electronAPI.getMediaContext();
                      const sameMedia =
                        snap &&
                        (snap.mediaId === itemId ||
                          (itemType === 'Series' && snap.seriesName === title));
                      if (!sameMedia) return;
                      const res = await window.electronAPI.setPlaybackQuality(next);
                      if (res && !res.ok) {
                        addToast(res.error?.message || '切换清晰度失败', 'error');
                      } else {
                        addToast('正在切换播放清晰度...', 'info');
                      }
                    } catch {
                      // ignore
                    }
                  })();
                }
              }}
              className="appearance-none w-full pr-7 bg-secondary/80 hover:bg-accent/70 transition-colors text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
            >
              {QUALITY_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
            <ChevronDown
              size={13}
              className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
          </div>
        </div>
      )}

      {itemType === 'Series' ? (
        <div className="mt-4">
          <SeriesResumeButton
            resolve={resolveResumeTarget}
            refreshTrigger={resumeRefreshTrigger}
            isStarting={isStarting}
            onPlay={(target) =>
              void onPlay(
                String(target.itemId),
                undefined,
                undefined,
                target.position > 0 ? Math.floor(target.position) : 0
              )
            }
          />
          <EpisodeSwitchButtons />
        </div>
      ) : (
        <button
          onClick={() => void onPlay(undefined, selectedMediaSourceId)}
          disabled={isStarting}
          className="w-full mt-4 flex items-center justify-center gap-2 px-5 py-3 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors focus-ring font-medium text-sm shadow-xs disabled:opacity-85 disabled:pointer-events-none"
        >
          {isStarting ? (
            <>
              <Loader2 size={16} className="animate-spin" />
              {startingMode === 'transcode' ? '正在准备转码…' : '正在启动播放…'}
            </>
          ) : (
            <>
              <Play size={16} fill="currentColor" />
              立即播放
            </>
          )}
        </button>
      )}

      {itemType === 'Series' && Number.isInteger(serverId) && (
        <SkipOverrideTrigger onClick={onOpenSkipDialog} returnFocusRef={skipTriggerRef} />
      )}
      {Number.isInteger(serverId) && (
        <ExternalCastActions
          mediaRef={{
            provider: serverType === 'jellyfin' ? 'jellyfin' : 'emby',
            serverId,
            itemId,
          }}
          title={title}
          mediaSourceId={selectedMediaSourceId}
        />
      )}
      {Number.isInteger(serverId) && itemType !== 'Series' && (
        <button
          type="button"
          onClick={async () => {
            const res = (await window.electronAPI.enqueueDownloads?.([
              {
                ref: {
                  provider: serverType === 'jellyfin' ? 'jellyfin' : 'emby',
                  serverId,
                  itemId,
                },
                title,
                seriesId,
                seriesName,
                seasonNumber,
                episodeNumber,
                mediaSourceId: selectedMediaSourceId,
              },
            ])) as { ok?: boolean; data?: { enqueued?: unknown[] }; error?: { message: string } };
            if (res?.ok) {
              addToast(
                (res.data?.enqueued?.length ?? 0) > 0
                  ? `已加入离线下载队列：${title}`
                  : `${title} 已在缓存队列或已缓存`,
                'success'
              );
            } else {
              addToast(res?.error?.message ?? '加入离线队列失败', 'error');
            }
          }}
          className="w-full mt-2 flex items-center justify-center gap-1.5 px-3 py-2 bg-card text-foreground font-medium border border-border shadow-xs rounded-lg hover:bg-accent text-xs focus-ring"
        >
          <Download size={13} />
          离线缓存
        </button>
      )}
    </div>
  );
}
