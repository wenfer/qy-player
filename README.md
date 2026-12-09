# QY Player

**全平台、极度克制且可靠运行的个人私有媒体桌面终端** —— 以 MPV 为视频内核、以老版本 Linux（Deepin 20.9 / Debian 10, glibc 2.28）与低配硬件为工程稳定性基准，支持 Linux / Windows / macOS 三端，聚合 Jellyfin / Emby / Subsonic / 本地目录 / WebDAV / OpenList / 115 云盘。

## 为什么做这个项目

Deepin 20.9、Debian 10 (buster) 这类老系统的 glibc 只有 **2.28**：

- 现代版 Electron（22+）和新预编译二进制都要求更新的 glibc，装不上
- 系统自带的 mpv 0.29 过旧，而所有新版 mpv 二进制同样跑不起来

本项目把技术栈钉死在老系统的兼容线上：

| 组件 | 版本 | 原因 |
|---|---|---|
| Electron | **28.3.3** | 官方 Linux x64 二进制最高仅依赖 GLIBC 2.17，原生完全兼容 glibc 2.28 |
| mpv | 0.29（系统）或 **0.32**（自编译，推荐） | 0.32 是老 gcc 8.3 / glibc 2.28 下可自行编译的最近版本，见 [docs/BUILD-MPV.md](docs/BUILD-MPV.md) |
| Node 构建 | 任意（仅开发机需要） | 打包产物不依赖开发机的 glibc |

在老机器上，它提供的是接近现代播放器的体验：海报墙、详情页、进度同步、观看历史，全部可用。

## 功能特性

- **Jellyfin / Emby 海报墙**：直接使用服务器元数据与海报，无需本地刮削
- **播放进度双向同步**：本地记录断点的同时，把进度回传服务器（`/Sessions/Playing/Progress`），网页端、手机端无缝续播
- **观看历史**：本地 SQLite 记录，剧集条目显示「剧集名 - S01E05 - 分集名」
- **直连优先，转码可选**：默认客户端直连软解（画质无损），卡顿时可在详情页一键切换服务端转码（8Mbps h264）
- **本地文件播放**：打开文件 / 文件夹，自动匹配同目录字幕
- **智能字幕**：SRT / ASS / SUB / VTT，文件名语言识别（chs / zh-cn / en / jpn…），延迟微调
- **插件与刮削**：内置 TMDB 插件（用户自己的 Read Token，密钥只走
  Bearer 头）；单项/批量刮削带置信度门槛与人工确认队列；豆瓣为实验
  契约、评审签认前不可启用
- **本地媒体库目录**：扫描本地目录 / WebDAV 为统一目录，元数据编辑、
  两阶段安全删除、技术信息探测（mpv probe）
- **剧集一键续播**：继续播放 S01E05 · 23:18 / 播放下一集 / 重新播放；
  整集播完 5 秒倒计时自动连播，可取消可在设置关闭
- **跳过片头/片尾**：Jellyfin 自动识别片头段自动跳过；剧集详情页可
  自定义整剧片头/片尾秒数（Emby 也可用）
- **统一首页**：本地、WebDAV、Jellyfin、Emby 的继续观看 / 最近添加 /
  搜索合并去重（按完整来源身份，不错归属）
- **系统托盘**：运行中可从托盘快速显示/隐藏窗口；关闭窗口即退出应用
- **全局快捷键**：多媒体键控制播放
- **豆瓣评分插件（实验性）**：严格遵循 ADR-0006 契约与熔断机制，默认关闭
- **音乐播放（私有曲库桌面陪伴态）**：本地 / WebDAV 音频扫描入库（自研标签解析、
  内嵌封面、CUE 分轨），支持 Jellyfin / Emby 与 **Subsonic / OpenSubsonic (Navidrome)** 音乐库直接浏览与远程搜索；
  双播放引擎（无损格式经 `qy-stream://` 代理走内置 Web Audio 引擎拿 64 带实时频谱与 10 段参量 EQ，冷门格式走 mpv 保证兼容）；
  歌单（m3u8 / XSPF 导出）、系统级媒体中心（Linux MPRIS / Windows SMTC / macOS Now Playing）、播放队列抽屉、点击歌词跳转与沉浸式黑胶视图；
  第三方在线音源（洛雪脚本沙箱）已隔离为默认关闭的可选实验开关（开启前零启动开销、不显示入口）
