import { useCallback, useEffect, useState } from 'react';
import { Cast, Copy, ExternalLink, Loader2, RefreshCw, Square, X } from 'lucide-react';
import type { MediaRef } from '../../../shared/types/catalog';
import { useToastStore } from '../../stores/toast-store';
import { guardProFeature, isLicenseRequiredError, useLicenseStore } from '../../stores/license-store';

export interface ExternalCastActionsProps {
  mediaRef: MediaRef;
  title?: string;
  mediaSourceId?: string;
  startPosition?: number;
  disabled?: boolean;
}

interface ExternalPlayerItem {
  id: 'vlc' | 'iina' | 'potplayer' | 'celluloid' | 'smplayer' | 'mpv' | 'custom';
  name: string;
  path: string | null;
  available: boolean;
  isCustom?: boolean;
}

interface DlnaDeviceItem {
  udn: string;
  friendlyName: string;
  location: string;
  controlUrl: string;
  manufacturer?: string;
  modelName?: string;
}

interface ResolvedPlayPayload {
  url: string;
  streamSessionId?: string;
  startPosition: number;
  mediaContext: {
    title?: string;
  };
}

/**
 * 详情页公共操作组（QYP4-019）：复制串流直链、呼出系统外部播放器、局域网 DLNA 投屏。
 */
