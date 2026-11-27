# QY Player 四期开发计划书（PC 端对标手机端 v26.48.26 功能补齐与架构升级）

> **对比基线**
> - **PC 端（当前仓库）**：`v1.5.11`（Electron `28.3.3` · React `18` · Zustand `4` · `better-sqlite3` · 外部 `MPV 0.29/0.32` + `uosc` + `thumbfast`）
> - **手机端（协议与业务逻辑参考库）**：`/home/qiuyuan/vscode/qy-player-mobile`（`v26.48.26`，功能矩阵见 `/home/qiuyuan/vscode/qy-player-mobile/docs/FEATURE_MATRIX.md`）

---

## 一、 桌面端架构约束红线（所有实现 Agent 动工前必读）

1. **先读 `AGENTS.md` 全文**：任何改动不得违反 `AGENTS.md` 中的 7 条硬性约束与已知陷阱说明。
2. **视频在独立 MPV 子进程窗口渲染**：弹幕、双语字幕、连播倒计时提示、画质切换、章节/书签菜单**严禁做成覆盖在 MPV 外的 Electron DOM 浮层**，必须通过 **MPV JSON IPC + `libass` (`mp.create_osd_overlay`) / `uosc` 自定义菜单与 `script-message` 协议**原生落入 MPV 窗口。
3. **老版本 Linux（Debian 10 / Deepin 20.9, glibc 2.28）兼容红线**：
   - Electron 锁死 `28.3.3`，禁止引入破坏 glibc 2.28 兼容的原生依赖；
   - MPV 属性与命令必须兼容 **MPV `0.32`（并对系统 `0.29` 做异常 catch 降级兜底）**：例如宽高比属性名为 `video-aspect`（非 0.33+ 的 `video-aspect-override`），`sub-add` 仅传 `select`/`auto`（不传 0.33+ 的 `cached`）；
   - Linux 默认软件解码 `--hwdec=no` 不可改；mpv `stdout/stderr` 保持静默 drain；卸载时 `time-pos: null` 必须保留最后真实值，绝不归零进度。
4. **数据库只追加迁移**：当前 `src/main/modules/storage/db.ts` 最新为 **Migration 014**，所有新增表/字段必须从 **Migration 015** 起按事务顺序追加到 `MIGRATIONS` 末尾，严禁修改 `001~014` 历史迁移；凭据/Token/Cookie 一律存入 `SecretStore`（`src/main/modules/security/secret-store.ts`），绝不明文落库或传给渲染层。
5. **IPC 与设置读取铁律**：
   - 新增 IPC 遵循四步：`src/shared/ipc-channels.ts` 常量 → `src/main/ipc/index.ts`（单文件注册，勿拆散）→ `src/preload/index.ts` 暴露 → `src/shared/types` 共享类型；
   - **`SETTINGS.GET` 直接返回裸值，不包 `{ ok, data }`**！渲染层读配置一律使用 `src/renderer/utils/read-setting.ts` 的 `readSetting`，严禁写 `getSettings(k)?.data`；单测中假 IPC 返回形状必须与真实 handler 严格一致。
6. **UI 与可访问性铁律**：拒绝横向滚动条（`1280×800` 视频窗口与 `380×740` 竖屏音乐模式均自动换行）、列表页必须区分「加载中 / 空 / 可重试错误态 `role="alert"`」、异步操作带 Toast + 乐观更新失败回滚、自绘控件支持键盘操作与统一 `focus-ring`。

---

## 二、 开发计划排期总表（M1 ~ M5 共 28 个工作包）

