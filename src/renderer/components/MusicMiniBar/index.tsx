import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Disc3,
  Heart,
  ListMusic,
  Mic2,
  Minimize2,
  Moon,
  Music2,
  X,
} from 'lucide-react';
import {
  attachMusicMpvBridge,
  useMusicPlaybackStore,
} from '../../stores/music-playback-store';
import { useCompactModeStore } from '../../stores/compact-mode-store';
import { useSleepTimerStore, formatRemaining } from '../../stores/sleep-timer-store';
import { useToastStore } from '../../stores/toast-store';
import { readSetting } from '../../utils/read-setting';
import { formatDuration } from '../../utils/format';
import {
  PlaybackProgressBar,
  PlaybackTransport,
  PlaybackVolumeControl,
  PlayModeButton,
} from '../PlaybackControls';
import LyricsPanel from '../LyricsPanel';
import MusicQueueDrawer from '../MusicQueueDrawer';
import ImmersiveMusicView from '../ImmersiveMusicView';
import Visualizer, { type VisualizerMode } from '../Visualizer';

/**
 * 音乐迷你控制条（QYP3-013 / QYP3-026）：音乐会话（任一引擎）期间全局
 * 常驻（可折叠）。mpv 引擎的位置由主进程状态事件经
 * `attachMusicMpvBridge` 写回（视频不会驱动本条）；歌词面板（QYP3-021）
 * 由本条的「词」按钮开合；拾音器（QYP3-023）按设置模式显示。
 *
 * 布局（QYP3-049，四行）：频谱 / 曲名+时间 / 进度条 / 按钮。
 * 频谱与进度条**同时**显示、互不替代——此前暂停时频谱会让位给一根没有
 * 用的进度条；进度条也从"夹在播放按钮右边的窄条"改成独占一行、可点可键盘。
 * 所有按钮固定 32×32 且不许压缩（`flex-shrink-0`）：竖窄屏里一排按钮会把
 * 彼此挤成椭圆，宁可换行也不压。
 */

/** 拾音器高度（QYP3-048：从 24 抬到 32，LED 分段更看得清）。 */
const VISUALIZER_HEIGHT = 32;

/**
 * 按钮统一 32×32 且 `flex-shrink-0`（QYP3-049）：竖窄屏里一排按钮会把彼此
 * 挤扁成椭圆，所以宁可换行也不许压缩。
 */
const ICON_BTN =
  'flex-shrink-0 flex items-center justify-center h-8 w-8 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground focus-ring';
const PLAY_BTN =
  'flex-shrink-0 flex items-center justify-center h-9 w-9 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 focus-ring';

/**
 * 拾音器模式：off=关闭；waveform=真实波形（只有 renderer 引擎有）；
 * spectrum/auto=频谱——renderer 引擎是实时频谱，mpv 引擎是离线预算频谱
 * （QYP3-050），拿不到时可视化自己画静音底线。
 */
export function resolveMode(setting: string): VisualizerMode | null {
  if (setting === 'off') return null;
  if (setting === 'waveform') return 'waveform';
  return 'spectrum';
}

function MiniBarTimeLabel() {
  const position = useMusicPlaybackStore((s) => s.position);
  const duration = useMusicPlaybackStore((s) => s.duration);
  const fmt = (sec: number): string => formatDuration(sec, { emptyText: '0:00', forceMinutes: true });
  return (
    <span className="text-[11px] text-muted-foreground tabular-nums flex-shrink-0">
      {fmt(position)} / {fmt(duration)}
    </span>
  );
}

function MiniBarLyricsOverlay({ onClose }: { onClose: () => void }) {
  const current = useMusicPlaybackStore((s) => s.current);
  const currentSource = useMusicPlaybackStore((s) => s.currentSource);
  const position = useMusicPlaybackStore((s) => s.position);
  const seek = useMusicPlaybackStore((s) => s.seek);
  if (!current || !currentSource) return null;
  return (
    <LyricsPanel
      source={currentSource}
      title={current.title}
      position={position}
      onSeek={seek}
      onClose={onClose}
    />
  );
}

function SleepTimerBadge() {
  const active = useSleepTimerStore((s) => s.active);
  const remainingMs = useSleepTimerStore((s) => s.remainingMs);
  if (!active) return null;
  return (
    <button
      type="button"
      onClick={() => void useSleepTimerStore.getState().setMinutes(0)}
      aria-label="取消睡眠定时"
      title="点击取消睡眠定时"
      className="flex-shrink-0 flex items-center gap-1 px-2 h-8 rounded-lg text-[10px] text-primary border border-border hover:bg-accent focus-ring"
    >
      <Moon size={12} />
      {formatRemaining(remainingMs)}
    </button>
  );
}