- **四期影视与生态全量增强**：
  - **视觉与片库浏览**：亮色/暗色/跟随系统主题切换、3 视图与密度切换、多维筛选与排序、卡片右键与批量操作、影视播单、`Ctrl+K` 全局聚合搜索、合集（BoxSets）与局域网服务器一键发现测速
  - **MPV 内核深度播放控制**：多版本智能选源（规避单层杜比视界偏色）、6 档画质切换与失败自动转码回退、双语字幕（`secondary-sid`）与样式实时调节、按剧集记忆音轨/字幕语言、视频色彩滤镜/旋转镜像/音画均衡与 `>3s` 缓存、长按 3x 倍速、高光书签（`B` 键 / uosc 菜单）、libass 弹幕渲染（`D` 键 / 防与字幕重叠）、Jellyfin Trickplay 缩略图预览与窗口内画中画、自定义自动连播倒计时与 `end-of-item` 睡眠定时、`?` 快捷键速查弹窗
  - **云盘直连、离线下载与联动**：OpenList / WebDAV / **115 云盘**（扫码与 Cookie 加密登录）免扫树状直览与同级字幕探测；系统外部播放器（VLC / IINA / PotPlayer / Celluloid / SMPlayer）一键拉起与 DLNA 局域网投屏；**离线下载中心**（HTTP Range 断点续传、配额限制、断网本地优先秒播）；Trakt 观影实时同步
- **免费版与 Pro 授权边界**：基础播放、单媒体服务器、本地目录、自定义快捷键、精简迷你浮窗、桌面歌词、纯听剧模式、两阶段安全删除与 NFO 编辑均在免费版完整开放；Pro 解锁 12 项多源聚合、高阶影院播放、发烧音频工程与离线/跨端能力（离线 Ed25519 验签，断网绝不锁死）

> 注：默认使用**软件解码**（`--hwdec=no`）。老机器的 VA-API/VDPAU 驱动播放在线流不稳定（典型表现为播放约 30 秒后画面冻结），软解更可靠；CPU 较强时画质与稳定性兼得。

## 产品原则与架构文档

- [产品与架构宪章](docs/PRODUCT-PRINCIPLES.md)：定位、分层原则、五条公理与变更门禁
- [架构决策记录 (ADR)](docs/decisions/)：`MediaRef` 身份模型、MPV Probe、音乐双引擎、统一播放会话状态机与 L1 媒体源能力契约

## 安装

