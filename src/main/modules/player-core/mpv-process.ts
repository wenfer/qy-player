import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdirSync, existsSync } from 'fs';
import { getGeneratedConfPath } from '../ui-shell/mpv-bindings';
import { resolveMpvBinary } from '../platform/binary-locator';
import { resolveResourcePath } from '../platform/resource-path';
import { createIpcEndpoint, type IpcEndpoint } from '../platform/ipc-endpoint';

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
    this.sockDir = join(tmpdir(), 'qy-player');
    if (!existsSync(this.sockDir)) {
      mkdirSync(this.sockDir, { recursive: true });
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
    const scriptsDir = join(configDir, 'scripts');
    const thumbfastPath = join(scriptsDir, 'thumbfast.lua');
    const reloadPath = join(scriptsDir, 'reload.lua');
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
    const mpvEnv = mpv.env;

    const args = [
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
      // 2. autofit=1920x1080 调大 50% 基准尺寸（由 1280x720 升至 1920x1080），按视频原生宽高比自适应充满
      // 3. autofit-larger=95%x95% 屏幕防溢出保护，上限放宽至 95%（在笔记本视网膜屏与高分屏上充分舒展，实现真正扩大 50% 观影视野）
      // 4. autofit-smaller=1600x900 扩大 50% 默认播放基准下限（由 1280x720 升至 1600x900，面积增大 56%），确保低清与高分视频均拥有沉浸窗口尺寸
      // 5. auto-window-resize=yes 开始播放或切换不同分辨率/比例视频时，自适应调整窗口大小
      // 6. keepaspect-window=yes 强制窗口比例与视频画面比例完全一致（杜绝黑边，实现自适应比例）
      // 7. hidpi-window-scale=yes 在 macOS Retina / 高分屏上以逻辑点阵适配，防止高分屏下窗口微小
      '--geometry=50%:50%',
      '--autofit=1920x1080',
      '--autofit-larger=95%x95%',
      '--autofit-smaller=1600x900',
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
      '--user-agent=QYPlayer/1.5.11 (MPV; Linux/Darwin/Windows)',
      // 动态色调映射与广色域管理配置：
      // 1. tone-mapping=auto 自动根据显示设备能力执行动态色调映射，防止 HDR 过曝或发暗
      // 2. gamut-mapping-mode=auto 自动映射广色域（DCI-P3 / BT.2020 到屏幕色域）
      // 3. target-colorspace-hint=yes 向现代显示系统提示真实色彩空间，由系统色彩管理保真
      // 注：不要硬编码 --vo=gpu-next，避免破坏老版本 Linux（Deepin 20.9 glibc 2.28）与 macOS 默认的 libmpv 原生视频输出
      '--tone-mapping=auto',
      '--gamut-mapping-mode=auto',
      '--target-colorspace-hint=yes',
      ...(existsSync(configDir) ? [`--config-dir=${configDir}`] : []),
      ...(existsSync(fontsDir) ? [`--sub-fonts-dir=${fontsDir}`] : []),
      hasUosc ? '--osc=no' : '--osc',
      ...(hasUosc ? [`--script=${uoscPath}`] : [`--script-opts=${scriptOpts}`]),
      ...(existsSync(thumbfastPath) ? [`--script=${thumbfastPath}`] : []),
      ...(existsSync(reloadPath) ? [`--script=${reloadPath}`] : []),
      '--osd-font-size=28',
      '--osd-duration=1800',
      '--osd-color=#E6FFFFFF',
      '--osd-border-color=#E6101010',
      '--osd-shadow-color=#80101010',
      '--title=${media-title}',
      '--osd-playing-msg=${media-title}',
      // macOS 平台全屏与 Dock 适配：
      // 1. 强制启用原生 Spaces 全屏机制，由 WindowServer 保证系统 Dock 与菜单栏彻底隐藏
      // 2. 赋予 mpv regular 前台应用激活策略，确保获取全屏系统 presentation 控制权
      // 3. 全屏动画采用系统默认（平滑缩放/过渡过场），避免设为 0 导致屏幕瞬间黑闪
      ...(process.platform === 'darwin'
        ? [
            '--native-fs=yes',
            '--macos-app-activation-policy=regular',
            // 消除 macOS 原生 Spaces 全屏在 4K/5K 高分屏上漫长的系统桌面滑动过渡动画（原 default 耗时 1~1.5s），
            // 设为 0 使双击切换最大化/全屏瞬间完成，彻底消除卡顿与迟滞
            '--macos-fs-animation-duration=0',
          ]
        : []),
      ...(existsSync(inputConfPath) ? [`--input-conf=${inputConfPath}`] : []),
      ...(options?.extraArgs || []),
    ];

    return new Promise((resolve, reject) => {
      this.process = spawn(mpvBinary, args, {
        env: mpvEnv,
        detached: false,
      });

      // Drain stdout/stderr so the pipe buffer never fills and blocks mpv.
      // Silence is intentional: only swallow the output, never log it.
      this.process.stdout?.on('data', () => {});
      this.process.stderr?.on('data', () => {});

      let started = false;
      let settled = false;

      // Wait for the endpoint to accept connections (unix: socket file
      // exists; win32: named pipe connects). QYP3-061
      this.endpoint
        .waitUntilReady(5000)
        .then(() => {
          if (settled) return;
          settled = true;
          started = true;
          resolve(this.endpoint.address);
        })
        .catch(() => {
          if (settled) return;
          settled = true;
          this.kill();
          reject(new Error('MPV failed to start within 5 seconds'));
        });

      this.process.on('error', (err) => {
        if (settled) return;
        settled = true;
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
        reject(new Error(`MPV exited early with code ${code}, signal ${signal}`));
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

  getSocketPath(): string {
    return this.endpoint.address;
  }

  isRunning(): boolean {
    return this.process !== null && !this.process.killed;
  }
}