export default function MusicMiniBar() {
  const engine = useMusicPlaybackStore((s) => s.engine);
  const restored = useMusicPlaybackStore((s) => s.restored);
  const current = useMusicPlaybackStore((s) => s.current);
  const isPlaying = useMusicPlaybackStore((s) => s.isPlaying);
  const errorMessage = useMusicPlaybackStore((s) => s.errorMessage);
  const getSpectrum = useMusicPlaybackStore((s) => s.getSpectrum);
  const getWaveform = useMusicPlaybackStore((s) => s.getWaveform);
  const pause = useMusicPlaybackStore((s) => s.pause);
  const [collapsed, setCollapsed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showImmersive, setShowImmersive] = useState(false);
  const [visualizer, setVisualizer] = useState<string>('auto');
  // 频谱显隐（QYP3-048）：控制条上随时可关，默认开，选择持久化
  const [showSpectrum, setShowSpectrum] = useState(true);
  // 收藏集合（QYP3-013a）：全局收藏快捷键与迷你条共用同一份状态
  const [favoriteIds, setFavoriteIds] = useState<Set<number>>(new Set());
  const addToast = useToastStore((s) => s.addToast);
  const lastErrorRef = useRef<string | null>(null);

  useEffect(() => {
    if (errorMessage && errorMessage !== lastErrorRef.current) {
      lastErrorRef.current = errorMessage;
      addToast(errorMessage, 'error');
    } else if (!errorMessage) {
      lastErrorRef.current = null;
    }
  }, [errorMessage, addToast]);

  const loadFavorites = useCallback(async (): Promise<void> => {
    try {
      const res = (await window.electronAPI.getMusicFavorites(200)) as {
        ok?: boolean;
        data?: { tracks?: Array<{ id: number }> };
      };
      setFavoriteIds(new Set((res?.data?.tracks ?? []).map((t) => t.id)));
    } catch {
      // 收藏状态读不到不影响播放
    }
  }, []);

  /** 切换当前曲目收藏（快捷键 / 迷你条按钮共用）。 */
  const toggleFavorite = useCallback(
    async (trackId: number): Promise<void> => {
      const next = !favoriteIds.has(trackId);
      setFavoriteIds((prev) => {
        const copy = new Set(prev);
        if (next) copy.add(trackId);
        else copy.delete(trackId);
        return copy;
      });
      try {
        const res = (await window.electronAPI.setMusicFavorite(trackId, next)) as { ok?: boolean };
        if (res?.ok === false) throw new Error('failed');
        window.dispatchEvent(
          new CustomEvent('qy:music-favorite-changed', {
            detail: { trackId, isFavorite: next },
          })
        );
        addToast(next ? '已收藏' : '已取消收藏', 'success');
      } catch {
        setFavoriteIds((prev) => {
          const copy = new Set(prev);
          if (next) copy.delete(trackId);
          else copy.add(trackId);
          return copy;
        });
        addToast('收藏失败，请重试', 'error');
      }
    },
    [favoriteIds, addToast]
  );

  useEffect(() => {
    void loadFavorites();
    const onFavChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ trackId?: number; isFavorite?: boolean }>).detail;
      if (!detail || typeof detail.trackId !== 'number') return;
      setFavoriteIds((prev) => {
        const copy = new Set(prev);
        if (detail.isFavorite) copy.add(detail.trackId!);
        else copy.delete(detail.trackId!);
        return copy;
      });
    };
    window.addEventListener('qy:music-favorite-changed', onFavChanged);
    return () => window.removeEventListener('qy:music-favorite-changed', onFavChanged);
  }, [loadFavorites]);

  useEffect(() => {
    // 拾音器设置（QYP3-023）：默认 auto（renderer 引擎→频谱，否则波形）
    void readSetting('playback.visualizer')
      .then((value) => {
        if (typeof value === 'string') setVisualizer(value);
      })
      .catch(() => undefined);
    const onVisualizerChanged = (ev: Event) => {
      const next = (ev as CustomEvent<unknown>).detail;
      if (typeof next === 'string') setVisualizer(next);
    };
    window.addEventListener('qy:visualizer-setting-changed', onVisualizerChanged);
    return () => window.removeEventListener('qy:visualizer-setting-changed', onVisualizerChanged);
  }, []);

  useEffect(() => {
    // 频谱显隐（QYP3-048）：JSON 对称——SET 字符串化、GET 由 decodeConfigValue 还原。
    // 读值必须走 readSetting（GET 不包 {ok,data}），否则开关重启即复位
    void readSetting('playback.showSpectrum')
      .then((value) => {
        if (typeof value === 'boolean') setShowSpectrum(value);
      })
      .catch(() => undefined);
  }, []);

  const toggleSpectrum = useCallback((): void => {
    setShowSpectrum((prev) => {
      const next = !prev;
      void window.electronAPI.setSettings('playback.showSpectrum', next).catch(() => undefined);
      return next;
    });
  }, []);

  useEffect(() => {
    setMounted(true);
    // mpv 引擎位置源 + 视频接管时的会话收尾（QYP3-026）
    attachMusicMpvBridge();
  }, []);

  // QYP3-053：恢复态（engine 为 null 但已有上次的曲目与进度）也要显示——
  // 这就是"下次打开保持上次的音乐"的可见形态；点播放才真正起播。
  if (!mounted || (!engine && !restored) || !current) return null;
  // 服务器曲目以服务器为准（不落本地库），收藏只对扫描入库的音轨开放
  const canFavorite = current.id > 0;

  if (collapsed) {
    return (
      <div className="fixed z-40 bottom-3 left-3 right-3 flex justify-end">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="p-3 rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 focus-ring"
          aria-label="展开音乐控制条"
        >
          <Music2 size={18} />
        </button>
      </div>
    );
  }

  return (
    <>
      {showLyrics && <MiniBarLyricsOverlay onClose={() => setShowLyrics(false)} />}
      {showQueue && <MusicQueueDrawer onClose={() => setShowQueue(false)} />}
      {showImmersive && <ImmersiveMusicView onClose={() => setShowImmersive(false)} />}
      <div className="fixed z-40 bg-card border-border px-4 py-3 flex flex-col gap-2 bottom-0 left-0 right-0 border-t">
        {/* 频谱：常驻一行（暂停时冻结最后一帧，不再退化成进度条——进度有自己的一行） */}
        {(() => {
          const mode = resolveMode(visualizer);
          return showSpectrum && mode ? (
            <Visualizer
              mode={mode}
              getSpectrum={getSpectrum}
              getWaveform={getWaveform}
              isPlaying={isPlaying}
              height={VISUALIZER_HEIGHT}
            />
          ) : null;
        })()}

        {/* 曲名 + 时间 */}
        <div className="flex items-baseline gap-2 min-w-0">
          <p className="text-sm font-medium truncate min-w-0 flex-1">
            {current.title}
            {current.artist ? (
              <span className="ml-1 text-xs text-muted-foreground">{current.artist}</span>
            ) : null}
          </p>
          <MiniBarTimeLabel />
        </div>

        {/* 进度条：独占一行，可点可键盘 */}
        <PlaybackProgressBar variant="bar" />

        <div className="flex items-center gap-1 flex-wrap">
          <PlaybackTransport
            size="md"
            buttonClassName={ICON_BTN}
            playButtonClassName={PLAY_BTN}
            playLabel="继续播放音乐"
            pauseLabel="暂停音乐"
          />

          <div className="flex items-center gap-1 flex-shrink-0 ml-auto">
            <PlaybackVolumeControl
              buttonClassName={ICON_BTN}
              iconSize={15}
              sliderWidthClass="w-16"
              className="mr-1"
            />
            <button
              type="button"
              onClick={() => canFavorite && current && void toggleFavorite(current.id)}
              aria-label={canFavorite && favoriteIds.has(current.id) ? '取消收藏' : '收藏此曲'}
              aria-pressed={Boolean(canFavorite && favoriteIds.has(current.id))}
              disabled={!canFavorite}
              title={canFavorite ? undefined : '服务器曲目不支持收藏'}
              className={`${ICON_BTN} disabled:opacity-40 disabled:cursor-default ${
                canFavorite && favoriteIds.has(current.id)
                  ? 'text-primary'
                  : ''
              }`}
            >
              <Heart size={16} />
            </button>
            <PlayModeButton className={ICON_BTN} />
            <button
              type="button"
              onClick={toggleSpectrum}
              aria-label={showSpectrum ? '隐藏频谱' : '显示频谱'}
              aria-pressed={showSpectrum}
              title={showSpectrum ? '隐藏频谱' : '显示频谱'}
              className={`${ICON_BTN} ${showSpectrum ? 'text-primary' : ''}`}
            >
              <Activity size={16} />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowQueue(false);
                setShowImmersive(false);
                setShowLyrics((v) => !v);
              }}
              aria-label="歌词"
              aria-pressed={showLyrics}
              className={`${ICON_BTN} ${showLyrics ? 'text-primary' : ''}`}
            >
              <Mic2 size={16} />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLyrics(false);
                setShowImmersive(false);
                setShowQueue((v) => !v);
              }}
              aria-label="播放队列"
              aria-pressed={showQueue}
              title="播放队列"
              className={`${ICON_BTN} ${showQueue ? 'text-primary' : ''}`}
            >
              <ListMusic size={16} />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLyrics(false);
                setShowQueue(false);
                setShowImmersive((v) => !v);
              }}
              aria-label="沉浸视图"
              aria-pressed={showImmersive}
              title="沉浸式黑胶 / 频谱 / 歌词视图"
              className={`${ICON_BTN} ${showImmersive ? 'text-primary' : ''}`}
            >
              <Disc3 size={16} />
            </button>
            <button
              type="button"
              onClick={() => useCompactModeStore.getState().enter()}
              aria-label="精简模式"
              title="精简模式（缩小为右上角浮窗）"
              className={ICON_BTN}
            >
              <Minimize2 size={16} />
            </button>
            <SleepTimerBadge />
            <button
              type="button"
              onClick={() => {
                pause();
                setCollapsed(true);
              }}
              aria-label="收起音乐控制条"
              className={ICON_BTN}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