| 编号 | 里程碑 | 功能工作包名称 | 优先级 | 涉及分层（Main / SQLite / Renderer / MPV） | 关键依赖 |
| :---: | :---: | :--- | :---: | :--- | :---: |
| `QYP4-001` | **M1** | **多版本片源优选器（MediaSources 智能选源 + 手动切换）** | **P0** | Main(`playback-resolver`) + Renderer(`Detail`, `Settings`) | 无 |
| `QYP4-001b` | **M1** | **外观主题引擎（浅色 / 深色 / 跟随系统三态切换）** | **P0** | Main(`nativeTheme`, `TitleBar`) + Renderer(`index.css`, `theme-store`) | 无 |
| `QYP4-002` | **M1** | **媒体库三视图切换、排版密度/分辨率角标与多维排序筛选** | **P0** | Main(`jellyfin-client`, `catalog/query`) + Renderer(`LibraryBrowse`, `PosterCard`) | `QYP4-001b` |
| `QYP4-003` | **M1** | **卡片右键菜单、批量操作模式、影视片单与历史多服修复** | **P0** | SQLite(`Mig 015-016`) + Main(`online-connector`, `storage`) + Renderer(`History`, `Playlists`) | 无 |
| `QYP4-004` | **M1** | **首页增强（Next Up 去重、合集行）与全局跨源搜索弹窗（`Ctrl+K` + 历史）** | **P1** | Main(`unified-query`, `jellyfin-client`) + Renderer(`Home`, `GlobalSearchModal`) | 无 |
| `QYP4-005` | **M1** | **本地/WebDAV 海报渲染闭环与 NFO 刮削偏好开关** | **P1** | Main(`cover-service`, `local/webdav-scanner`) + Renderer(`LibraryBrowse`, `Settings`) | 无 |
| `QYP4-006` | **M1** | **服务器类型自动嗅探、局域网 UDP/子网发现与 RTT 延迟测速** | **P1** | Main(`lan-discovery`, `server-detector`, `server-ping`) + Renderer(`ServerForm`, `SourceSwitcher`) | 无 |
| `QYP4-007` | **M1** | **详情页补完：剧集正/倒序与列表态、演员头像与作品集、合集与相似推荐** | **P1** | Main(`jellyfin-client`) + Renderer(`Detail`, `EpisodeGrid`, `ActorModal`) | 无 |
| `QYP4-008` | **M2** | **智能音轨/字幕按剧记忆 + MPV 原生主/副双语字幕系统** | **P0** | SQLite(`Mig 017`) + Main(`player-core`, `track-matcher`) + MPV(`uosc` 菜单) | 无 |
| `QYP4-009` | **M2** | **6 档转码清晰度动态切换（MPV 内无缝切流）与直连失败自动降级** | **P0** | Main(`jellyfin/emby-client`, `player-core`) + MPV(`uosc` 画质菜单) | `QYP4-001` |
| `QYP4-010` | **M2** | **字幕外观全面定制 + 在线服务端远程字幕搜索下载与挂载** | **P1** | Main(`online-connector`, `player-core`) + Renderer(`Detail`, `PlaybackSettings`) | 无 |
| `QYP4-011` | **M2** | **4 分区系统设置重构、缓存管控面板、QoS 播放指标与 IP 隐私脱敏** | **P1** | Main(`qos-metrics`, `cache-manager`, `diagnostics`) + Renderer(`Settings`) | `QYP4-001b` |
| `QYP4-012` | **M2** | **视频高光时间点书签系统（`B` 键打点）与服务端章节注入** | **P1** | SQLite(`Mig 018`) + Main(`player-core`) + MPV(`uosc` 章节/书签) + Renderer(`Detail`) | 无 |
| `QYP4-014` | **M2** | **4 档网络缓冲策略预设 + HDR 色调映射与多声道直通/夜间音频增强** | **P1** | Main(`mpv-process`, `player-core`) + Renderer(`PlaybackSettings`) | 无 |
| `QYP4-015` | **M2** | **5 种视频调色滤镜、画面旋转/镜像/裁切、倍速记忆、A-B 复读与长按倍速** | **P1** | Main(`player-core`, `mpv-bindings`) + MPV(`uosc` + `hold-speed.lua`) | 无 |
| `QYP4-016` | **M2** | **MPV 窗内连播倒计时交互、视频睡眠定时（含播完本集）与「纯听剧省电模式」** | **P1** | Main(`auto-next`, `sleep-timer`, `player-core`) + Renderer(`Detail`, `Settings`) | 无 |
| `QYP4-013` | **M3** | **OpenList / AList 统一媒体源接入（目录树浏览、搜索与直链播放）** | **P1** | SQLite(`Mig 019`) + Main(`library-sources/openlist`, `unified-query`) + Renderer(`MediaSources`, `Browse`) | 无 |
| `QYP4-017` | **M3** | **MPV `libass` 高性能实时弹幕系统（抓取匹配 + 动态 ASS 编译 + 样式控制）** | **P1** | Main(`danmaku/service`, `danmaku/ass-compiler`, `player-core`) + MPV(`danmaku.lua` + `uosc`) | 无 |
| `QYP4-018` | **M3** | **Jellyfin Trickplay 雪碧图预览加速、uosc 画中画按钮贴边与快捷键速查** | **P2** | Main(`trickplay-bridge`) + MPV(`thumbfast`/`uosc`, `mpv-bindings`) + Renderer(`Shortcuts`) | 无 |
| `QYP4-019` | **M3** | **调用系统外部播放器（VLC/IINA/PotPlayer）、复制直链与 DLNA 投屏** | **P2** | Main(`external-player`, `dlna-caster`) + Renderer(`Detail`) | 无 |
| `QYP4-020` | **M4** | **Subsonic / OpenSubsonic（Navidrome）音乐源接入与远程曲库搜索** | **P1** | SQLite(`Mig 020`) + Main(`subsonic-client`, `stream-protocol`) + Renderer(`Music`, `Playlists`) | 无 |
| `QYP4-021` | **M4** | **系统级媒体播控（MPRIS/SMTC/macOS）+ 播放队列抽屉 + 点击歌词跳转 + 黑胶视图** | **P1** | Renderer(`media-session-bridge`, `LyricsPanel`, `QueueDrawer`, `VinylView`) | 无 |
| `QYP4-022` | **M5** | **115 云盘挂载（官方扫码/Cookie 持久化、目录面包屑、pickcode 直链透传播放）** | **P2** | SQLite(`Mig 021`) + Main(`pan115-client`, `SecretStore`, `StreamHeaderCache`) + Renderer(`Pan115`) | `QYP4-013` |
| `QYP4-023` | **M5** | **离线下载中心（单片/整季队列、断点续传、磁盘配额与离线优先播放）** | **P2** | SQLite(`Mig 022`) + Main(`download-manager`, `playback-resolver`) + Renderer(`Downloads`, `Detail`) | 无 |
| `QYP4-024` | **M5** | **Trakt 观影进度实时同步（OAuth 设备码/Token 校验 + Scrobble 状态机）** | **P2** | Main(`trakt-service`, `playback-state`, `SecretStore`) + Renderer(`Settings`) | 无 |
| `QYP4-025` | **M5** | **豆瓣评分与短评联动（严格遵循 ADR-0006 评审门禁与只读强缓存契约）** | **P3** | Main(`plugins/douban`, `plugin_cache`) + Renderer(`Detail`, `Settings`) | **ADR-0006 签认** |
| `QYP4-026` | **M5** | **自定义音乐音源沙箱评估与接入（可选，受控 Worker/VM 隔离）** | **P3** | Main(`lx-sandbox-worker`) + Renderer(`MusicSources`) | **安全评审** |

