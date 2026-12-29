import { useCallback, useEffect, useState } from 'react';
import { useToastStore } from '../../stores/toast-store';
import { readSetting } from '../../utils/read-setting';
import { normalizeVersionPreference, type VersionPreference } from '../../../shared/media-version';
import { defaultHwdecForPlatform, resolveEffectiveHwdec } from '../../../shared/video-playback-prefs';
import SubtitleStyleSettings from './SubtitleStyleSettings';
import VideoTuningSettings from './VideoTuningSettings';
import VideoPowerSleepSettings from './VideoPowerSleepSettings';
import DanmakuSettingsCard from './DanmakuSettingsCard';
import AdvancedSection from './AdvancedSection';

/**
 * 播放偏好：自动连播（QYP2-035）+ 剧集跳过片头/片尾 + 硬件加速解码（QYP3-070）+ 多版本选源策略（QYP4-001）。
 * 开关实时读取（main 侧每次命中/EOF 重新取值，改完即生效）。
 */
export default function PlaybackSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const platform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
  const defaultHwdec = defaultHwdecForPlatform(platform);
  const [autoNext, setAutoNext] = useState<boolean | null>(null);
  const [skipIntro, setSkipIntro] = useState<boolean | null>(null);
  const [skipOutro, setSkipOutro] = useState<boolean | null>(null);
  const [hwdec, setHwdec] = useState<string>(defaultHwdec);
  const [versionPref, setVersionPref] = useState<VersionPreference>('auto');
  const [preferredAudioLang, setPreferredAudioLang] = useState<string>('');
  const [preferredSubLang, setPreferredSubLang] = useState<string>('');
  const [externalPlayerPath, setExternalPlayerPath] = useState<string>('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = (await window.electronAPI.getAutoNextEnabled()) as { ok: boolean; data?: { enabled: boolean } };
        setAutoNext(res.ok ? res.data?.enabled ?? true : true);
      } catch {
        setAutoNext(true);
      }
      try {
        const res = (await window.electronAPI.getSkipSettings()) as {
          ok: boolean;
          data?: { skipIntro: boolean; skipOutro: boolean };
        };
        setSkipIntro(res.ok ? res.data?.skipIntro ?? true : true);
        setSkipOutro(res.ok ? res.data?.skipOutro ?? false : false);
      } catch {
        setSkipIntro(true);
        setSkipOutro(false);
      }
      try {
        const savedHwdec = await readSetting<string>('playback.hwdec');
        setHwdec(resolveEffectiveHwdec(savedHwdec, platform));
      } catch {
        setHwdec(defaultHwdec);
      }
      try {
        const savedVersionPref = await readSetting<VersionPreference>('playback.versionPreference');
        setVersionPref(normalizeVersionPreference(savedVersionPref));
      } catch {
        setVersionPref('auto');
      }
      try {
        const [aLang, sLang, extPath] = await Promise.all([
          readSetting<unknown>('playback.preferredAudioLang'),
          readSetting<unknown>('playback.preferredSubLang'),
          readSetting<unknown>('playback.externalPlayerPath'),
        ]);
        setPreferredAudioLang(typeof aLang === 'string' ? aLang : '');
        setPreferredSubLang(typeof sLang === 'string' ? sLang : '');
        setExternalPlayerPath(typeof extPath === 'string' ? extPath : '');
      } catch {
        setPreferredAudioLang('');
        setPreferredSubLang('');
        setExternalPlayerPath('');
      }
    })();
  }, []);

  const toggleAutoNext = useCallback(async (): Promise<void> => {
    if (autoNext === null) return;
    setSaving(true);
    try {
      const next = !autoNext;
      const res = (await window.electronAPI.setAutoNextEnabled(next)) as { ok: boolean };
      if (res.ok) {
        setAutoNext(next);
      } else {
        addToast('设置保存失败，请重试', 'error');
      }
    } catch {
      addToast('设置保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }, [autoNext]);

  const toggleSkip = useCallback(async (key: 'skipIntro' | 'skipOutro'): Promise<void> => {
    setSaving(true);
    try {
      const current = key === 'skipIntro' ? skipIntro : skipOutro;
      if (current === null) return;
      const next = !current;
      const res = (await window.electronAPI.setSkipSetting(key, next)) as { ok: boolean };
      if (res.ok) {
        (key === 'skipIntro' ? setSkipIntro : setSkipOutro)(next);
        addToast(next ? '已开启' : '已关闭', 'success');
      } else {
        addToast('设置保存失败，请重试', 'error');
      }
    } catch {
      addToast('设置保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }, [skipIntro, skipOutro]);

  const updateHwdec = useCallback(async (value: string): Promise<void> => {
    setSaving(true);
    try {
      await window.electronAPI.setSettings('playback.hwdec', value);
      setHwdec(value);
      addToast(value === 'no' ? '已切换为软件解码' : '已开启硬件加速解码', 'success');
    } catch {
      addToast('设置保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }, [addToast]);

  const updateVersionPref = useCallback(async (value: VersionPreference): Promise<void> => {
    setSaving(true);
    try {
      await window.electronAPI.setSettings('playback.versionPreference', value);
      setVersionPref(value);
      addToast('已更新片源版本优选策略', 'success');
    } catch {
      addToast('设置保存失败，请重试', 'error');
    } finally {
      setSaving(false);
    }
  }, [addToast]);

  const updatePreferredLang = useCallback(
    async (key: 'playback.preferredAudioLang' | 'playback.preferredSubLang', value: string): Promise<void> => {
      setSaving(true);
      try {
        await window.electronAPI.setSettings(key, value);
        if (key === 'playback.preferredAudioLang') setPreferredAudioLang(value);
        else setPreferredSubLang(value);
        addToast('已更新默认语言偏好', 'success');
      } catch {
        addToast('设置保存失败，请重试', 'error');
      } finally {
        setSaving(false);
      }
    },
    [addToast]
  );

  if (autoNext === null && skipIntro === null && skipOutro === null) return null;

  return (
    <div className="flex flex-col gap-3">
      {/* 核心卡片 1：常规播放（连播、跳过片头片尾、首选语言） */}
      <div className="bg-card border border-border rounded-xl divide-y divide-border/60">
        <div className="px-4 py-3">
          <h2 className="text-sm font-semibold">常规播放</h2>
        </div>

        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer">
          <div>
            <span className="text-sm">整集播完后自动播放下一集</span>
            <p className="text-xs text-muted-foreground mt-0.5">倒计时结束自动切换，可按 Esc 取消。</p>
          </div>
          <input
            type="checkbox"
            checked={autoNext ?? true}
            onChange={() => void toggleAutoNext()}
            disabled={saving}
            className="w-4 h-4 accent-primary flex-shrink-0"
          />
        </label>

        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer">
          <div>
            <span className="text-sm">自动跳过片头（剧集）</span>
            <p className="text-xs text-muted-foreground mt-0.5">自动跳过服务器标记的片头片段。</p>
          </div>
          <input
            type="checkbox"
            checked={skipIntro ?? true}
            onChange={() => void toggleSkip('skipIntro')}
            disabled={saving}
            className="w-4 h-4 accent-primary flex-shrink-0"
          />
        </label>

        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer">
          <div>
            <span className="text-sm">自动跳过片尾（剧集）</span>
            <p className="text-xs text-muted-foreground mt-0.5">跳过片尾后可直接衔接下一集连播。</p>
          </div>
          <input
            type="checkbox"
            checked={skipOutro ?? false}
            onChange={() => void toggleSkip('skipOutro')}
            disabled={saving}
            className="w-4 h-4 accent-primary flex-shrink-0"
          />
        </label>

        <div className="px-4 py-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <span className="text-xs text-muted-foreground">首选音轨语言</span>
            <div role="radiogroup" aria-label="首选音轨语言" className="flex flex-wrap gap-1.5">
              {([
                { value: '', label: '自动（默认）' },
                { value: 'chi,zh,zho,cmn', label: '中文' },
                { value: 'eng,en', label: '英语' },
                { value: 'jpn,ja', label: '日语' },
              ] as const).map((opt) => {
                const active = preferredAudioLang === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={saving}
                    onClick={() => void updatePreferredLang('playback.preferredAudioLang', opt.value)}
                    className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                      active
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-secondary text-foreground border-border hover:bg-accent'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 flex-wrap">
            <span className="text-xs text-muted-foreground">首选字幕语言</span>
            <div role="radiogroup" aria-label="首选字幕语言" className="flex flex-wrap gap-1.5">
              {([
                { value: '', label: '自动（优先中文）' },
                { value: 'chi,chs,zh-cn,zh-hans,zho,zh', label: '简体中文' },
                { value: 'cht,zh-tw,zh-hant,chi,zh', label: '繁体中文' },
                { value: 'eng,en', label: '英语' },
              ] as const).map((opt) => {
                const active = preferredSubLang === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={saving}
                    onClick={() => void updatePreferredLang('playback.preferredSubLang', opt.value)}
                    className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                      active
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-secondary text-foreground border-border hover:bg-accent'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 核心卡片 2：解码与清晰度 */}
      <div className="bg-card border border-border rounded-xl divide-y divide-border/60">
        <div className="px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <span className="text-sm font-medium">硬件加速解码 (GPU)</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              {defaultHwdec === 'auto-safe'
                ? '默认按设备支持自动开启硬件加速，不支持的编码将自动回退软件解码；如遇画面异常可手动关闭。'
                : '播放 4K 或高码率视频卡顿时可尝试开启；老旧 Linux 显卡驱动建议保持关闭。'}
            </p>
          </div>
          <select
            value={hwdec}
            onChange={(e) => void updateHwdec(e.target.value)}
            disabled={saving}
            className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer"
          >
            <option value="auto-safe">自动开启（按设备支持自动选择，不支持自动回退软解）</option>
            <option value="no">关闭（纯软件解码，兼容性最好）</option>
            {(!platform || platform === 'linux' || hwdec === 'vaapi') && (
              <option value="vaapi">VA-API（Linux Intel/AMD）</option>
            )}
            {(platform === 'win32' || hwdec === 'd3d11va') && (
              <option value="d3d11va">D3D11VA（Windows 强制硬解）</option>
            )}
          </select>
        </div>

        <div className="px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <span className="text-sm font-medium">默认片源版本策略</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              影片有多个版本时自动挑选最合适的一路。
            </p>
          </div>
          <div role="radiogroup" aria-label="默认片源版本策略" className="flex flex-wrap gap-1.5">
            {([
              { value: 'auto', label: '智能均衡' },
              { value: 'quality', label: '画质优先' },
              { value: 'low-latency', label: '流畅优先' },
            ] as const).map((opt) => {
              const active = versionPref === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={saving}
                  onClick={() => void updateVersionPref(opt.value)}
                  className={`px-2.5 py-1 text-xs rounded-lg border transition-colors focus-ring ${
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary text-foreground border-border hover:bg-accent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 按需展开区 */}
      <AdvancedSection
        title="字幕外观"
        summary="字号、位置、透明度、黑底框与 ASS 样式覆盖"
      >
        <SubtitleStyleSettings />
      </AdvancedSection>

      <AdvancedSection
        title="实时弹幕"
        summary="弹幕开关、显示区域、滚屏速度与本地文件导入"
      >
        <DanmakuSettingsCard />
      </AdvancedSection>

      <AdvancedSection
        title="高级音画与播放"
        summary="网络缓冲、HDR 映射、画面滤镜与旋转、声道直通、定时停播、外部播放器"
      >
        <VideoTuningSettings />
        <VideoPowerSleepSettings />
        <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-2">
          <div>
            <span className="text-sm font-medium">自定义外部播放器路径（可选）</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              自动探测不到时，可手动指定 VLC / IINA / PotPlayer 等可执行文件路径。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={externalPlayerPath}
              onChange={(e) => setExternalPlayerPath(e.target.value)}
              placeholder="例如 /usr/bin/vlc 或 C:\\Program Files\\VideoLAN\\VLC\\vlc.exe"
              aria-label="自定义外部播放器路径"
              className="flex-1 min-w-0 bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring"
            />
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  const res = (await window.electronAPI.setSettings(
                    'playback.externalPlayerPath',
                    externalPlayerPath.trim()
                  )) as { ok: boolean };
                  addToast(res.ok ? '已保存外部播放器路径' : '保存失败，请重试', res.ok ? 'success' : 'error');
                } catch {
                  addToast('保存失败，请重试', 'error');
                } finally {
                  setSaving(false);
                }
              }}
              className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 focus-ring disabled:opacity-50"
            >
              保存
            </button>
          </div>
        </div>
      </AdvancedSection>
    </div>
  );
}