export default function ExternalCastActions({
  mediaRef,
  title,
  mediaSourceId,
  startPosition,
  disabled = false,
}: ExternalCastActionsProps) {
  const addToast = useToastStore((s) => s.addToast);
  const isPro = useLicenseStore((s) => s.status.isPro);
  const [busyAction, setBusyAction] = useState<'copy' | 'launch' | 'cast' | null>(null);
  const [playersOpen, setPlayersOpen] = useState(false);
  const [players, setPlayers] = useState<ExternalPlayerItem[]>([]);
  const [customPath, setCustomPath] = useState('');

  const [dlnaOpen, setDlnaOpen] = useState(false);
  const [dlnaLoading, setDlnaLoading] = useState(false);
  const [dlnaError, setDlnaError] = useState<string | null>(null);
  const [dlnaDevices, setDlnaDevices] = useState<DlnaDeviceItem[]>([]);
  const [activeCastControlUrl, setActiveCastControlUrl] = useState<string | null>(null);

  const resolveDirectTarget = useCallback(async (): Promise<ResolvedPlayPayload | null> => {
    const res = (await window.electronAPI.resolvePlayback(mediaRef, {
      mode: 'direct',
      ...(mediaSourceId ? { mediaSourceId } : {}),
    })) as { ok: boolean; data?: ResolvedPlayPayload; error?: { message: string } };
    if (!res.ok || !res.data) {
      addToast(res.error?.message ?? '无法获取媒体直链', 'error');
      return null;
    }
    return res.data;
  }, [mediaRef, mediaSourceId, addToast]);

  const handleCopyUrl = useCallback(async () => {
    setBusyAction('copy');
    try {
      const target = await resolveDirectTarget();
      if (!target) return;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(target.url);
      }
      addToast(
        target.streamSessionId ? '已复制直链（WebDAV 等私有源在外部访问时需附带账号凭据）' : '已复制串流直链',
        target.streamSessionId ? 'warning' : 'success'
      );
    } catch {
      addToast('复制直链失败', 'error');
    } finally {
      setBusyAction(null);
    }
  }, [resolveDirectTarget, addToast]);

  const loadPlayers = useCallback(async () => {
    try {
      const res = (await window.electronAPI.listExternalPlayers()) as {
        ok: boolean;
        data?: ExternalPlayerItem[];
      };
      if (res.ok && Array.isArray(res.data)) {
        setPlayers(res.data);
        const existingCustom = res.data.find((p) => p.isCustom && p.path)?.path;
        if (existingCustom) setCustomPath(existingCustom);
      }
    } catch {
      addToast('探测外部播放器失败', 'error');
    }
  }, [addToast]);

  const handleTogglePlayers = useCallback(() => {
    setDlnaOpen(false);
    setPlayersOpen((prev) => {
      const next = !prev;
      if (next) void loadPlayers();
      return next;
    });
  }, [loadPlayers]);

  const handleLaunchPlayer = useCallback(
    async (playerId: ExternalPlayerItem['id'], explicitCustomPath?: string) => {
      setBusyAction('launch');
      try {
        const target = await resolveDirectTarget();
        if (!target) return;
        const res = (await window.electronAPI.launchExternalPlayer({
          playerId,
          ...(explicitCustomPath ? { customPath: explicitCustomPath } : {}),
          url: target.url,
          startPosition: startPosition ?? target.startPosition,
          title: title ?? target.mediaContext.title,
          ...(target.streamSessionId ? { streamSessionId: target.streamSessionId } : {}),
        })) as { ok: boolean; error?: { message: string } };
        if (res.ok) {
          addToast('已拉起外部播放器', 'success');
          setPlayersOpen(false);
        } else {
          addToast(res.error?.message ?? '拉起外部播放器失败', 'error');
        }
      } catch {
        addToast('拉起外部播放器失败', 'error');
      } finally {
        setBusyAction(null);
      }
    },
    [resolveDirectTarget, startPosition, title, addToast]
  );

  const discoverDevices = useCallback(async () => {
    if (!guardProFeature('dlna-cast')) return;
    setDlnaLoading(true);
    setDlnaError(null);
    try {
      const res = (await window.electronAPI.discoverDlnaDevices(2500)) as {
        ok: boolean;
        data?: DlnaDeviceItem[];
        error?: { code?: string; message: string; details?: { feature?: unknown } };
      };
      const gateFeat = isLicenseRequiredError(res);
      if (gateFeat) {
        setDlnaOpen(false);
        useLicenseStore.getState().openModal(gateFeat);
        return;
      }
      if (res.ok && Array.isArray(res.data)) {
        setDlnaDevices(res.data);
      } else {
        setDlnaError(res.error?.message ?? '扫描局域网设备失败');
      }
    } catch {
      setDlnaError('扫描局域网设备失败');
    } finally {
      setDlnaLoading(false);
    }
  }, []);

  const handleToggleDlna = useCallback(() => {
    if (!guardProFeature('dlna-cast')) return;
    setPlayersOpen(false);
    setDlnaOpen((prev) => {
      const next = !prev;
      if (next) void discoverDevices();
      return next;
    });
  }, [discoverDevices]);

  const handleCastToDevice = useCallback(
    async (device: DlnaDeviceItem) => {
      if (!guardProFeature('dlna-cast')) return;
      setBusyAction('cast');
      try {
        const target = await resolveDirectTarget();
        if (!target) return;
        const res = (await window.electronAPI.castToDlna({
          controlUrl: device.controlUrl,
          url: target.url,
          title: title ?? target.mediaContext.title,
          ...(target.streamSessionId ? { streamSessionId: target.streamSessionId } : {}),
        })) as { ok: boolean; error?: { code?: string; message: string; details?: { feature?: unknown } } };
        const gateFeat = isLicenseRequiredError(res);
        if (gateFeat) {
          setDlnaOpen(false);
          useLicenseStore.getState().openModal(gateFeat);
          return;
        }
        if (res.ok) {
          setActiveCastControlUrl(device.controlUrl);
          addToast(`已推送到 ${device.friendlyName}`, 'success');
        } else {
          addToast(res.error?.message ?? 'DLNA 投屏失败', 'error');
        }
      } catch {
        addToast('DLNA 投屏失败', 'error');
      } finally {
        setBusyAction(null);
      }
    },
    [resolveDirectTarget, title, addToast]
  );

  const handleStopCast = useCallback(async () => {
    setBusyAction('cast');
    try {
      const res = (await window.electronAPI.stopDlnaCast(activeCastControlUrl ?? undefined)) as {
        ok: boolean;
        error?: { message: string };
      };
      if (res.ok) {
        setActiveCastControlUrl(null);
        addToast('已停止投屏', 'info');
      } else {
        addToast(res.error?.message ?? '停止投屏失败', 'error');
      }
    } finally {
      setBusyAction(null);
    }
  }, [activeCastControlUrl, addToast]);

  useEffect(() => {
    if (!isPro) setDlnaOpen(false);
  }, [isPro]);

  useEffect(() => {
    if (!playersOpen && !dlnaOpen) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setPlayersOpen(false);
        setDlnaOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playersOpen, dlnaOpen]);

  return (
    <div className="mt-2 space-y-2 relative">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handleCopyUrl()}
          disabled={disabled || busyAction !== null}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-card border border-border rounded-lg hover:bg-accent transition-colors focus-ring disabled:opacity-50"
          title="复制当前媒体直链到剪贴板"
        >
          <Copy size={12} />
          复制直链
        </button>

        <button
          type="button"
          onClick={handleTogglePlayers}
          disabled={disabled || busyAction !== null}
          aria-expanded={playersOpen}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-card border border-border rounded-lg hover:bg-accent transition-colors focus-ring disabled:opacity-50"
        >
          <ExternalLink size={12} />
          外部播放器
        </button>

        {isPro && (
          <button
            type="button"
            onClick={handleToggleDlna}
            disabled={disabled || busyAction !== null}
            aria-expanded={dlnaOpen}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-card border border-border rounded-lg hover:bg-accent transition-colors focus-ring disabled:opacity-50"
          >
            <Cast size={12} />
            DLNA 投屏
          </button>
        )}
      </div>

      {playersOpen && (
        <div
          role="region"
          aria-label="选择外部播放器"
          className="p-2.5 bg-card border border-border rounded-lg shadow-sm space-y-2 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">系统外部播放器</span>
            <button
              type="button"
              onClick={() => setPlayersOpen(false)}
              aria-label="关闭外部播放器面板"
              className="p-0.5 text-muted-foreground hover:text-foreground focus-ring rounded"
            >
              <X size={13} />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {players.filter((p) => p.available).map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleLaunchPlayer(p.id, p.isCustom ? p.path ?? undefined : undefined)}
                className="px-2.5 py-1 rounded-md bg-secondary text-foreground border border-border hover:bg-accent focus-ring"
              >
                {p.name}
              </button>
            ))}
            {players.every((p) => !p.available) && (
              <span className="text-muted-foreground">未自动检测到常见外部播放器，可在下方指定可执行路径：</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="自定义播放器路径，如 /usr/bin/vlc"
              aria-label="自定义外部播放器路径"
              className="flex-1 min-w-0 px-2 py-1 text-xs bg-background border border-border rounded-md focus-ring"
            />
            <button
              type="button"
              disabled={!customPath.trim() || busyAction !== null}
              onClick={async () => {
                const trimmed = customPath.trim();
                await window.electronAPI.setSettings('playback.externalPlayerPath', trimmed);
                await handleLaunchPlayer('custom', trimmed);
              }}
              className="px-2.5 py-1 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 focus-ring disabled:opacity-50"
            >
              拉起
            </button>
          </div>
        </div>
      )}

      {isPro && dlnaOpen && (
        <div
          role="region"
          aria-label="DLNA 投屏设备"
          className="p-2.5 bg-card border border-border rounded-lg shadow-sm space-y-2 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">局域网 DLNA 设备</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void discoverDevices()}
                disabled={dlnaLoading}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] bg-secondary border border-border rounded hover:bg-accent focus-ring"
              >
                {dlnaLoading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                刷新
              </button>
              <button
                type="button"
                onClick={() => setDlnaOpen(false)}
                aria-label="关闭 DLNA 面板"
                className="p-0.5 text-muted-foreground hover:text-foreground focus-ring rounded"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {dlnaLoading && (
            <div className="flex items-center gap-1.5 text-muted-foreground py-1">
              <Loader2 size={13} className="animate-spin" />
              <span>正在扫描局域网电视 / 盒子...</span>
            </div>
          )}

          {!dlnaLoading && dlnaError && (
            <div role="alert" className="text-destructive flex items-center justify-between gap-2">
              <span>{dlnaError}</span>
              <button
                type="button"
                onClick={() => void discoverDevices()}
                className="underline focus-ring"
              >
                重试
              </button>
            </div>
          )}

          {!dlnaLoading && !dlnaError && dlnaDevices.length === 0 && (
            <p className="text-muted-foreground">未发现支持 DLNA / UPnP 的电视或机顶盒，请确保在同一局域网内。</p>
          )}

          {!dlnaLoading && !dlnaError && dlnaDevices.length > 0 && (
            <ul className="space-y-1.5">
              {dlnaDevices.map((d) => {
                const isActive = activeCastControlUrl === d.controlUrl;
                return (
                  <li
                    key={d.udn}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 bg-background border border-border rounded-md"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{d.friendlyName}</div>
                      {d.modelName && <div className="text-[11px] text-muted-foreground truncate">{d.modelName}</div>}
                    </div>
                    {isActive ? (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleStopCast()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-destructive text-destructive-foreground rounded-md focus-ring"
                      >
                        <Square size={11} />
                        停止投屏
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleCastToDevice(d)}
                        className="px-2.5 py-1 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 focus-ring"
                      >
                        投屏
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
