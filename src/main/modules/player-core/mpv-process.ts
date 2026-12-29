import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { tmpdir } from 'os';
import { delimiter, dirname, join } from 'path';
import { mkdirSync, existsSync, chmodSync } from 'fs';
import { getGeneratedConfPath } from '../ui-shell/mpv-bindings';
import { resolveMpvBinary } from '../platform/binary-locator';
import { resolveResourcePath } from '../platform/resource-path';
import { createIpcEndpoint, type IpcEndpoint } from '../platform/ipc-endpoint';
import { sanitizeMpvProxyEnv } from '../security/net-guard';
import {
  filterSupportedMpvArgs,
  isMpvVersionAtLeast,
  probeMpvCapabilities,
} from './mpv-capabilities';

export interface MpvOptions {
  extraArgs?: string[];
  hwdec?: string;
}

export class MpvProcessManager extends EventEmitter {
  private process: ChildProcess | null = null;
  private sockDir: string;
  private endpoint: IpcEndpoint;
  private crashed = false;

  constructor() {
    super();
    if (process.platform === 'win32') {
      this.sockDir = join(tmpdir(), 'qy-player');
    } else {
      const xdg = process.env.XDG_RUNTIME_DIR?.trim();
      const xdgCandidate = xdg ? join(xdg, 'qy-player') : '';
      const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
      this.sockDir = xdgCandidate && xdgCandidate.length < 60 ? xdgCandidate : join(tmpdir(), `qy-player-${uid}`);
    }
    if (!existsSync(this.sockDir)) {
      mkdirSync(this.sockDir, { recursive: true, mode: 0o700 });
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(this.sockDir, 0o700);
      } catch {
        // ignore chmod failure on read-only/unowned parent
      }
    }
    // 地址在 start() 时重新生成（构造期的只作占位）
    this.endpoint = createIpcEndpoint(this.sockDir, 'qy-player-mpv');
  }

  async start(options?: MpvOptions): Promise<string> {
    if (this.process) {
      await this.quit();
    }

    // Fresh endpoint on every start - a leftover socket file from a
    // previous mpv session would pass the existsSync() check before the
    // new mpv has bound it, causing ECONNREFUSED on connect.
    this.endpoint = createIpcEndpoint(this.sockDir, 'qy-player-mpv');
    this.endpoint.cleanup();
    this.crashed = false;

    // Modern UI: uosc 5.x (replacement for the built-in osc).
    // Provides customizable bottom controls, seekbar with buffering indicator,
    // and live download speed.
    // The input conf layers volume-wheel/double-click-fullscreen on top of
    // mpv defaults; only included when the file exists (dev + packaged).
    // Prefer the generated conf (user-customized bindings); fall back to
    // the bundled defaults when it has never been written.
    const bundledInputConf = resolveResourcePath('mpv-input.conf');
    const generatedConf = getGeneratedConfPath();
    const inputConfPath = existsSync(generatedConf) ? generatedConf : bundledInputConf;
    const uoscDir = resolveResourcePath('uosc');
    const uoscLua = resolveResourcePath('uosc.lua');
    const uoscPath = existsSync(join(uoscDir, 'main.lua'))
      ? uoscDir
      : existsSync(uoscLua)
        ? uoscLua
        : '';
    const configDir = resolveResourcePath('mpv-config');
    const fontsDir = join(configDir, 'fonts');
    const hasUosc = Boolean(uoscPath);
    const scriptOpts = [
      'osc-layout=bottombar',
      'osc-seekbarstyle=bar',
      'osc-deadzonesize=0',
      'osc-hidetimeout=1500',
      'osc-fadeduration=200',
      'osc-title=${media-title}',
      'osc-boxalpha=60',
      'osc-seekrangealpha=200',
    ].join(',');

    // Prefer the bundled mpv (win/mac installers), then platform-specific
    // locations, then the self-built mpv (>= 0.32 with modern OSC); fall
    // back to the system mpv. The self-built binary needs our local libs on
    // the loader path (built without rpath). QYP3-061：候选序与平台差异
    // 收敛在 binary-locator，Linux 行为与历史逐字节一致。
    const mpv = resolveMpvBinary();
    const mpvBinary = mpv.path;
    const mpvEnv = sanitizeMpvProxyEnv(mpv.env);
    mpvEnv.QY_MPV_BINARY = mpvBinary;
    if (mpvBinary.includes('/') || mpvBinary.includes('\\')) {
      const pathKey = Object.keys(mpvEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
      const mpvDir = dirname(mpvBinary);
      const curPath = mpvEnv[pathKey];
      mpvEnv[pathKey] = curPath ? `${mpvDir}${delimiter}${curPath}` : mpvDir;
    }
    const caps = probeMpvCapabilities(mpvBinary, mpvEnv);
    const useUosc = hasUosc && isMpvVersionAtLeast(caps?.version ?? null, 0, 33);

    const rawArgs = [
      '--input-ipc-server=' + this.endpoint.address,
      '--idle',
      // 不在启动时强制开窗：音频经 mpv 解码（服务器 / WebDAV / 冷门格式 /
      // 本地兜底）若任由 mpv 开窗会露黑屏（内嵌封面被当成 video 轨）。窗口
      // 由 playerLoadFile 按媒体类型决定（视频=yes，音乐=no，见 QYP3-032）。
      '--force-window=no',
      '--keep-open',
      '--save-position-on-quit=no',
      '--sub-auto=fuzzy',
      // 音乐（QYP3-012）：曲间无爆音衔接；对视频无副作用（仅音频轨道过渡）
      '--gapless-audio=weak',
      '--fs=no',
      // 默认窗口化播放尺寸与自适应比例（参考主流播放器 IINA / PotPlayer / VLC 规范）：
      // 1. geometry=50%:50% 居中在屏幕中央显示
      // 2. autofit=1920x1080 调大基准尺寸，按视频原生宽高比自适应充满
      // 3. autofit-larger=95%x95% 屏幕防溢出保护，上限放宽至 95%（在视网膜屏与高分屏上舒展观影视野）
      // 4. autofit-smaller=854x480 播放基准下限（480p 16:9），兼顾低清视频沉浸感与 768p/800p 老旧低分屏防溢出
      // 5. auto-window-resize=yes 开始播放或切换不同分辨率/比例视频时，自适应调整窗口大小
      // 6. keepaspect-window=yes 强制窗口比例与视频画面比例完全一致（杜绝黑边，实现自适应比例）
      // 7. hidpi-window-scale=yes 在 macOS Retina / 高分屏上以逻辑点阵适配，防止高分屏下窗口微小
      '--geometry=50%:50%',
      '--autofit=1920x1080',
      '--autofit-larger=95%x95%',
      '--autofit-smaller=854x480',
      '--auto-window-resize=yes',
      '--keepaspect-window=yes',
      '--hidpi-window-scale=yes',
      // Hardware decoding (QYP3-070): defaults to 'no' for strict legacy Linux
      // driver compatibility (Rule 2 in AGENTS.md); configurable in Settings
      // to allow modern GPUs (Intel QuickSync/VA-API/NVDEC) to decode 4K/H.265 smoothly.
      `--hwdec=${options?.hwdec || 'no'}`,
      // Network stream buffering & connection stability (Emby/Jellyfin/WebDAV):
      // 1. 深度网络缓冲与充足解复用器容量，抵御公网与局域网抖动
      // 2. 启用 HTTP 长连接复用与断线重试机制，防止网络波动直接报错断流
      // 3. 增大网络单次套接字读写缓冲区，降低系统调用开销与网络包延迟
      '--cache=yes',
      '--cache-secs=120',
      '--demuxer-readahead-secs=120',
      '--demuxer-max-bytes=512MiB',
      '--demuxer-max-back-bytes=128MiB',
      '--stream-buffer-size=512KiB',
      '--network-timeout=15',
      '--stream-lavf-o=reconnect_streamed=1,reconnect_delay_max=5,http_persistent=1',
      '--cache-pause=yes',
      '--cache-pause-wait=1',
      '--cache-pause-initial=no',
      '--user-agent=QYPlayer/1.6.0 (MPV; Linux/Darwin/Windows)',
      ...(existsSync(configDir) ? [`--config-dir=${configDir}`] : []),
      ...(existsSync(fontsDir) && caps?.options.has('sub-fonts-dir') === true
        ? [`--sub-fonts-dir=${fontsDir}`]
        : []),
      useUosc ? '--osc=no' : '--osc',
      ...(useUosc ? [`--script=${uoscPath}`] : [`--script-opts=${scriptOpts}`]),
      '--osd-font-size=28',
      '--osd-duration=1800',
      '--osd-color=#E6FFFFFF',
      '--osd-border-color=#E6101010',
      '--osd-shadow-color=#80101010',
      '--title=${media-title}',
      '--osd-playing-msg=${media-title}',
      // macOS 平台全屏与双击适配：
      // 1. 使用 --native-fs=no 避免 macOS 原生 Spaces 全屏与 --macos-fs-animation-duration=0 造成 NSWindow 代理状态机失步
      //    （--native-fs=no 在当前屏幕瞬间铺满并隐藏 Dock/菜单栏，彻底解决双击切换全屏失效/卡滞）
      // 2. 赋予 mpv regular 前台应用激活策略，确保获取前台窗口焦点与全屏 presentation 控制权
      // 3. 将双击识别阈值放宽到 450ms，适配 macOS 触控板/鼠标双击节奏
      ...(process.platform === 'darwin'
        ? [
            '--native-fs=no',
            '--macos-app-activation-policy=regular',
            '--input-doubleclick-time=450',
          ]
        : []),
      ...(existsSync(inputConfPath) ? [`--input-conf=${inputConfPath}`] : []),
      ...(options?.extraArgs || []),
    ];
    const args = caps ? filterSupportedMpvArgs(rawArgs, caps.options) : rawArgs;

    return new Promise((resolve, reject) => {
      this.process = spawn(mpvBinary, args, {
        env: mpvEnv,
        detached: false,
      });

      let started = false;
      let settled = false;
      let startupOutput = '';

      // Drain stdout/stderr so the pipe buffer never fills and blocks mpv.
      // Silence is intentional: never log to console; only keep a tiny
      // pre-ready tail in memory for early-exit diagnostics.
      const captureStartupOutput = (chunk: Buffer | string): void => {
        if (settled) return;
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        startupOutput = (startupOutput + text).slice(-512);
      };
      this.process.stdout?.on('data', captureStartupOutput);
      this.process.stderr?.on('data', captureStartupOutput);

      // Wait for the endpoint to accept connections (unix: socket file
      // exists; win32: named pipe connects). QYP3-061
      this.endpoint
        .waitUntilReady(5000)
        .then(() => {
          if (settled) return;
          settled = true;
          started = true;
          startupOutput = '';
          resolve(this.endpoint.address);
        })
        .catch(() => {
          if (settled) return;
          settled = true;
          startupOutput = '';
          this.kill();
          reject(new Error('MPV failed to start within 5 seconds'));
        });

      this.process.on('error', (err) => {
        if (settled) return;
        settled = true;
        startupOutput = '';
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        this.process = null;
        if (settled) {
          // 已就绪过的意外退出 = 崩溃（沿用历史语义）
          if (started && !this.crashed) {
            this.crashed = true;
            this.emit('crashed', code, signal);
          }
          return;
        }
        settled = true;
        const detail = startupOutput.replace(/\s+/g, ' ').trim().slice(-240);
        startupOutput = '';
        reject(
          new Error(
            detail
              ? `MPV exited early with code ${code}, signal ${signal}: ${detail}`
              : `MPV exited early with code ${code}, signal ${signal}`
          )
        );
      });
    });
  }

  async quit(): Promise<void> {
    if (!this.process) return;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.kill();
        resolve();
      }, 3000);

      this.process!.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });

      this.process!.kill('SIGTERM');
    });
  }

  kill(): void {
    if (this.process) {
      this.process.kill('SIGKILL');
      this.process = null;
    }
  }
}