---

## 三、 各工作包详细设计方案与验收标准

### 里程碑 M1：主题、片库检索与详情核心体验

#### `QYP4-001` 多版本片源优选器（MediaSources 智能选源 + 手动切换）
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/playback/smart-version-selector.ts`、`media-spec-helper.ts`
- **设计思路**：
  1. 扩展 `src/main/modules/online-connector/jellyfin-client.ts` 中 `MediaSources` 字段解析，提取 `Id`、`Name`、`Size`、`Bitrate`、视频流 `Width/Height/Codec/VideoRangeType(SDR/HDR10/HLG/DOVI)`、音频流声道与编码，映射为 `MediaVersionSpec`。
  2. 新建纯函数 `src/main/modules/playback-state/version-selector.ts`，支持三种策略（持久化键 `playback.versionPreference`）：
     - `auto`（智能均衡，默认）：结合 `playback.hwdec`——当 `hwdec === 'no'`（老机软解）时，优先选择 `≤1080P` 且编码为 `h264` 的高码率版本（规避软解 4K HEVC/AV1 卡顿）；开启硬解时优先高分辨率与高动态范围。
     - `quality`（画质优先）：像素量 → 动态范围 → 码率降序。
     - `low-latency`（流畅优先）：按码率升序优选 `1080P/720P H.264`。
  3. 当 `MediaSources.length > 1` 时，在 `src/renderer/pages/Detail/index.tsx` 主播放按钮上方展示紧凑版本选择器（标注推荐项），选中 `mediaSourceId` 透传给 `handlePlay` → `resolvePlayback` 及进度上报。
- **验收标准**：
  - [ ] 单版本影片不显示选择器；多版本影片准确展示各版本分辨率、编码、HDR、码率与文件大小。
  - [ ] `hwdec === 'no'` + `auto` 策略下，面对 `[4K HEVC 50M, 1080P H264 10M]` 自动默认选中 `1080P H264 10M`（含单测）。
  - [ ] 手动切换版本播放时，直连/转码 URL 与 `/Sessions/Playing` 上报的 `MediaSourceId` 严格一致。

#### `QYP4-001b` 外观主题引擎（浅色 / 深色 / 跟随系统三态切换）
- **设计思路**：
  1. `tailwind.config.cjs` 开启 `darkMode: 'class'`；在 `src/renderer/index.css` 增补 `.dark` 语义变量集（深空灰底色、卡片层、边框与毛玻璃侧栏/标题栏/浮层暗色规则），清理各页面写死的 `bg-white`、`bg-black/[0.04]`，统一替换为语义 token。
  2. 主进程新增系统主题查询与 `nativeTheme.on('updated')` 通知；配置存入 `ui.theme`（`'system' | 'dark' | 'light'`，经 `readSetting` 读取），启动时同步挂载 `document.documentElement.classList.toggle('dark', isDark)` 防止白屏闪烁。
- **验收标准**：
  - [ ] 支持「浅色 / 深色 / 跟随系统」即时切换并跨重启记忆，启动零闪烁。
  - [ ] 深色模式下影视全页面、380×740 音乐竖屏、400×240 精简浮窗文字对比度均 ≥ 4.5:1，无亮白残留色块；`DeskLyrics` 桌面透明歌词窗不受背景色影响。

#### `QYP4-002` 媒体库三视图切换、排版密度/角标开关与多维排序筛选
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/api/library-filter-helper.ts`、`library-layout-store.ts`
- **设计思路**：
  1. `src/renderer/pages/LibraryBrowse/index.tsx` 新增三视图切换（`library.viewMode`: `poster` 2:3 海报墙 / `backdrop` 16:9 横图 / `list` 紧凑列表），以及网格密度档位（`library.gridDensity`: 紧凑 / 标准 / 舒展）。
  2. `PosterCard` 新增可选分辨率/HDR 角标，受设置项 `library.showResolutionBadge`、`library.showRatingBadge`、`library.showYear` 独立控制。
  3. 增加排序与多维筛选工具栏：在线库透传 `SortBy`（`SortName/DateCreated/CommunityRating/PremiereDate`）、`SortOrder`、`Genres`（`/Genres?ParentId=`）、`Filters`（`IsUnplayed/IsPlayed/IsFavorite`）、年代区间、最低评分；本地/WebDAV Catalog 同步扩展 `src/main/modules/catalog/query-service.ts` 的 SQL 排序过滤。
