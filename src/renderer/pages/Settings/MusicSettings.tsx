import { useCallback, useEffect, useState } from 'react';
import {
  MonitorUp,
  Sliders,
  Globe,
  Download,
  FolderOpen,
  RefreshCw,
  FileCode,
  AlertCircle,
} from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { useSleepTimerStore, formatRemaining } from '../../stores/sleep-timer-store';
import { useResourceStore } from '../../stores/resource-store';
import { useOnlineMusicStore } from '../../stores/online-music-store';
import { readSetting } from '../../utils/read-setting';
import AudioFxPanel from '../../components/AudioFxPanel';
import ThemeSettings from './ThemeSettings';
import AdvancedSection from './AdvancedSection';

const PLATFORM_NAMES: Record<string, string> = {
  kw: '酷我音乐',
  tx: 'QQ 音乐',
  wy: '网易云音乐',
  mg: '咪咕音乐',
  kg: '酷狗音乐',
  xm: '虾米音乐',
};

/**
 * 音乐播放偏好（QYP3-012）：引擎偏好、ReplayGain、睡眠定时。
 *
 * 均衡器与音效**不在本页编辑**（QYP3-068v）：参量 EQ 需要频率/增益/Q 三个
 * 维度，塞进设置页既拥挤又要和面板抢同一个配置键。这里只留入口，编辑唯一
 * 发生在 `components/AudioFxPanel`。
 */

/** 睡眠定时档位（分钟）；0 = 关闭。跨页共享的当前档位来自 store。 */
const SLEEP_OPTIONS: Array<{ minutes: number | 'end-of-item'; label: string }> = [
  { minutes: 0, label: '关闭' },
  { minutes: 'end-of-item', label: '播完本曲' },
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 45, label: '45 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 90, label: '1.5 小时' },
  { minutes: 120, label: '2 小时' },
];

const tabButtonClass = (active: boolean): string =>
  `px-2 py-1 rounded-lg text-xs border transition-colors focus-ring ${
    active ? 'bg-secondary border-border text-foreground' : 'border-border text-muted-foreground hover:bg-accent'
  }`;

