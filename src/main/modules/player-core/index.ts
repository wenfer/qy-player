import { MpvIpcClient } from './mpv-ipc-client';
import { MpvProcessManager, MpvOptions } from './mpv-process';
import { isWin } from '../platform';
import { EventEmitter } from 'events';
import type { ReplayGainChain } from '../playback-engine/replaygain';

export { MpvIpcClient, MpvProcessManager };
export type { MpvOptions };

export interface PlayerState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  isFullscreen: boolean;
  mediaTimeReady?: boolean;
}

/**
 * sub-add argument builder (QYP2-021): only select/auto — both exist on
 * mpv 0.29; 'cached' is 0.33+ and must not be sent (older mpv rejects it).
 */
export function buildSubAddArgs(path: string, flag?: 'select' | 'auto'): string[] {
  return ['sub-add', path, ...(flag ? [flag] : [])];
}

/**
 * Format a human-readable window and media title for mpv (QYP3-069).
 * - TV Episode: "剧名 - S01E05 - 集名" (or "剧名 - S01E05" if title is missing/redundant)
 * - Movie / Video: "电影名"
 * - Fallback: path filename without query string and extension
 */
export function formatMediaTitle(
  context?: {
    title?: string;
    seriesName?: string;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
  },
  fallbackPath?: string
): string {
  const title = context?.title?.trim();
  const seriesName = context?.seriesName?.trim();
  const season = context?.seasonNumber;
  const episode = context?.episodeNumber;

  if (seriesName) {
    const hasCode = season != null || episode != null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const code = hasCode ? `S${pad(season ?? 1)}E${pad(episode ?? 1)}` : '';
    const parts: string[] = [seriesName];
    if (code) parts.push(code);
    if (title && title !== seriesName && title !== code) parts.push(title);
    return parts.join(' - ');
  }

  if (title) {
    return title;
  }

  if (fallbackPath) {
    const filename = fallbackPath.split(/[/\\]/).pop() || '';
    const clean = filename.split('?')[0];
    return clean.replace(/\.[^/.]+$/, '') || fallbackPath;
  }

  return '';
}

/**
 * Resolve once mpv signals file-loaded (QYP2-021): sub-add before the
 * demuxer is ready fails on older mpv, so injection waits for this event.
 * False on timeout (the caller may still attempt a best-effort injection).
 */
export async function waitForFileLoadedEvent(
  ipc: EventEmitter,
  timeoutMs = 5000
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const onEvent = (msg: { event?: string }): void => {
      if (msg.event === 'file-loaded') {
        cleanup();
        resolve(true);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      ipc.off('event', onEvent);
    };
    ipc.on('event', onEvent);
  });
}

export interface EpisodeNavState {
  isEpisode: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
}

export class PlayerCore extends EventEmitter {
  private processManager: MpvProcessManager;
  private ipc: MpvIpcClient | null = null;
  private mediaTimeReady = true;
  private awaitingFileLoaded = false;
  private lastEpisodeNav: EpisodeNavState | null = null;
  private state: PlayerState = {
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 100,
    isMuted: false,
    isFullscreen: false,
  };

  /**
   * 切媒体前关闭时间轴就绪门禁，防止新媒体尚未加载完成期间将旧媒体
   * 的 time-pos/duration 误记为新媒体进度（同时不破坏卸载时 time-pos: null
   * 保留最后真实值的硬性约束）。
   */
  markMediaSwitching(): void {
    this.mediaTimeReady = false;
    this.awaitingFileLoaded = true;
  }

  constructor() {
    super();
    this.processManager = new MpvProcessManager();
    this.processManager.on('crashed', () => {
      // MPV process died (user pressed q / window closed) -
      // drop the stale IPC client so isReady() returns false
      // and the next loadFile() restarts a fresh player.
      this.ipc = null;
      this.state.isPlaying = false;
      this.emit('crashed');
    });
  }