- **验收标准**：
  - [ ] 三态视图与密度档位跨会话记忆，1280×800 窗口下自动换行无横向滚动条。
  - [ ] 角标开关实时控制分辨率、评分、年份显隐。
  - [ ] 在线库与本地库在组合筛选 + 排序下分页加载准确无重无漏，支持一键重置筛选。

#### `QYP4-003` 卡片右键菜单、批量操作模式、影视片单与历史多服修复
- **设计思路**：
  1. **SQLite 追加迁移**：
     - Migration: `ALTER TABLE watch_history ADD COLUMN server_id INTEGER; ALTER TABLE playback_progress ADD COLUMN server_ref_id INTEGER;`，写入时保存归属 `server_id`，彻底修复 `History/index.tsx` 在多台同类型服务器下报“无法确定该记录的服务器”的缺陷。
     - Migration: 新建影视自定义片单表 `video_playlists` 与 `video_playlist_items`（与音乐 `playlists` 表物理隔离）。
  2. `JellyfinClient` 增加 `markPlayed(itemId)` / `markUnplayed(itemId)`（`POST/DELETE /Users/{uid}/PlayedItems/{id}`），联动更新本地进度。
  3. 为 `PosterCard` 增加右键上下文菜单（及键盘聚焦可达的 `⋯` 按钮）：立即播放、从头播放、标记已看/未看、收藏切换、加入影视片单、清除进度。
  4. `LibraryBrowse` 增加「批量管理」多选模式（支持 `Shift+点击` 区间连选），底部浮动栏支持批量标已看/未看、批量收藏、批量加片单。
  5. 首页顶部增加「片单」Tab（与「首页」「收藏」并列），支持创建、重命名、删除、拖拽排序与顺序播放。
- **验收标准**：
  - [ ] 连接 ≥2 台 Emby 服务器播放后，在「历史」页点击记录 100% 路由至正确服务器详情页。
  - [ ] 右键菜单与批量操作具备乐观更新与失败回滚，标记已看同步至服务端 UserData。
  - [ ] 影视片单增删改排完整持久化，不污染音乐模式歌单。

#### `QYP4-004` 首页增强（Next Up 去重、合集行）与全局跨源搜索（`Ctrl+K` + 搜索历史）
- **设计思路**：
  1. `JellyfinClient` 新增 `getNextUp`（`/Shows/NextUp`）与 `getBoxSets`；`unified-query.ts` 新增 `unifiedNextUp` 并对已在 `ContinueWatching` 出现的同一单集按 `MediaRef` 自动去重。
  2. 新增 `CommandOrControl+K` 全局搜索弹窗（并升级首页右上角搜索支持跨全源检索），`PosterCard` 支持展示来源徽标（服务器名/WebDAV/本地）；在 `search.history` 维护最近 10 条搜索词。
- **验收标准**：
  - [ ] 首页展示「接下来播放（Next Up）」与「精选合集」，且 Next Up 与继续观看无重复单集。
  - [ ] `Ctrl/Cmd+K` 随时唤起跨源搜索，结果带来源标识，最近 10 条搜索历史支持点击复搜、单删与清空。

#### `QYP4-005` 本地/WebDAV 海报渲染闭环与 NFO 刮削偏好开关
- **设计思路**：
  1. 扫描本地与 WebDAV 视频目录时，探测同目录 `poster.(jpg|png|webp)`、`folder.jpg`、`<video>-poster.jpg` 及 NFO 内本地封面，落入受管图片缓存分区并通过 `qy-file://` 安全协议提供给 `LibraryBrowse` 与 `Home`（修复当前 `imageUrl: undefined`）。
  2. 新增设置项 `scraper.enableNfo` 与 `scraper.preferNfoPoster` 控制扫描行为。
