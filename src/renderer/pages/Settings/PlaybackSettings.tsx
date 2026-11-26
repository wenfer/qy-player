import { useCallback, useEffect, useState } from 'react';
import { useToastStore } from '../../stores/toast-store';
import { readSetting } from '../../utils/read-setting';
import { normalizeVersionPreference, type VersionPreference } from '../../../shared/media-version';
import ThemeSettings from './ThemeSettings';
import SubtitleStyleSettings from './SubtitleStyleSettings';

/**
 * 播放偏好：自动连播（QYP2-035）+ 剧集跳过片头/片尾 + 硬件加速解码（QYP3-070）+ 多版本选源策略（QYP4-001）。
 * 开关实时读取（main 侧每次命中/EOF 重新取值，改完即生效）。
 */
export default function PlaybackSettings() {
  const addToast = useToastStore((s) => s.addToast);
  const [autoNext, setAutoNext] = useState<boolean | null>(null);
  const [skipIntro, setSkipIntro] = useState<boolean | null>(null);
  const [skipOutro, setSkipOutro] = useState<boolean | null>(null);
  const [hwdec, setHwdec] = useState<string>('no');
  const [versionPref, setVersionPref] = useState<VersionPreference>('auto');
  const [preferredAudioLang, setPreferredAudioLang] = useState<string>('');
  const [preferredSubLang, setPreferredSubLang] = useState<string>('');
  const [enableNfo, setEnableNfo] = useState<boolean>(true);
  const [preferNfoPoster, setPreferNfoPoster] = useState<boolean>(true);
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
        setHwdec(typeof savedHwdec === 'string' ? savedHwdec : 'no');
      } catch {
        setHwdec('no');
      }
      try {
        const savedVersionPref = await readSetting<VersionPreference>('playback.versionPreference');
        setVersionPref(normalizeVersionPreference(savedVersionPref));
      } catch {
        setVersionPref('auto');
      }
      try {
        const [aLang, sLang] = await Promise.all([
          readSetting<unknown>('playback.preferredAudioLang'),
          readSetting<unknown>('playback.preferredSubLang'),
        ]);
        setPreferredAudioLang(typeof aLang === 'string' ? aLang : '');
        setPreferredSubLang(typeof sLang === 'string' ? sLang : '');
      } catch {
        setPreferredAudioLang('');
        setPreferredSubLang('');
      }
      try {
        const savedEnableNfo = await readSetting<unknown>('scraper.enableNfo');
        setEnableNfo(savedEnableNfo === false ? false : true);
      } catch {
        setEnableNfo(true);
      }
      try {
        const savedPreferNfoPoster = await readSetting<unknown>('scraper.preferNfoPoster');
        setPreferNfoPoster(savedPreferNfoPoster === false ? false : true);
      } catch {
        setPreferNfoPoster(true);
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

  const toggleScraperSetting = useCallback(
    async (key: 'scraper.enableNfo' | 'scraper.preferNfoPoster'): Promise<void> => {
      const current = key === 'scraper.enableNfo' ? enableNfo : preferNfoPoster;
      const next = !current;
      setSaving(true);
      try {
        await window.electronAPI.setSettings(key, next);
        if (key === 'scraper.enableNfo') setEnableNfo(next);
        else setPreferNfoPoster(next);
        addToast(next ? '已开启' : '已关闭', 'success');
      } catch {
        addToast('设置保存失败，请重试', 'error');
      } finally {
        setSaving(false);
      }
    },
    [enableNfo, preferNfoPoster, addToast]
  );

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
    <div className="mt-8">
      <h2 className="text-base font-semibold mb-3">播放</h2>
      <div className="flex flex-col gap-3">
        <ThemeSettings />
        <SubtitleStyleSettings />
        <div className="flex flex-col gap-2 bg-card border border-border rounded-xl p-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <span className="text-sm font-medium">默认片源版本策略</span>
              <p className="text-xs text-muted-foreground mt-0.5">
                影片存在多个版本时自动选源；软解模式下智能均衡优先 1080P H.264 避免卡顿。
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
        <div className="flex flex-col gap-2 bg-card border border-border rounded-xl p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium">硬件加速解码 (GPU)</span>
              <p className="text-xs text-muted-foreground mt-0.5">
                利用显卡芯片进行硬件解码。默认关闭以兼容老旧 Linux 设备与早期驱动。
              </p>
            </div>
            <select
              value={hwdec}
              onChange={(e) => void updateHwdec(e.target.value)}
              disabled={saving}
              className="bg-secondary text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-border focus-ring cursor-pointer ml-4"
            >
              <option value="no">关闭（纯软件解码，兼容老旧设备）</option>
              <option value="auto-safe">开启（自动选择，推荐现代独立/集成显卡）</option>
              <option value="vaapi">VA-API（Linux Intel/AMD 平台专属）</option>
            </select>
          </div>
          <span className="text-xs text-muted-foreground leading-relaxed">
            若播放 4K 或 H.265 (HEVC) 高码率视频出现卡顿、掉帧或 CPU 负载过高，建议切换为「开启（自动选择）」或「VA-API」。
          </span>
        </div>
        <label className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={autoNext ?? true}
            onChange={() => void toggleAutoNext()}
            disabled={saving}
            className="w-4 h-4 accent-primary"
          />
          <span className="text-sm">整集播完后自动播放下一集</span>
          <span className="text-xs text-muted-foreground w-full">仅在完整播放到片尾时触发，倒数 5 秒，可随时取消。</span>
        </label>
        <label className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={skipIntro ?? true}
            onChange={() => void toggleSkip('skipIntro')}
            disabled={saving}
            className="w-4 h-4 accent-primary"
          />
          <span className="text-sm">自动跳过片头（剧集）</span>
          <span className="text-xs text-muted-foreground w-full">
            播进片头段时自动跳过；由服务器识别片头（Jellyfin 10.9+），未识别的剧集不受影响。
          </span>
        </label>
        <label className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={skipOutro ?? false}
            onChange={() => void toggleSkip('skipOutro')}
            disabled={saving}
            className="w-4 h-4 accent-primary"
          />
          <span className="text-sm">自动跳过片尾（剧集）</span>
          <span className="text-xs text-muted-foreground w-full">
            跳到片尾段结束时将触发自动连播倒数（若已开启）。
          </span>
        </label>
        <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
          <div>
            <span className="text-sm font-medium">首选语言（音轨与字幕）</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              起播剧集或电影时自动匹配对应语言轨道；播放中在 MPV 窗口手动切换后将按剧集单独记忆。
            </p>
          </div>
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
                { value: '', label: '自动（默认）' },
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
        <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3">
          <div>
            <span className="text-sm font-medium">本地刮削与 NFO 元数据</span>
            <p className="text-xs text-muted-foreground mt-0.5">
              控制扫描本地目录与 WebDAV 时是否解析同目录 NFO 及海报封面优先级。
            </p>
          </div>
          <label className="flex flex-wrap items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={enableNfo}
              onChange={() => void toggleScraperSetting('scraper.enableNfo')}
              disabled={saving}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-sm">启用 NFO 元数据解析</span>
            <span className="text-xs text-muted-foreground w-full">
              关闭后仅按文件名解析标题、年份与季集号，但仍读取同目录海报图片。
            </span>
          </label>
          <label
            className={`flex flex-wrap items-center gap-3 ${enableNfo ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'}`}
          >
            <input
              type="checkbox"
              checked={preferNfoPoster}
              onChange={() => void toggleScraperSetting('scraper.preferNfoPoster')}
              disabled={saving || !enableNfo}
              className="w-4 h-4 accent-primary"
            />
            <span className="text-sm">优先使用 NFO 指定的海报封面</span>
            <span className="text-xs text-muted-foreground w-full">
              开启时优先使用 NFO 内指定的本地缩略图；关闭后优先使用同目录 poster/folder 图片。
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