从 [GitHub Releases](https://github.com/wenfer/qy-player/releases) 下载对应平台格式：

### Linux

```bash
# Debian / Ubuntu / Deepin（推荐，自动处理 mpv 等依赖）
sudo dpkg -i qy-player_*_amd64.deb
sudo apt-get install -f

# 通用 Linux（无需安装）
chmod +x qy-player-*_x86_64.AppImage && ./qy-player-*_x86_64.AppImage

# Fedora / CentOS / openSUSE
sudo rpm -i qy-player-*.x86_64.rpm

# Arch Linux
sudo pacman -U qy-player-*.pacman
```

系统依赖：`mpv`（deb/rpm/pacman 包会自动声明）。想要更好的字幕渲染和 OSC，可按 [docs/BUILD-MPV.md](docs/BUILD-MPV.md) 自编译 mpv 0.32 放到 `~/.local/bin/`，应用会自动优先使用它。

### Windows

- 下载 `qy-player-Setup-*.exe`（安装版）或 `qy-player-Portable-*.exe`（免安装便携版），内置 mpv，安装/解压即用。
- 首次运行时若遇到 Windows SmartScreen 提示，点击「更多信息」→「仍要运行」即可。

### macOS

- 下载对应芯片架构的 `.dmg` 安装包，打开后将 `QY Player` 拖入「应用程序（Applications）」：
  - Apple Silicon 芯片（M1 / M2 / M3 / M4 系列）：下载 `qy-player-*-arm64.dmg`
  - Intel 处理器：下载 `qy-player-*-x64.dmg`
- 安装包内已内置 mpv 及其依赖库，无需额外配置。

#### macOS 提示「程序已损坏」解决办法

由于开源项目未购买苹果开发者证书进行签名和公证，macOS Gatekeeper（安全机制）在打开从网络下载的应用时可能会拦截并提示：
> **“QY Player”已损坏，打不开。您应该将它移到废纸篓。**
> 或 **无法打开“QY Player”，因为无法验证开发者。**

**解决步骤（移除隔离属性）：**

1. 确保已将 `QY Player.app` 拖入访达的「**应用程序**（`/Applications`）」目录中。
2. 打开系统自带的「**终端**（Terminal）」（可通过 Spotlight 聚焦搜索或在「应用程序」→「实用工具」中找到）。
3. 执行以下命令：
   ```bash
   sudo xattr -rd com.apple.quarantine "/Applications/QY Player.app"
   ```
4. 按回车后输入你的 Mac 开机密码（**输入密码时终端不会显示任何字符或星号，正常输完直接回车即可**）。
5. 执行完成后重新打开 QY Player 即可正常运行。

> **提示**：
> - 如果应用未放置在「应用程序」目录，可先在终端输入 `sudo xattr -rd com.apple.quarantine `（注意末尾加一个空格），然后直接将 `QY Player.app` 拖入终端窗口自动补全路径，再回车执行。
> - 若系统仅提示「无法验证开发者」而未提示损坏，也可以在访达「应用程序」中按住 `Control` 键点击（或右键点击）应用图标选择「打开」，并在弹窗中再次点击「打开」；或前往「系统设置」→「隐私与安全性」下方的安全性区域，点击「仍要打开」。

#### macOS 提示「spawn mpv ENOENT」解决办法

若在播放时提示 `spawn mpv ENOENT`（未找到 mpv 命令），可通过在终端为内置的 mpv 创建软链接解决：

```bash
sudo mkdir -p /usr/local/bin && sudo ln -sf "/Applications/QY Player.app/Contents/Resources/mpv/mpv" /usr/local/bin/mpv
```

执行后完全退出并重新打开 QY Player 即可正常播放（或通过 Homebrew 安装：`brew install mpv`）。

## 使用说明

1. 首次启动 → 「媒体库」页 → 添加 Jellyfin/Emby 服务器或本地目录/WebDAV 来源
2. 「首页」继续观看与最近添加已合并四类来源；点卡片进详情页，「立即播放」为直连，卡顿换「服务端转码播放」
3. 「本地」页播放本地文件；「历史」页查看/清理观看记录
4. 剧集详情页主按钮按进度自动显示「继续播放 S01E05 · 23:18」/「播放下一集」/「重新播放」；整集播完可自动连播（设置可关）
5. 详情页可「刮削元数据」（TMDB，需在设置 → 插件里配置自己的 Read Token）；「刮削任务」页管理批量任务
6. 播放中点击其他内容可带进度切换

### 快捷键

| 快捷键 | 功能 |
|---|---|
| `MediaPlayPause` | 播放 / 暂停 |
| `MediaNextTrack` / `MediaPreviousTrack` | 快进 / 后退 30 秒 |
| `Ctrl+Shift+Q` | 显示 / 隐藏窗口 |
| `Ctrl+Shift+A` | 循环切换画面比例 |

## 开发

```bash
npm install
npm run dev        # 启动开发模式
npm run typecheck  # 类型检查
npm run dist:all   # 打包全部 Linux 格式
```

技术栈：Electron 28 + React 18 + TypeScript + Vite + Tailwind CSS + Zustand + better-sqlite3，MPV 通过 JSON IPC（Unix Socket）通信。

```
src/
  main/           # Electron 主进程
    modules/
      player-core/       # MPV 进程管理 + JSON IPC 封装
      storage/           # SQLite（进度/历史/服务器配置）
      playback-state/    # 进度保存、续播、服务器同步
      subtitle-engine/   # 字幕扫描与语言识别
      online-connector/  # Jellyfin/Emby REST 客户端
      playback-engine/   # 音乐引擎选择 / Web Audio 图 / 歌单 / 歌词解析
      ui-shell/          # 托盘 / 全局快捷键 / 桌面歌词窗口
  preload/        # contextBridge 安全桥梁
  renderer/       # React 前端（Home / Detail / Library / Search / Local / Music / Playlists / DeskLyrics / Settings）
  shared/         # IPC 通道常量 + 类型定义
```

## 发版

推送 tag 自动触发 GitHub Actions 打包并发布 Release：

```bash
git tag v1.0.x && git push origin v1.0.x
```

产物：Linux（deb / AppImage / rpm / pacman / tar.gz / tar.xz，x86_64）、Windows（Setup 安装包 / Portable 便携版，x64）、macOS（dmg，x64 / arm64）。

## 许可证

MIT