- **验收标准**：
  - [ ] 本地与 WebDAV 含海报的视频条目在首页、浏览页、详情页均正常显示封面；关闭 NFO 开关后新增扫描仅按文件名解析。

#### `QYP4-006` 服务器自动嗅探、局域网自动发现与 RTT 延迟测速
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/discovery/lan-discovery.ts`、`server-ping.ts`
- **设计思路**：
  1. `server-detector.ts`：自动规范化输入的 IP/域名与端口，并发探测 `/System/Info/Public` 与 `/emby/System/Info/Public`，自动识别 Jellyfin / Emby 并回填服务器名。
  2. `lan-discovery.ts`：优先通过 `node:dgram` 向 `255.255.255.255:7359` 发 `"who is JellyfinServer?"` / `"who is EmbyServer?"` 毫秒级广播发现，辅以受控并发（`≤24`）子网 `:8096/:8920/:5244` 端口探测（支持自定义子网前缀）。
  3. `server-ping.ts`：测量各活跃源 HTTP RTT 毫秒数，在 `SourceSwitcher` 与媒体源列表展示延迟徽标。
- **验收标准**：
  - [ ] 仅输 `IP:端口` 可自动识别服务端类型与名称；局域网扫描 2 秒内返回可用实例且及时关闭 UDP socket 无泄漏；延迟徽标准确反映在线/离线与 ms 值。

#### `QYP4-007` 详情页补完：剧集正/倒序与列表态、演员头像与作品集、合集与相似推荐
- **设计思路**：
  1. `Detail/index.tsx` 分集区增加「正序/倒序」切换与「缩略图网格 / 紧凑列表」切换；本地 Catalog 详情补齐分季 Tab。
  2. 补齐 `People` 的 `Id` 与 `PrimaryImageTag` 渲染真实演员圆形头像；点击演员打开 `ActorFilmographyDialog`（查询 `PersonIds={id}`）展示库内参演作品并支持跳转。
  3. 支持 `BoxSet` 类型详情页列出合集内影片；普通电影/剧集详情底部拉取 `/Items/{id}/Similar` 展示「相似推荐」。
- **验收标准**：
  - [ ] 分集正/倒序与视图切换流畅；演员显示真实头像且点击可浏览并跳转其参演作品；BoxSet 子列表与相似推荐正常展示。

---

### 里程碑 M2：MPV 观影内核与双语字幕、清晰度、音频高级控制

#### `QYP4-008` 智能音轨/字幕按剧记忆 + MPV 原生主/副双语字幕系统
- **设计思路**：
  1. 设置页新增首选音轨语言与首选字幕语言（映射 MPV `--alang` / `--slang`）。
  2. SQLite 追加 `track_preferences` 表，按 `series:{provider}:{serverId}:{seriesId}` 记录用户主动切换的音轨/主字幕/副字幕语言特征与 `sub-delay`，切集 `file-loaded` 后自动匹配应用。
  3. 利用 MPV `0.32` 原生 `secondary-sid` 属性实现零开销主/副双语同屏字幕（主轨底部、副轨顶部），通过 `uosc` 自定义菜单暴露「副字幕（双语）选择」与「字幕延迟微调」（对不支持 `secondary-sid` 的系统旧 mpv 0.29 自动 catch 降级提示）。
- **验收标准**：
  - [ ] 第 1 集选定的音轨语言、字幕语言与双语副字幕在第 2 集起播后自动沿用匹配；主/副双语字幕在 MPV 窗口上下清晰渲染无冲突。

#### `QYP4-009` 6 档转码清晰度动态切换（MPV 内无缝切流）与直连失败自动降级
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/playback/quality-preset-helper.ts`
- **设计思路**：
  1. 支持 `direct`（原画直连）、`1080p-10m`、`1080p-6m`、`720p-4m`、`720p-2m`、`480p-1m` 六档清晰度。
  2. 在详情页及 MPV `uosc` 控制栏提供「画质」菜单：切换时先向旧 `PlaySessionId` 发送 `/Sessions/Playing/Stopped` 释放服务端旧转码进程，再携带当前 `currentTime` 重新 `loadfile` 新档位 URL 无缝续播。
  3. 监听 MPV 起播阶段直连流 `end-file (reason=error)`，自动回退默认转码档位重试一次（带单次哨兵防死循环）并 OSD/Toast 提示。
- **验收标准**：
  - [ ] 播放途中切换清晰度能在原时间点（误差 `≤2s`）无缝续播，服务端不残留旧转码会话；直连报错自动触发一次转码兜底。

