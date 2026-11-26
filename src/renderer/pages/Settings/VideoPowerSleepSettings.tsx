import { useCallback, useEffect, useState } from 'react';
import { Headphones, Moon, Timer } from 'lucide-react';
import { useSleepTimerStore, formatRemaining } from '../../stores/sleep-timer-store';
import { useToastStore } from '../../stores/toast-store';
import { readSetting } from '../../utils/read-setting';

const VIDEO_SLEEP_OPTIONS: Array<{ value: number | 'end-of-item'; label: string }> = [
  { value: 0, label: '关闭' },
  { value: 'end-of-item', label: '播完本集' },
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 60, label: '1 小时' },
  { value: 90, label: '1.5 小时' },
];

export default function VideoPowerSleepSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const sleep = useSleepTimerStore();
  const [countdownSec, setCountdownSec] = useState(5);
  const [defaultIntroSec, setDefaultIntroSec] = useState(0);
  const [defaultOutroSec, setDefaultOutroSec] = useState(0);
  const [audioOnlyActive, setAudioOnlyActive] = useState(false);
  const [hasActiveVideo, setHasActiveVideo] = useState(false);

  useEffect(() => {
    if (typeof window.electronAPI?.getSettings !== 'function') return;
    let cancelled = false;
    (async () => {
      try {
        const [cd, intro, outro] = await Promise.all([
          readSetting<unknown>('playback.autoNextCountdownSec'),
          readSetting<unknown>('playback.defaultIntroSec'),
          readSetting<unknown>('playback.defaultOutroSec'),
        ]);
        if (cancelled) return;
        if (typeof cd === 'number' && Number.isFinite(cd)) {
          setCountdownSec(Math.min(15, Math.max(3, Math.round(cd))));
        }
        if (typeof intro === 'number' && Number.isFinite(intro)) {
          setDefaultIntroSec(Math.min(300, Math.max(0, Math.round(intro))));
        }
        if (typeof outro === 'number' && Number.isFinite(outro)) {
          setDefaultOutroSec(Math.min(300, Math.max(0, Math.round(outro))));
        }
      } catch {
        // ignore defaults
      }
      if (typeof window.electronAPI?.getAudioOnlyMode === 'function') {
        try {
          const res = (await window.electronAPI.getAudioOnlyMode()) as {
            ok: boolean;
            data?: { active: boolean; hasActiveVideo?: boolean };
          };
          if (!cancelled && res?.ok && res.data) {
            setAudioOnlyActive(res.data.active);
            setHasActiveVideo(Boolean(res.data.hasActiveVideo));
          }
        } catch {
          // ignore
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const updateNumberSetting = useCallback(
    async (
      key: 'playback.autoNextCountdownSec' | 'playback.defaultIntroSec' | 'playback.defaultOutroSec',
      raw: number,
      min: number,
      max: number,
      setter: (v: number) => void,
      msg: string
    ) => {
      const clamped = Math.min(max, Math.max(min, Math.round(Number.isFinite(raw) ? raw : min)));
      setter(clamped);
      try {
        await window.electronAPI.setSettings(key, clamped);
        addToast(msg, 'success');
      } catch {
        addToast('设置保存失败', 'error');
      }
    },
    [addToast]
  );

  const toggleAudioOnly = useCallback(async () => {
    if (typeof window.electronAPI?.setAudioOnlyMode !== 'function') return;
    const next = !audioOnlyActive;
    try {
      const res = (await window.electronAPI.setAudioOnlyMode(next)) as {
        ok: boolean;
        data?: { active: boolean };
        error?: { message: string };
      };
      if (res?.ok && res.data) {
        setAudioOnlyActive(res.data.active);
        addToast(res.data.active ? '已进入纯听剧省电模式（已隐藏视频画面）' : '已恢复视频画面播放', 'success');
      } else {
        addToast(res?.error?.message ?? '当前无正在播放的影视内容', 'info');
      }
    } catch {
      addToast('切换纯听剧模式失败', 'error');
    }
  }, [audioOnlyActive, addToast]);

  return (
    <>
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Timer size={15} className="text-muted-foreground" />
          <div>
            <span className="text-sm font-medium">连播倒计时与全局片头/片尾跳过时长</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              倒计时期间会在 MPV 画面内每秒刷新提示（按 Esc 取消、Enter 立即切集）。
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">连播倒计时（3~15 秒）</span>
            <input
              type="number"
              min={3}
              max={15}
              value={countdownSec}
              onChange={(e) =>
                void updateNumberSetting(
                  'playback.autoNextCountdownSec',
                  Number(e.target.value),
                  3,
                  15,
                  setCountdownSec,
                  '已更新连播倒计时秒数'
                )
              }
              aria-label="连播倒计时秒数"
              className="px-2.5 py-1.5 rounded-lg bg-secondary border border-border text-foreground focus-ring"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">全局默认片头时长（秒，0=仅用服务器）</span>
            <input
              type="number"
              min={0}
              max={300}
              value={defaultIntroSec}
              onChange={(e) =>
                void updateNumberSetting(
                  'playback.defaultIntroSec',
                  Number(e.target.value),
                  0,
                  300,
                  setDefaultIntroSec,
                  '已更新全局默认片头跳过时长'
                )
              }
              aria-label="全局默认片头时长"
              className="px-2.5 py-1.5 rounded-lg bg-secondary border border-border text-foreground focus-ring"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">全局默认片尾时长（秒，0=仅用服务器）</span>
            <input
              type="number"
              min={0}
              max={300}
              value={defaultOutroSec}
              onChange={(e) =>
                void updateNumberSetting(
                  'playback.defaultOutroSec',
                  Number(e.target.value),
                  0,
                  300,
                  setDefaultOutroSec,
                  '已更新全局默认片尾跳过时长'
                )
              }
              aria-label="全局默认片尾时长"
              className="px-2.5 py-1.5 rounded-lg bg-secondary border border-border text-foreground focus-ring"
            />
          </label>
        </div>
      </div>

      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Moon size={15} className="text-muted-foreground" />
            <div>
              <span className="text-sm font-medium">影视睡眠定时</span>
              <p className="text-xs text-muted-foreground mt-0.5">
                支持播完本集后自动停播并阻断自动连播；亦可在 MPV 内按 Z 键调整。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {VIDEO_SLEEP_OPTIONS.map((opt) => {
              const active =
                opt.value === 0
                  ? !sleep.active
                  : opt.value === 'end-of-item'
                    ? sleep.active && sleep.mode === 'end-of-item'
                    : sleep.active && sleep.minutes === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => void useSleepTimerStore.getState().setMinutes(opt.value)}
                  aria-pressed={active}
                  className={`px-2.5 py-1 rounded-lg text-xs border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary border-border text-foreground hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        {sleep.active && (
          <div className="flex items-center justify-between text-xs pt-2 border-t border-border/60">
            <span className="text-muted-foreground">
              {sleep.mode === 'end-of-item' ? '将在当前剧集播放结束后自动停止' : `剩余 ${formatRemaining(sleep.remainingMs)}`}
            </span>
            <button
              type="button"
              onClick={() => void useSleepTimerStore.getState().setMinutes(0)}
              className="px-2 py-0.5 border border-border rounded hover:bg-accent focus-ring"
            >
              取消定时
            </button>
          </div>
        )}

        <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Headphones size={15} className="text-muted-foreground" />
            <div>
              <span className="text-sm font-medium">纯听剧省电模式</span>
              <p className="text-xs text-muted-foreground mt-0.5">
                动态关闭视频解码与画面窗口（vid=no），仅保留音频与 10s 进度保存，可随时一键恢复视频画面。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void toggleAudioOnly()}
            disabled={!hasActiveVideo && !audioOnlyActive}
            className={`px-3 py-1.5 text-xs rounded-lg border transition-colors focus-ring disabled:opacity-50 flex-shrink-0 ${
              audioOnlyActive
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-secondary border-border hover:bg-accent'
            }`}
          >
            {audioOnlyActive ? '恢复视频画面' : '进入纯听剧模式'}
          </button>
        </div>
      </div>
    </>
  );
}