export default function MusicSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [engine, setEngine] = useState<string>('spectrum-first');
  const [replaygain, setReplaygain] = useState<string>('off');
  // ReplayGain 高级项（P2）：dB / dB / 削波保护
  const [rgPreamp, setRgPreamp] = useState<number>(0);
  const [rgFallback, setRgFallback] = useState<number>(0);
  const [rgClip, setRgClip] = useState<boolean>(false);
  // 音效编辑唯一入口是面板（QYP3-068v）：设置页只放一个入口按钮，
  // 免得两处 UI 各写各的键互相覆盖
  const [showFx, setShowFx] = useState(false);
  // 桌面歌词（QYP3-022）
  const [deskOpen, setDeskOpen] = useState(false);
  const [deskFontSize, setDeskFontSize] = useState(28);
  const [deskLocked, setDeskLocked] = useState(true);
  // 拾音器（QYP3-023）
  const [visualizer, setVisualizer] = useState<string>('auto');
  // mpv 音源的离线频谱（QYP3-050）：需要机器上有 ffmpeg，没有就自动不生效
  const [offlineSpectrum, setOfflineSpectrum] = useState(true);
  // 精简模式（QYP3-035）：播放音频时自动缩成浮窗
  const [autoCompact, setAutoCompact] = useState(false);
  // 性能保护（QYP3-036）：状态在 store（主进程压力档 + 持久化开关）
  const powerSave = useResourceStore((s) => s.powerSave);
  // 睡眠定时（P2）：状态在 store（跨页共享，主进程为权威）
  const sleep = useSleepTimerStore();
  const setSleepMinutes = useCallback(
    async (minutes: number | 'end-of-item'): Promise<void> => {
      await useSleepTimerStore.getState().setMinutes(minutes);
      addToast(
        minutes === 'end-of-item'
          ? '已设为播完当前曲目后暂停播放'
          : minutes > 0
            ? `已设置 ${minutes} 分钟后暂停播放`
            : '已取消睡眠定时',
        'success'
      );
    },
    [addToast]
  );
  const [loaded, setLoaded] = useState(false);

  const onlineStore = useOnlineMusicStore();
  const lxEnabled = onlineStore.sourceStatus?.enabled === true;
  const [sourceUrlInput, setSourceUrlInput] = useState('');
  const [isUpdatingSource, setIsUpdatingSource] = useState(false);

  useEffect(() => {
    void useOnlineMusicStore.getState().init();
  }, []);

  const handleLoadUrlSource = useCallback(async () => {
    const url = sourceUrlInput.trim();
    if (!url) {
      addToast('请输入音源链接', 'error');
      return;
    }
    setIsUpdatingSource(true);
    try {
      const res = await onlineStore.loadSource(url, true);
      if (res.ok) {
        addToast('音源加载成功', 'success');
        setSourceUrlInput('');
      } else {
        addToast(res.message || '加载音源失败', 'error');
      }
    } finally {
      setIsUpdatingSource(false);
    }
  }, [sourceUrlInput, onlineStore, addToast]);

  const handlePickLocalSource = useCallback(async () => {
    setIsUpdatingSource(true);
    try {
      const res = await onlineStore.pickLocalSource();
      if (res.ok) {
        addToast('本地音源加载成功', 'success');
      } else if (res.message) {
        addToast(res.message, 'error');
      }
    } finally {
      setIsUpdatingSource(false);
    }
  }, [onlineStore, addToast]);

  const handleResetDefaultSource = useCallback(async () => {
    setIsUpdatingSource(true);
    try {
      const res = await onlineStore.loadSource('default', false);
      if (res.ok) {
        addToast('已恢复内置默认音源', 'success');
      } else {
        addToast(res.message || '恢复默认音源失败', 'error');
      }
    } finally {
      setIsUpdatingSource(false);
    }
  }, [onlineStore, addToast]);

  const handlePickDownloadDir = useCallback(async () => {
    await onlineStore.pickDownloadDir();
  }, [onlineStore]);

  const handleOpenDownloadDir = useCallback(async () => {
    await onlineStore.openDownloadDir();
  }, [onlineStore]);

  useEffect(() => {
    (async () => {
      try {
        // 一律走 readSetting：`SETTINGS.GET` 直接返回解码后的值，不包
        // { ok, data }。以前这里读 `?.data` 恒为 undefined，于是本页永远
        // 显示默认值而不是存的值（QYP3-068v 修）
        const e = await readSetting('playback.musicEngine');
        setEngine(typeof e === 'string' ? e : 'spectrum-first');
        const r = await readSetting('playback.replaygain');
        setReplaygain(typeof r === 'string' ? r : 'off');
        const p = await readSetting('playback.replaygainPreamp');
        if (Number.isFinite(Number(p))) setRgPreamp(Number(p));
        const fb = await readSetting('playback.replaygainFallback');
        if (Number.isFinite(Number(fb))) setRgFallback(Number(fb));
        const c = await readSetting('playback.replaygainClip');
        setRgClip(c === true || c === 'true');
        const f = await readSetting('deskLyrics.fontSize');
        if (Number.isFinite(Number(f)) && Number(f) > 0) setDeskFontSize(Number(f));
        const l = await readSetting('deskLyrics.locked');
        setDeskLocked(l !== false && l !== 'false');
        try {
          const st = (await window.electronAPI.getDeskLyricsStatus?.()) as {
            ok?: boolean;
            data?: { open?: boolean; fontSize?: number; locked?: boolean };
          } | undefined;
          if (st?.ok && st.data) {
            setDeskOpen(Boolean(st.data.open));
            if (typeof st.data.fontSize === 'number' && st.data.fontSize > 0) setDeskFontSize(st.data.fontSize);
            if (typeof st.data.locked === 'boolean') setDeskLocked(st.data.locked);
          }
        } catch {
          // 忽略状态读取失败
        }
        const v = await readSetting('playback.visualizer');
        if (typeof v === 'string') setVisualizer(v);
        const os = await readSetting('playback.offlineSpectrum');
        setOfflineSpectrum(os !== false && os !== 'false');
        const ac = await readSetting('playback.autoCompact');
        setAutoCompact(ac === true || ac === 'true');
      } catch {
        // 默认值
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  const save = useCallback(
    async (key: string, value: unknown, message: string): Promise<void> => {
      try {
        const res = (await window.electronAPI.setSettings(key, value)) as { ok?: boolean };
        if (res?.ok !== false) addToast(message, 'success');
        else addToast('保存失败，请重试', 'error');
      } catch {
        addToast('保存失败，请重试', 'error');
      }
    },
    [addToast]
  );

  const changeEngine = useCallback(
    async (value: string): Promise<void> => {
      setEngine(value);
      await save(
        'playback.musicEngine',
        value,
        value === 'compat-first' ? '已切换为兼容性优先（全部 mpv 解码）' : '已切换为拾音器优先'
      );
    },
    [save]
  );

  const changeReplaygain = useCallback(
    async (value: string): Promise<void> => {
      setReplaygain(value);
      await save('playback.replaygain', value, 'ReplayGain 设置已保存');
    },
    [save]
  );

  /** ReplayGain 高级项（P2）：预增益 / 兜底增益 / 削波保护。 */
  const changeReplaygainAdvanced = useCallback(
    async (key: 'Preamp' | 'Fallback' | 'Clip', value: number | boolean): Promise<void> => {
      if (key === 'Preamp') setRgPreamp(value as number);
      else if (key === 'Fallback') setRgFallback(value as number);
      else setRgClip(value as boolean);
      await save(`playback.replaygain${key}`, value, 'ReplayGain 设置已保存');
    },
    [save]
  );

  const toggleDeskLyrics = useCallback(async (): Promise<void> => {
    const next = !deskOpen;
    const res = (await (next
      ? window.electronAPI.showDeskLyrics()
      : window.electronAPI.hideDeskLyrics())) as { ok?: boolean; error?: { message: string } };
    if (res?.ok === false) {
      addToast(res.error?.message ?? '桌面歌词不可用', 'error');
      return;
    }
    setDeskOpen(next);
    addToast(next ? '桌面歌词已开启' : '桌面歌词已关闭', 'success');
  }, [deskOpen, addToast]);

  const changeDeskFontSize = useCallback(
    async (value: number): Promise<void> => {
      setDeskFontSize(value);
      await window.electronAPI.setDeskLyricsStyle({ fontSize: value });
    },
    []
  );

  const toggleDeskLocked = useCallback(async (): Promise<void> => {
    const next = !deskLocked;
    setDeskLocked(next);
    await window.electronAPI.setDeskLyricsStyle({ locked: next });
    addToast(next ? '桌面歌词已锁定（鼠标穿透）' : '已解锁：可拖动窗口调整位置', 'success');
  }, [deskLocked, addToast]);

  const changeVisualizer = useCallback(
    async (value: string): Promise<void> => {
      setVisualizer(value);
      await save('playback.visualizer', value, '拾音器设置已保存');
      window.dispatchEvent(new CustomEvent('qy:visualizer-setting-changed', { detail: value }));
    },
    [save]
  );

  const changeOfflineSpectrum = useCallback(
    async (value: boolean): Promise<void> => {
      setOfflineSpectrum(value);
      await save(
        'playback.offlineSpectrum',
        value,
        value ? '将以 ffmpeg 为 mpv 音源生成频谱' : '已关闭 mpv 音源频谱生成'
      );
    },
    [save]
  );

  const changeAutoCompact = useCallback(
    async (value: boolean): Promise<void> => {
      setAutoCompact(value);
      await save(
        'playback.autoCompact',
        value,
        value ? '播放音频时将自动进入精简模式' : '已关闭自动精简模式'
      );
    },
    [save]
  );

  const changePowerSave = useCallback(
    async (value: boolean): Promise<void> => {
      await useResourceStore.getState().setPowerSave(value);
      addToast(value ? '性能保护已开启' : '性能保护已关闭', 'success');
    },
    [addToast]
  );

  if (!loaded) return null;

  return (
    <div className="flex flex-col gap-3">
      {/* 核心卡片 1：播放与界面 */}
      <div className="bg-card border border-border rounded-xl divide-y divide-border/60">
        <div className="px-4 py-3">
          <h2 className="text-sm font-semibold">播放与界面</h2>
        </div>

        <div className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm flex items-center gap-1.5">
              <MonitorUp size={14} className="text-muted-foreground" />
              桌面歌词
            </span>
            <button
              type="button"
              onClick={() => void toggleDeskLyrics()}
              className={`ml-auto px-3 py-1 text-xs rounded-lg border focus-ring ${
                deskOpen
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'border-border hover:bg-accent'
              }`}
            >
              {deskOpen ? '已开启' : '已关闭'}
            </button>
          </div>
          {deskOpen && (
            <div className="flex flex-wrap items-center gap-3 mt-3 pt-2.5 border-t border-border/60">
              <span className="text-xs text-muted-foreground">字号</span>
              <input
                type="range"
                min={18}
                max={48}
                step={1}
                value={deskFontSize}
                onChange={(e) => void changeDeskFontSize(Number(e.target.value))}
                className="w-36 accent-primary"
                aria-label="桌面歌词字号"
              />
              <span className="text-xs text-muted-foreground w-7">{deskFontSize}</span>
              <button
                type="button"
                onClick={() => void toggleDeskLocked()}
                className="ml-auto px-2.5 py-1 text-xs rounded-lg border border-border hover:bg-accent focus-ring"
              >
                {deskLocked ? '锁定位置（鼠标穿透）' : '解锁：可拖动'}
              </button>
            </div>
          )}
        </div>

        <div className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm flex items-center gap-1.5">
              <Sliders size={14} className="text-muted-foreground rotate-90" />
              均衡器与音效
            </span>
            <button
              type="button"
              onClick={() => setShowFx(true)}
              className="ml-auto px-3 py-1 text-xs rounded-lg border border-border hover:bg-accent focus-ring"
            >
              打开音效面板
            </button>
          </div>
          {showFx ? <AudioFxPanel onClose={() => setShowFx(false)} /> : null}
        </div>

        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer">
          <div>
            <span className="text-sm">精简模式</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              播放音频时自动收起为桌面右上角小浮窗。
            </p>
          </div>
          <input
            type="checkbox"
            checked={autoCompact}
            onChange={(e) => void changeAutoCompact(e.target.checked)}
            className="w-4 h-4 accent-[var(--primary)] flex-shrink-0"
            aria-label="播放音频时自动进入精简模式"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div>
            <span className="text-sm">拾音器</span>
            <p className="text-xs text-muted-foreground mt-0.5">底部播放条中的音频律动显示方式。</p>
          </div>
          <select
            value={visualizer}
            onChange={(e) => void changeVisualizer(e.target.value)}
            className="ml-auto bg-input border border-border rounded-lg px-2.5 py-1.5 text-xs focus-ring"
          >
            <option value="auto">自动（优先实时频谱）</option>
            <option value="spectrum">实时频谱</option>
            <option value="waveform">播放波形</option>
            <option value="off">关闭</option>
          </select>
        </div>
      </div>

      {/* 核心卡片 2：睡眠定时 */}
      <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4">
        <span className="text-sm font-medium">睡眠定时</span>
        <span className="text-xs text-muted-foreground">到点自动暂停播放（本次运行有效）</span>
        <div className="flex flex-wrap gap-1.5 ml-auto">
          {SLEEP_OPTIONS.map((opt) => {
            const active =
              opt.minutes === 0
                ? !sleep.active
                : opt.minutes === 'end-of-item'
                  ? sleep.active && sleep.mode === 'end-of-item'
                  : sleep.active && sleep.minutes === opt.minutes;
            return (
              <button
                key={String(opt.minutes)}
                type="button"
                onClick={() => void setSleepMinutes(opt.minutes)}
                aria-pressed={active}
                className={tabButtonClass(active)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {sleep.active && (
          <div className="w-full flex items-center gap-2 pt-2 border-t border-border">
            <span className="text-xs">
              {sleep.mode === 'end-of-item'
                ? '播完本曲后自动暂停'
                : `剩余 ${formatRemaining(sleep.remainingMs)}`}
            </span>
            <button
              type="button"
              onClick={() => void setSleepMinutes(0)}
              className="ml-auto px-2 py-1 rounded-lg text-xs border border-border hover:bg-accent focus-ring"
            >
              取消定时
            </button>
          </div>
        )}
      </div>

      {/* 核心卡片 3：外观主题 */}
      <ThemeSettings />

      {/* 按需展开区：高级音频与扩展 */}
      <AdvancedSection
        title="高级音频与扩展"
        summary="解码引擎、音量均衡、离线频谱、性能保护与实验扩展"
      >
        <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4">
          <Sliders size={15} className="text-muted-foreground" />
          <span className="text-sm">解码引擎</span>
          <select
            value={engine}
            onChange={(e) => void changeEngine(e.target.value)}
            className="ml-auto bg-input border border-border rounded-lg px-2 py-1.5 text-xs focus-ring"
          >
            <option value="spectrum-first">拾音器优先（常见格式走内置引擎）</option>
            <option value="compat-first">兼容性优先（全部用 mpv 解码）</option>
          </select>
          <span className="text-xs text-muted-foreground w-full">
            冷门格式（APE/WMA/DSF 等）将自动使用兼容解码播放。
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4">
          <span className="text-sm">ReplayGain 音量均衡</span>
          <select
            value={replaygain}
            onChange={(e) => void changeReplaygain(e.target.value)}
            className="ml-auto bg-input border border-border rounded-lg px-2 py-1.5 text-xs focus-ring"
          >
            <option value="off">关闭</option>
            <option value="track">单曲增益</option>
            <option value="album">专辑增益</option>
          </select>
          <span className="text-xs text-muted-foreground w-full">
            依标签里的增益信息平衡曲目音量差异；无标签曲目不受影响。
          </span>

          {replaygain !== 'off' && (
            <div className="w-full flex flex-col gap-3 pt-3 border-t border-border">
              <label className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-muted-foreground">整体预增益</span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={rgPreamp}
                  onChange={(e) => setRgPreamp(Number(e.target.value))}
                  onBlur={() => void changeReplaygainAdvanced('Preamp', rgPreamp)}
                  className="flex-1 min-w-[160px] accent-[var(--primary)]"
                  aria-label="ReplayGain 预增益"
                />
                <span className="text-xs w-14 text-right">{rgPreamp.toFixed(1)} dB</span>
              </label>
              <label className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-muted-foreground">无标签曲目增益</span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={rgFallback}
                  onChange={(e) => setRgFallback(Number(e.target.value))}
                  onBlur={() => void changeReplaygainAdvanced('Fallback', rgFallback)}
                  className="flex-1 min-w-[160px] accent-[var(--primary)]"
                  aria-label="ReplayGain 兜底增益"
                />
                <span className="text-xs w-14 text-right">{rgFallback.toFixed(1)} dB</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={rgClip}
                  onChange={(e) => void changeReplaygainAdvanced('Clip', e.target.checked)}
                  className="accent-[var(--primary)]"
                  aria-label="ReplayGain 削波保护"
                />
                <span className="text-xs text-muted-foreground">削波保护（增益过大时限制峰值）</span>
              </label>
              <span className="text-[11px] text-muted-foreground">
                这些参数仅在使用兼容解码播放时生效。
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4">
          <span className="text-sm">特殊格式离线频谱</span>
          <label className="ml-auto flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={offlineSpectrum}
              onChange={(e) => void changeOfflineSpectrum(e.target.checked)}
              className="accent-[var(--primary)]"
              aria-label="为 mpv 音源生成离线频谱"
            />
            <span className="text-xs text-muted-foreground">后台分析（需 ffmpeg）</span>
          </label>
          <span className="text-xs text-muted-foreground w-full">
            为 APE/WMA 等格式在后台生成频谱；老旧设备可关闭。
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4">
          <span className="text-sm">性能保护</span>
          <label className="ml-auto flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={powerSave}
              onChange={(e) => void changePowerSave(e.target.checked)}
              className="accent-[var(--primary)]"
              aria-label="性能保护"
            />
            <span className="text-xs text-muted-foreground">系统繁忙时降低频谱刷新</span>
          </label>
          <span className="text-xs text-muted-foreground w-full">
            CPU 负载升高时自动降低频谱帧率，优先保障音频解码流畅。
          </span>
        </div>

        {/* 第三方在线音源实验开关（默认关闭，隔离为可选能力） */}
        <div className="bg-card border border-border rounded-xl p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm flex items-center gap-1.5 font-medium">
              <Globe size={15} className="text-muted-foreground" />
              第三方在线音源（洛雪脚本）
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">
              实验性 · 默认关闭
            </span>
            <label className="ml-auto flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={lxEnabled}
                onChange={(e) => void onlineStore.setSourceEnabled(e.target.checked)}
                className="accent-[var(--primary)]"
                aria-label="启用第三方在线音源"
              />
              <span className="text-xs text-muted-foreground">启用在线解析</span>
            </label>
          </div>

          <p className="text-[11px] text-muted-foreground mt-1">
            支持导入洛雪（LX Music）格式音源脚本（.js 文件或脚本链接）；默认关闭，开启后将在音乐页显示在线搜索与下载入口。
          </p>

          {lxEnabled && (
            <>
              {/* 音源状态卡片 */}
              <div className="mt-3 bg-muted/40 border border-border/80 rounded-lg p-3 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">音源状态</span>
                  <div className="flex items-center gap-1.5">
                    {onlineStore.sourceStatus?.inited ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span className="text-emerald-500 font-medium">正常运行</span>
                      </>
                    ) : onlineStore.sourceStatus?.error ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-destructive" />
                        <span className="text-destructive font-medium">加载失败</span>
                      </>
                    ) : (
                      <>
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        <span className="text-amber-500 font-medium">未初始化</span>
                      </>
                    )}
                  </div>
                </div>

                {onlineStore.sourceStatus?.metadata && (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">脚本名称</span>
                      <span className="font-medium text-foreground">
                        {onlineStore.sourceStatus.metadata.name}
                        {onlineStore.sourceStatus.metadata.version ? ` (v${onlineStore.sourceStatus.metadata.version})` : ''}
                      </span>
                    </div>
                    {onlineStore.sourceStatus.metadata.author && (
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">脚本作者</span>
                        <span>{onlineStore.sourceStatus.metadata.author}</span>
                      </div>
                    )}
                    {onlineStore.sourceStatus.metadata.description && (
                      <div className="flex items-start justify-between gap-4">
                        <span className="text-muted-foreground flex-shrink-0">描述</span>
                        <span className="text-right text-muted-foreground truncate max-w-[280px]">
                          {onlineStore.sourceStatus.metadata.description}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {onlineStore.sourceStatus?.sources && Object.keys(onlineStore.sourceStatus.sources).length > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">支持平台</span>
                    <span className="text-right font-medium">
                      {Object.keys(onlineStore.sourceStatus.sources)
                        .map((k) => PLATFORM_NAMES[k] ?? k)
                        .join(' · ')}
                    </span>
                  </div>
                )}

                {onlineStore.sourceStatus?.error && (
                  <div className="p-2 rounded bg-destructive/10 text-destructive text-[11px] flex items-start gap-1.5">
                    <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
                    <span>{onlineStore.sourceStatus.error}</span>
                  </div>
                )}
              </div>

              {/* 音源载入操作 */}
              <div className="mt-3 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="输入在线音源脚本链接 (https://.../*.js)"
                    value={sourceUrlInput}
                    onChange={(e) => setSourceUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleLoadUrlSource();
                    }}
                    className="flex-1 bg-input border border-border rounded-lg px-2.5 py-1.5 text-xs focus-ring"
                  />
                  <button
                    type="button"
                    onClick={() => void handleLoadUrlSource()}
                    disabled={isUpdatingSource}
                    className="px-3 py-1.5 text-xs rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 focus-ring disabled:opacity-50 flex items-center gap-1.5 flex-shrink-0"
                  >
                    <RefreshCw size={12} className={isUpdatingSource ? 'animate-spin' : ''} />
                    更新 / 载入
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePickLocalSource()}
                    disabled={isUpdatingSource}
                    className="px-3 py-1.5 text-xs rounded-lg border border-border hover:bg-accent focus-ring disabled:opacity-50 flex items-center gap-1.5"
                  >
                    <FileCode size={13} />
                    导入本地 .js 脚本
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResetDefaultSource()}
                    disabled={isUpdatingSource}
                    className="px-3 py-1.5 text-xs rounded-lg border border-border hover:bg-accent focus-ring disabled:opacity-50 text-muted-foreground hover:text-foreground"
                  >
                    恢复内置默认音源
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* 音乐下载设置（随在线音源启用显示） */}
        {lxEnabled && (
          <div className="bg-card border border-border rounded-xl p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm flex items-center gap-1.5 font-medium">
                <Download size={15} className="text-muted-foreground" />
                音乐下载
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              在线试听曲目可下载至本地，下载完成后将自动写入 ID3v2 标签（歌名、歌手、专辑、高清封面）。
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">存储目录：</span>
              <span
                className="text-xs bg-muted/60 px-2.5 py-1 rounded border border-border font-mono flex-1 min-w-[200px] truncate"
                title={onlineStore.downloadDir}
              >
                {onlineStore.downloadDir || '加载中...'}
              </span>
              <button
                type="button"
                onClick={() => void handlePickDownloadDir()}
                className="px-3 py-1.5 text-xs rounded-lg border border-border hover:bg-accent focus-ring"
              >
                更改目录
              </button>
              <button
                type="button"
                onClick={() => void handleOpenDownloadDir()}
                className="px-3 py-1.5 text-xs rounded-lg border border-border hover:bg-accent focus-ring flex items-center gap-1.5"
              >
                <FolderOpen size={13} />
                打开文件夹
              </button>
            </div>
          </div>
        )}
      </AdvancedSection>
    </div>
  );
}