  async start(options?: MpvOptions): Promise<void> {
    const socketPath = await this.processManager.start(options);
    this.ipc = new MpvIpcClient(socketPath);
    this.ipc.on('error', () => {
      // 断连由 disconnect/crashed 统一收尾，避免未捕获异常
    });
    await this.ipc.connect();

    // Observe key properties
    this.ipc.observeProperty('time-pos');
    this.ipc.observeProperty('duration');
    this.ipc.observeProperty('pause');
    this.ipc.observeProperty('volume');
    this.ipc.observeProperty('mute');
    this.ipc.observeProperty('fullscreen');
    this.ipc.observeProperty('eof-reached');
    this.ipc.observeProperty('aid');
    this.ipc.observeProperty('sid');
    this.ipc.observeProperty('secondary-sid');
    this.ipc.observeProperty('sub-delay');
    this.ipc.observeProperty('paused-for-cache');
    this.ipc.observeProperty('speed');

    this.ipc.on('property-change:time-pos', (data) => {
      // null = no file loaded (initial observe / fired again on unload at
      // quit). Keeping the last real position is critical: the disconnect
      // save fires right after this event, and writing 0 here would
      // overwrite the whole session's progress with 0.
      if (typeof data !== 'number') return;
      this.state.currentTime = data;
      if (!this.awaitingFileLoaded) {
        this.mediaTimeReady = true;
      }
      this.emit('time-pos', data);
    });

    this.ipc.on('property-change:duration', (data) => {
      // Same null-on-unload rule as time-pos
      if (typeof data !== 'number' || data <= 0) return;
      this.state.duration = data;
      this.emit('duration', data);
    });

    this.ipc.on('property-change:pause', (data) => {
      this.state.isPlaying = data !== true;
      this.emit('pause', data);
    });

    this.ipc.on('property-change:volume', (data) => {
      this.state.volume = typeof data === 'number' ? data : 100;
      this.emit('volume', this.state.volume);
    });

    this.ipc.on('property-change:mute', (data) => {
      this.state.isMuted = data === true;
      this.emit('mute', this.state.isMuted);
    });

    this.ipc.on('property-change:fullscreen', (data) => {
      this.state.isFullscreen = data === true;
      this.emit('fullscreen', this.state.isFullscreen);
    });

    this.ipc.on('property-change:eof-reached', (data) => {
      if (data === true) {
        this.emit('eof');
      }
    });

    this.ipc.on('property-change:aid', (data) => {
      this.emit('track-change', { kind: 'aid', value: data });
    });
    this.ipc.on('property-change:sid', (data) => {
      this.emit('track-change', { kind: 'sid', value: data });
    });
    this.ipc.on('property-change:secondary-sid', (data) => {
      this.emit('track-change', { kind: 'secondary-sid', value: data });
    });
    this.ipc.on('property-change:sub-delay', (data) => {
      this.emit('track-change', { kind: 'sub-delay', value: data });
    });
    this.ipc.on('property-change:paused-for-cache', (data) => {
      this.emit('buffering', data === true);
    });
    this.ipc.on('property-change:speed', (data) => {
      if (typeof data === 'number' && Number.isFinite(data) && data > 0) {
        this.emit('speed-change', data);
      }
    });

    this.ipc.on('event', (msg: { event?: string; args?: string[]; reason?: string; file_error?: string }) => {
      if (msg.event === 'file-loaded') {
        this.awaitingFileLoaded = false;
        this.emit('file-loaded');
        if (this.lastEpisodeNav) {
          void this.updateEpisodeButtons(this.lastEpisodeNav);
        }
      } else if (msg.event === 'end-file') {
        this.emit('end-file', {
          reason: msg.reason ?? 'unknown',
          ...(msg.file_error ? { fileError: msg.file_error } : {}),
        });
      } else if (msg.event === 'client-message' && Array.isArray(msg.args)) {
        if (msg.args[0] === 'qy-prev-episode') {
          this.emit('prev-episode');
        } else if (msg.args[0] === 'qy-next-episode') {
          this.emit('next-episode');
        } else if (msg.args[0] === 'qy-uosc-ready') {
          if (this.lastEpisodeNav) {
            void this.updateEpisodeButtons(this.lastEpisodeNav);
          }
        } else if (typeof msg.args[0] === 'string' && msg.args[0].startsWith('qy-')) {
          this.emit('client-message', msg.args);
        }
      }
    });

    this.ipc.on('disconnect', () => {
      this.ipc = null;
      this.lastEpisodeNav = null;
      this.state.isPlaying = false;
      this.emit('disconnect');
    });

    this.emit('ready');
  }

  async quit(): Promise<void> {
    // Windows（QYP3-062）：SIGTERM 会退化为 TerminateProcess，mpv 得不到
    // 优雅退出——先经 IPC 下发 `quit` 命令（限时 1s，掉线/失败走强杀兜底）。
    // unix 沿用信号路径，语义不变。
    if (isWin && this.ipc) {
      try {
        await Promise.race([
          this.ipc.command('quit'),
          new Promise((resolve) => {
            const t = setTimeout(resolve, 1000);
            (t as NodeJS.Timeout).unref?.();
          }),
        ]);
      } catch {
        // IPC 已断开也无妨：processManager.quit() 里的强杀兜底
      }
    }
    if (this.ipc) {
      this.ipc.disconnect();
      this.ipc = null;
    }
    this.lastEpisodeNav = null;
    await this.processManager.quit();
  }