#### `QYP4-010` 字幕外观全面定制 + 在线服务端远程字幕搜索下载与挂载
- **设计思路**：
  1. 设置页与 `uosc` 菜单提供字幕字号（`sub-font-size`）、距底位置（`sub-pos`）、不透明度/黑底框（`sub-color`/`sub-back-color`）、随窗口缩放与 ASS 样式覆盖开关，经 IPC `setProperty` 实时生效。
  2. 对接 Jellyfin/Emby `/Items/{id}/RemoteSearch/Subtitles/{lang}` 与下载接口，在在线详情页支持搜索下载远程字幕，同时允许在线条目导入挂载本地 `.srt/.ass/.vtt` 外挂字幕。
- **验收标准**：
  - [ ] 播放中调整字幕字号/位置/透明度即时生效；在线详情页可搜下远程字幕或挂载本地外挂字幕并持久化。

#### `QYP4-011` 4 分区系统设置重构、缓存管控面板、QoS 播放指标与 IP 隐私脱敏
- **设计思路**：
  1. 视频模式设置页重构为 `播放与音画` | `片库与外观` | `快捷键` | `存储与关于` 四页签（音乐模式保持独立音乐配置域不混排）。
  2. 打通主进程已有的 `cacheManager` 与 `diagnostics` 模块，展示各缓存分区体积、一键清扫（保护 `lyrics`/`subtitles`）与一键复制脱敏诊断摘要。
  3. 新建 `qos-metrics.ts` 采集首帧耗时 TTFF（`loadfile`→`file-loaded`）、缓冲卡顿次数（`paused-for-cache`）、软/硬解与转码比例、API P95 延迟；新增 `security.maskServerUrl` 界面服务器地址打码开关。
- **验收标准**：
  - [ ] 缓存清扫不伤及歌词与字幕；QoS 指标真实反映播放耗时与卡顿；开启地址打码后 UI 全链路隐藏真实 IP/域名。

#### `QYP4-012` 视频高光时间点书签系统（`B` 键打点）与服务端章节注入
- **设计思路**：
  1. SQLite 追加 `media_bookmarks` 表；MPV 绑定 `b` 键发送 `script-message qy-add-bookmark`，主进程记录当前时间点并回显 MPV OSD，同时在 `uosc` 菜单与详情页展示书签列表供一键回跳、改名与删除。
  2. 拉取 Jellyfin `Chapters` 元数据，当流无内嵌章节时在 `file-loaded` 后通过 `ipc.setProperty('chapter-list', ...)` 注入 MPV，点亮 `uosc` 进度条章节刻度。
- **验收标准**：
  - [ ] MPV 内按 `B` 键打点即刻落库并 OSD 提示，详情页与 MPV 书签菜单均可秒跳对应时间点；转码流正常显示服务端章节刻度。

#### `QYP4-014` 4 档网络缓冲策略预设 + HDR 色调映射与多声道直通/夜间音频增强
- **设计思路**：
  1. 提供「弱网秒开(15s/64M)」「均衡默认(60s/256M)」「4K 预载(120s/512M)」「极客大容量(300s/1024M，低内存机器给告警)」四档预设。
  2. 提供 HDR→SDR 色调映射（`auto/bt.2446a/hable/reinhard/mobius`）、视频声道模式（立体声下混 `stereo` / 多声道自适应 / HDMI 源码直通 `audio-spdif`）及仅作用于视频会话的低音增强/夜间对白增强（`acompressor`，切回音乐模式严格复位不串扰）。
- **验收标准**：
  - [ ] 缓冲档位在 MPV `stats` 面板实时可验；5.1 片源开启立体声下混+夜间模式后对白清晰，且不影响音乐模式 EQ 链路。

#### `QYP4-015` 5 种视频调色滤镜、画面旋转/镜像/裁切、倍速记忆、A-B 复读与长按倍速
- **设计思路**：
  1. 基于 MPV 原生 `brightness/contrast/saturation/gamma` 实现「标准原画 / 暖色护眼 / 暗场增强 / 鲜艳通透 / 经典黑白」5 种零开销滤镜并持久化。
  2. 集成画面旋转（`video-rotate` 0/90/180/270）、水平镜像（`hflip`）、超宽屏裁切去黑边（`panscan`）、A-B 区间复读（`ab-loop`）与「记住上次倍速」开关。
  3. 编写兼容 Lua 5.1/5.2 的 `resources/mpv-config/scripts/hold-speed.lua`：短按 `Right` 快进 5s，按住 `Right` ≥250ms 临时 `2.0x` 倍速播放，松开精准恢复原倍速。
- **验收标准**：
  - [ ] 5 种滤镜、旋转、镜像、裁切、A-B 循环与倍速记忆全部生效；长按右键 2x 加速并在松开后精准恢复原倍速（如 `1.25x`→`2.0x`→`1.25x`）。