  /**
   * Set the window and media title in mpv (QYP3-069):
   * Sets both force-media-title (which feeds ${media-title} in --title and OSC)
   * and title (explicit window title property).
   */
  async setTitle(title: string): Promise<void> {
    if (!this.ipc || !title) return;
    await Promise.all([
      this.ipc.setProperty('force-media-title', title).catch(() => {}),
      this.ipc.setProperty('title', title).catch(() => {}),
    ]);
  }

  /**
   * Set the hardware decoding mode in mpv (QYP3-070).
   * Updates mpv's hwdec property dynamically via IPC.
   */
  async setHwdec(hwdec: string): Promise<void> {
    if (!this.ipc) return;
    await this.ipc.setProperty('hwdec', hwdec || 'no').catch(() => {});
  }

  /**
   * 联动更新 mpv 控制条中的上一集/下一集状态（支持隐藏、可用及灰色禁用态）。
   * 非剧集媒体（如电影/音乐/单文件）直接隐藏切集按钮；剧集媒体在第一集/最后一集时展示灰色不可用状态。
   */
  async updateEpisodeButtons(nav: EpisodeNavState): Promise<void> {
    this.lastEpisodeNav = {
      isEpisode: nav.isEpisode,
      ...(nav.hasPrev !== undefined ? { hasPrev: nav.hasPrev } : {}),
      ...(nav.hasNext !== undefined ? { hasNext: nav.hasNext } : {}),
    };
    if (!this.ipc) return;
    try {
      if (!nav.isEpisode) {
        await this.ipc
          .command(
            'script-message-to',
            'uosc',
            'set-button',
            'prev-episode',
            JSON.stringify({
              icon: 'skip_previous',
              tooltip: '上一集',
              hide: true,
            })
          )
          .catch(() => {
            // uosc 未就绪时忽略，待 qy-uosc-ready / file-loaded 重放
          });
        await this.ipc
          .command(
            'script-message-to',
            'uosc',
            'set-button',
            'next-episode',
            JSON.stringify({
              icon: 'skip_next',
              tooltip: '下一集',
              hide: true,
            })
          )
          .catch(() => {
            // uosc 未就绪时忽略，待 qy-uosc-ready / file-loaded 重放
          });
      } else {
        const hasPrev = Boolean(nav.hasPrev);
        const hasNext = Boolean(nav.hasNext);
        await this.ipc
          .command(
            'script-message-to',
            'uosc',
            'set-button',
            'prev-episode',
            JSON.stringify({
              icon: 'skip_previous',
              tooltip: hasPrev ? '上一集' : '已经是第一集',
              command: hasPrev ? 'script-message qy-prev-episode' : undefined,
              hide: false,
            })
          )
          .catch(() => {
            // uosc 未就绪时忽略，待 qy-uosc-ready / file-loaded 重放
          });
        await this.ipc
          .command(
            'script-message-to',
            'uosc',
            'set-button',
            'next-episode',
            JSON.stringify({
              icon: 'skip_next',
              tooltip: hasNext ? '下一集' : '已经是最后一集',
              command: hasNext ? 'script-message qy-next-episode' : undefined,
              hide: false,
            })
          )
          .catch(() => {
            // uosc 未就绪时忽略，待 qy-uosc-ready / file-loaded 重放
          });
      }
    } catch {
      // Best-effort
    }
  }

  async loadFile(
    path: string,
    startPosition?: number,
    httpHeaders?: string,
    title?: string,
    episodeNav?: EpisodeNavState
  ): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    // Streaming (transcode HLS / 115) endpoints need auth on EVERY request -
    // segment URLs generated by the server carry no api_key. Passing the
    // token via http-header-fields fixes segment 401/400 errors.
    // Always clear http-header-fields when absent so credentials (e.g. 115 Cookie)
    // never leak to subsequent playback on other sources.
    const headerLines = httpHeaders
      ? httpHeaders
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
    if (headerLines.length > 0) {
      await this.ipc
        .setProperty('http-header-fields', headerLines.length === 1 ? headerLines[0] : headerLines)
        .catch(() =>
          this.ipc?.setProperty('http-header-fields', headerLines.join(',')).catch(() => {})
        );
    } else {
      await this.ipc
        .setProperty('http-header-fields', [])
        .catch(() => this.ipc?.setProperty('http-header-fields', '').catch(() => {}));
    }

    if (title) {
      await this.setTitle(title);
    }

    if (episodeNav) {
      void this.updateEpisodeButtons(episodeNav);
    }

    this.markMediaSwitching();

    if (startPosition !== undefined && startPosition > 0) {
      const startOpt = `start=${Math.floor(startPosition)}`;
      try {
        // mpv <= 0.32: loadfile <url> <mode> <options>
        await this.ipc.command('loadfile', path, 'replace', startOpt);
      } catch {
        // mpv >= 0.33 added [index] between mode and options:
        // loadfile <url> <mode> <index> <options>
        await this.ipc.command('loadfile', path, 'replace', -1, startOpt);
      }
    } else {
      await this.ipc.command('loadfile', path, 'replace');
    }

    if (title) {
      void this.setTitle(title);
    }
  }

  /**
   * 音乐音频链（QYP3-012 + P2 ReplayGain 高级）：EQ（af=lavfi equalizer）
   * 与 ReplayGain（模式 + 预增益 + 兜底增益 + 削波保护）。
   * null = 清空（视频加载复位，属性跨 loadfile 持久）。失败静默。
   */
  async applyMusicAudioChain(
    eqFilter: string | null,
    replaygain: ReplayGainChain | null
  ): Promise<void> {
    if (!this.ipc) return;
    if (eqFilter !== null) {
      await this.ipc.setProperty('af', eqFilter).catch(() => {});
    }
    if (replaygain === null) {
      await this.ipc.setProperty('replaygain', 'no').catch(() => {});
      return;
    }
    await this.ipc.setProperty('replaygain', replaygain.mode).catch(() => {});
    await this.ipc.setProperty('replaygain-preamp', replaygain.preamp).catch(() => {});
    await this.ipc.setProperty('replaygain-fallback', replaygain.fallback).catch(() => {});
    await this.ipc.setProperty('replaygain-clip', replaygain.clip ? 'yes' : 'no').catch(() => {});
  }

  async pause(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('pause', true);
  }

  /**
   * 停止播放并卸载当前文件（QYP3-067：音乐引擎切换 / 队尾停）。
   * 幂等：未启动（无 IPC）即无播放，直接返回——renderer 的引擎切换
   * 会无条件调它，不能因 mpv 尚未启动而抛错。
   */
  async stop(): Promise<void> {
    if (!this.ipc) return;
    await this.ipc.command('stop');
  }

  async resume(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('pause', false);
  }

  async togglePause(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.command('cycle', 'pause');
  }

  async seek(seconds: number, type: 'relative' | 'absolute' = 'absolute'): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    const typeFlag = type === 'relative' ? 'relative' : 'absolute';
    await this.ipc.command('seek', seconds, typeFlag);
  }

  async setVolume(volume: number): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('volume', Math.max(0, Math.min(100, volume)));
  }

  async setFullscreen(fullscreen: boolean): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('fullscreen', fullscreen);
  }

  /**
   * Override the display aspect ratio. Accepted values: 'auto',
   * '16:9', '4:3', '2.35:1', '1:1' or a float like '1.7777'.
   */
  async setAspectRatio(ratio: string): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    try {
      // mpv <= 0.32 property name (our self-built player is 0.32)
      await this.ipc.setProperty('video-aspect', ratio);
    } catch {
      // mpv >= 0.33 renamed the property
      await this.ipc.setProperty('video-aspect-override', ratio);
    }
  }

  /**
   * 音乐（音频）播放时隐藏 mpv 窗口（QYP3-032）：经 mpv 解码的音频（服务器 /
   * WebDAV / 冷门格式，以及内置引擎解不开的本地文件兜底到 mpv）若任由 mpv
   * 弹窗，会露出一块黑屏——音频文件常带内嵌封面，mpv 把它当成一条 video
   * 轨道（mjpeg），即便没有 --force-window 也会开窗。故音乐必须关掉视频轨
   * （vid=no）并撤销强制窗口（force-window=no）。视频则恢复。该 mpv 实例是
   * 懒启动的（首次播放才起），即使是 webaudio 引擎的音乐也会顺带启动它，
   * 所以音乐路径一律压窗，不能只压 mpv 直解的那种。
   */
  async setVideoWindowForMusic(isMusic: boolean): Promise<void> {
    if (!this.ipc) return;
    if (isMusic) {
      await this.ipc.setProperty('vid', 'no').catch(() => {});
      await this.ipc.setProperty('force-window', 'no').catch(() => {});
    } else {
      await this.ipc.setProperty('force-window', 'immediate').catch(() => {
        return this.ipc?.setProperty('force-window', 'yes');
      }).catch(() => {});
      await this.ipc.setProperty('vid', 'auto').catch(() => {});
    }
  }

  /** Show an OSD message on the video (no-op when no media loaded). */
  async showText(text: string, durationMs = 1500): Promise<void> {
    if (!this.ipc) return;
    await this.ipc.command('show-text', text, durationMs).catch(() => {});
  }

  /** Cycle to the next audio track. */
  async cycleAudio(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.command('cycle', 'audio', 'up');
  }

  /** Cycle to the next subtitle track ('no' included). */
  async cycleSub(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.command('cycle', 'sub', 'up');
  }

  /** Select a specific track by id. type: aid/sid/vid; id 0 = off (for subs). */
  async setTrack(type: 'aid' | 'sid' | 'vid', id: number): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty(type, id);
  }

  /** Raw track-list property (audio/sub/video tracks with selection state). */
  async getTracks(): Promise<unknown[]> {
    if (!this.ipc) return [];
    const result = await this.ipc.command('get_property', 'track-list');
    if (Array.isArray(result)) return result;
    const wrapped = result as { data?: unknown[] } | undefined;
    return Array.isArray(wrapped?.data) ? wrapped.data : [];
  }

  /** Toggle always-on-top (used for the mini/PiP window). */
  async setOntop(ontop: boolean): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('ontop', ontop);
  }

  /** Maximize / restore the mpv window (mpv >= 0.31). */
  async setMaximized(max: boolean): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('window-maximized', max);
  }

  /** Window scale relative to video size; < 1 shrinks (mini window). */
  async setWindowScale(scale: number): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('window-scale', scale);
  }

  async setProperty(
    name: string,
    value: string | number | boolean | Record<string, unknown> | unknown[]
  ): Promise<unknown> {
    if (!this.ipc) throw new Error('Player not started');
    return this.ipc.setProperty(name, value);
  }

  async cycleSubtitle(): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.command('cycle', 'sub');
  }

  async addSubtitle(path: string, flag?: 'select' | 'auto'): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.command(...buildSubAddArgs(path, flag));
  }

  /** Wait for mpv's file-loaded event (see waitForFileLoadedEvent). */
  async waitForFileLoaded(timeoutMs?: number): Promise<boolean> {
    if (!this.ipc) return false;
    return waitForFileLoadedEvent(this.ipc, timeoutMs);
  }

  async setSubtitleDelay(delaySeconds: number): Promise<void> {
    if (!this.ipc) throw new Error('Player not started');
    await this.ipc.setProperty('sub-delay', delaySeconds);
  }

  async getProperty(name: string): Promise<unknown> {
    if (!this.ipc) return undefined;
    try {
      return await this.ipc.command('get_property', name);
    } catch {
      return undefined;
    }
  }

  /**
   * 设置 MPV 原生双语副字幕（`secondary-sid`，MPV 0.32+）。
   * 对不支持该属性的老版本 MPV 0.29 自动捕获错误、弹出 OSD 降级提示并返回 supported=false。
   */
  async setSecondarySubtitle(id: number | 'no'): Promise<{ supported: boolean }> {
    if (!this.ipc) return { supported: false };
    const value = id === 0 || id === 'no' ? 'no' : id;
    try {
      await this.ipc.setProperty('secondary-sid', value);
      return { supported: true };
    } catch {
      if (value !== 'no') {
        await this.showText('当前 MPV 版本不支持双语副字幕（需 0.32+）', 2500);
      }
      return { supported: false };
    }
  }

  async sendUoscMenu(menuPayload: Record<string, unknown>): Promise<void> {
    if (!this.ipc) return;
    await this.ipc
      .command('script-message-to', 'uosc', 'open-menu', JSON.stringify(menuPayload))
      .catch(() => {});
  }

  async sendScriptMessage(command: string, ...args: string[]): Promise<void> {
    if (!this.ipc) return;
    await this.ipc.command('script-message', command, ...args).catch(() => {});
  }

  getState(): PlayerState {
    return { ...this.state, mediaTimeReady: this.mediaTimeReady };
  }

  isReady(): boolean {
    return this.ipc !== null && this.ipc.isConnected();
  }
}