#### `QYP4-016` MPV 窗内连播倒计时交互、视频睡眠定时（含播完本集）与「纯听剧省电模式」
- **设计思路**：
  1. 连播倒计时支持 `3~15s` 配置，并在倒计时期间每秒同步刷新 MPV 窗内 OSD 提示（支持在 MPV 内直接按 `Esc` 取消或 `Enter` 立即切集）；增加全局默认片头/片尾跳过秒数配置。
  2. 视频设置与 `uosc` 菜单接入睡眠定时，新增 `'end-of-item'`（播完当前集/曲停止并阻断 `autoNext`）。
  3. 新增视频「纯听剧模式」：动态置 `vid=no` 释放视频解码与窗口，仅保留音频播放与 10s 进度同步，可随时一键恢复视频画面。
- **验收标准**：
  - [ ] MPV 全屏下可见连播倒计时并可按键取消；「播完本集停止」在集尾准确停播不连播；「纯听剧模式」显著降低 CPU 占用且恢复画面不断流。

---

### 里程碑 M3：OpenList 挂载、MPV 实时弹幕、Trickplay 与投屏

#### `QYP4-013` OpenList / AList 统一媒体源接入
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/openlist/openlist-client.ts`
- **设计思路**：
  1. SQLite 追加独立远程挂载表 `remote_mounts`（不动旧 `library_sources` 的 CHECK 约束），Token/密码存 `SecretStore`。
  2. 实现 `openlist-client.ts`（`/api/fs/list`、`/api/fs/get`、`/api/fs/search`），提供免预扫面包屑目录树浏览（同时为现有 WebDAV 补齐同款免扫目录树浏览），自动探测同目录外挂字幕与 `.nfo`，取 `raw_url` 直连 MPV，进度接入首页继续观看与跨源搜索。
- **验收标准**：
  - [ ] OpenList 认证、多级面包屑浏览、外挂字幕自动加载、直链播放续播与全局搜索全链路打通，凭据加密无泄漏。

#### `QYP4-017` MPV `libass` 高性能实时弹幕系统
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/danmaku/danmaku-service.ts`
- **设计思路**：
  1. 主进程实现弹幕匹配/搜索与本地 XML/JSON 弹幕导入（缓存于 `plugin_cache`）。
  2. 纯函数 `ass-compiler.ts` 实现防追尾碰撞的轨道排布算法，支持调节透明度（`0.2~1.0`）、字号、速度、显示区域（`1/4`、`1/2`、`3/4`、`全屏`）、顶底屏蔽与时间偏移（`±30s`）。
  3. 通过 MPV Lua 脚本 `danmaku.lua` 的 `mp.create_osd_overlay("ass-events")` 按时间窗渲染弹幕——**完全不占用 `sid` 与 `secondary-sid`，实现「主字幕 + 副字幕双语 + 实时弹幕」三者同屏无冲突共存**！`D` 键一键开关，`uosc` 菜单内调参。
- **验收标准**：
  - [ ] 弹幕密集场景（>2000 条）防重叠正常、软解模式下流畅无掉帧；调整区域/透明度/偏移 1 秒内生效；开关弹幕不影响主/副字幕轨道。

#### `QYP4-018` Jellyfin Trickplay 雪碧图预览加速、uosc 画中画按钮贴边与快捷键速查
- **设计思路**：
  1. 对存在 Jellyfin 10.9+ `Trickplay` 雪碧图的在线视频优先使用服务端预生成缩略图，并在 `busy/critical` 高负载下自动抑制远程 4K 流的本地 `thumbfast` 重解码。
  2. `uosc` 控制栏增加画中画按钮，进入 PiP 自动置顶缩至右下角，退出还原原窗口 bounds。
  3. 补齐全部新快捷键定义，主窗口与 MPV 内按 `?` 呼出中文快捷键速查面板。
- **验收标准**：
  - [ ] Trickplay 预览响应 `<300ms`；PiP 进入贴右下角、退出还原原位；`?` 速查表准确展示用户当前键位。

#### `QYP4-019` 调用系统外部播放器、复制直链与 DLNA 局域网投屏
- **设计思路**：
  1. 自动探测 Linux/macOS/Windows 已安装的外部播放器（VLC / IINA / PotPlayer / Celluloid / SMPlayer + 自定义路径）并在详情页一键拉起或复制串流直链。
  2. 基于纯 Node `dgram` SSDP + HTTP SOAP `AVTransport` 实现零原生依赖的 DLNA 局域网电视投屏发现与推送。
- **验收标准**：
  - [ ] 准确列出并拉起本机外部播放器；一键复制直链；3 秒内发现局域网 DLNA 设备并成功推送起播。

---

### 里程碑 M4：Subsonic 音乐生态与系统集成

#### `QYP4-020` Subsonic / OpenSubsonic（Navidrome）音乐源接入与远程曲库搜索
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/music-source/subsonic-client.ts`
- **设计思路**：
  1. 实现 Subsonic `v1.16.1` MD5+Salt 签名认证客户端（密码存 `SecretStore`），支持专辑、歌手、歌单、歌词（归一 LRC）、Scrobble 与 `search3` 远程搜索。
  2. 音频流与封面统一走主进程 `qy-stream://` 认证代理，使 Subsonic 无损音频直接进入 `WebAudioEngine` 享受实时 64 带功放频谱与 10 段参量 EQ；同时为 Jellyfin/Emby 音乐浏览补上远程搜索框。
- **验收标准**：
  - [ ] Navidrome 连接、浏览、搜索、歌单与歌词正常；FLAC 播放出真实实时频谱与参量 EQ，渲染层无任何明文凭证。

#### `QYP4-021` 系统级媒体播控（MPRIS/SMTC/macOS）+ 播放队列抽屉 + 点击歌词跳转 + 黑胶视图
- **设计思路**：
  1. 新增 `media-session-bridge.ts` 对接 Chromium `navigator.mediaSession`（仅活跃会话注册，恢复态 `restored && !engine` 不抢媒体键），同步歌名、歌手、封面与切歌动作至 Linux MPRIS / Win SMTC / macOS 控制中心。
  2. `LyricsPanel` 支持点击任意歌词行 Seek 跳转；新增 `MusicQueueDrawer` 队列抽屉（查看、点播、插队下一首、移除）；新增沉浸式黑胶/大频谱/全屏歌词切换视图（高负载自动暂停黑胶旋转动画）。
- **验收标准**：
  - [ ] 三端系统媒体中心正常显示封面与歌名并可切歌；点击歌词精准跳转；播放队列抽屉在双引擎及各循环/随机模式下行为一致。

---

### 里程碑 M5：115 云盘、离线下载中心与第三方平台联动

#### `QYP4-022` 115 云盘挂载（扫码/Cookie 登录、目录浏览、pickcode 直链透传播放）
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/pan115/pan115-client.ts`
- **设计思路**：支持官方扫码与手动 Cookie 登录（加密存 `SecretStore`），内置请求限流防风控，支持面包屑目录浏览、同级字幕/NFO 探测，解析直链后将匹配的 `User-Agent` 与 `Cookie` 注入 `StreamHeaderCache` → MPV `http-header-fields` 直连秒播。
- **验收标准**：
  - [ ] 扫码/Cookie 登录持久化且无明文落盘；目录浏览流畅；视频直链 `<2s` 唤起 MPV 并支持任意拖动 Seek 与断点续播。

#### `QYP4-023` 离线下载中心（单片/整季队列、断点续传、磁盘配额与离线优先播放）
- **设计思路**：SQLite 追加 `offline_downloads` 表；主进程实现支持 `.part` 临时文件与 HTTP `Range` 断点续传的下载队列（并发 ≤2，支持单片与整季批量入队、自定义存储目录）；改造 `playback-resolver.ts` 优先命中已完成的本地离线文件实现脱网零流量秒播。
- **验收标准**：
  - [ ] 下载暂停/恢复/重启续传与删除清理正常；断网状态下点击已缓存剧集自动走本地离线文件正常播放。

#### `QYP4-024` Trakt 观影进度实时同步
- **手机端参考**：`/home/qiuyuan/vscode/qy-player-mobile/src/services/sync/trakt-service.ts`
- **设计思路**：支持 Trakt Client ID + OAuth 设备码/Token 认证（存 `SecretStore`）；提取 `ProviderIds(Imdb/Tmdb/Tvdb)`，在 `PlaybackStateManager` 旁路异步非阻塞上报 `/scrobble/start|pause|stop`（超时 5s 静默容错，绝不阻塞本地保存与播放）。
- **验收标准**：
  - [ ] 观影实时同步至 Trakt `Watching now` 及完播标记；断网时对本地播放零阻塞。

#### `QYP4-025` & `QYP4-026` 豆瓣评分短评实验插件与自定义音源沙箱（按需可选）
- `QYP4-025`：严格遵照 `docs/decisions/0006-douban-provider.md`（公开页只读、串行间隔 ≥3s、`plugin_cache` 30 天强缓存、结构变化 `UPSTREAM_CHANGED` 自动熔断、默认关闭且标注实验性）。
- `QYP4-026`：若启用自定义音源脚本，必须置于受控 `worker_threads` + `vm.createContext` 白名单沙箱（禁 `fs`/`process`/内网 IP，5s 超时强杀）。

---

## 四、 提交前统一验收门禁命令

```bash
npx tsc --noEmit -p tsconfig.json && npx tsc --noEmit -p tsconfig.node.json
npm run test:main && npm run test:render && npm run quality
```
