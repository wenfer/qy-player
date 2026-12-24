export const IPC_CHANNELS = {
  PLAYER: {
    LOAD_FILE: 'player:load-file',
    RESOLVE: 'player:resolve',
    CONTROL: 'player:control',
    GET_STATE: 'player:get-state',
    GET_TRACKS: 'player:get-tracks',
    PROBE_ITEM: 'player:probe-item',
    ON_STATE_CHANGE: 'player:on-state-change',
    /** 当前播放的媒体快照（QYP3-068q）：手动上一集/下一集据此定位当前集。 */
    GET_MEDIA_CONTEXT: 'player:get-media-context',
    /** 主进程权威查询当前剧集的上一集/下一集目标。 */
    GET_ADJACENT_EPISODE: 'player:get-adjacent-episode',
    /** 更新切集导航状态（上一集/下一集是否可用/隐藏）。 */
    SET_EPISODE_NAV: 'player:set-episode-nav',
    /** 动态切换播放清晰度档位（6 档）。 */
    SET_QUALITY: 'player:set-quality',
    /** 纯听剧省电模式（QYP4-016：vid=no + force-window=no 动态切换与状态推送）。 */
    SET_AUDIO_ONLY: 'player:set-audio-only',
    GET_AUDIO_ONLY: 'player:get-audio-only',
    ON_AUDIO_ONLY_CHANGE: 'player:on-audio-only-change',
    /** 主进程 L0 播放会话快照查询与变更推送（ADR-0010）。 */
    GET_SESSION: 'player:get-session',
    ON_SESSION_CHANGE: 'player:on-session-change',
  },
  LIBRARY: {
    OPEN_FILE: 'library:open-file',
    OPEN_FOLDER: 'library:open-folder',
    GET_RECENTLY_PLAYED: 'library:get-recently-played',
    CLEAR_HISTORY: 'library:clear-history',
    DELETE_HISTORY: 'library:delete-history',
    CLEAR_ITEM_PROGRESS: 'library:clear-item-progress',
  },
  DIAGNOSTICS: {
    SUMMARY: 'diagnostics:summary',
    QOS: 'diagnostics:qos',
  },
  CACHE: {
    LIST: 'cache:list',
    SWEEP: 'cache:sweep',
  },
  MUSIC: {
    GET_ALBUMS: 'music:get-albums',
    GET_ALBUM_TRACKS: 'music:get-album-tracks',
    GET_TRACKS: 'music:get-tracks',
    /** 歌手聚合 / 单歌手专辑（QYP3-008a）。 */
    GET_ARTISTS: 'music:get-artists',
    GET_ARTIST_ALBUMS: 'music:get-artist-albums',
    /** 收藏列表与收藏开关（QYP3-008a）。 */
    GET_FAVORITES: 'music:get-favorites',
    SET_FAVORITE: 'music:set-favorite',
    /** 播放期回填真实时长（QYP3-052）：扫描解析不出来的曲目，播放时补上。 */
    SET_TRACK_DURATION: 'music:set-track-duration',
    /**
     * 音效链热更新（QYP3-068v）：会话中改音效立刻生效（mpv 侧防抖后应用，
     * 因为改 af 会重建滤镜链）。renderer 内置引擎不走这里，直接改 AudioParam。
     */
    APPLY_AUDIO_CHAIN: 'music:apply-audio-chain',
    /**
     * 当前播放的音乐状态（QYP3-053）：只存"上次在放哪首 + 放到哪"，
     * **不写播放历史**（音乐的观看进度不再是持久化概念，只在本次会话内有效）。
     */
    SET_NOW_PLAYING: 'music:set-now-playing',
    /** 启动时读回上次的音乐状态（QYP3-053）：渲染层据此恢复播放条。 */
    GET_NOW_PLAYING: 'music:get-now-playing',
    /** 清除"当前播放的音乐"记录（QYP3-068p）：会话结束时不留下待播条目。 */
    CLEAR_NOW_PLAYING: 'music:clear-now-playing',
    /**
     * renderer 引擎服务器音乐会话（QYP3-038）：起播报告 Sessions/Playing，
     * 返回 playSessionId（Progress/Stopped 必须携带同一 id，Emby 才认）。
     */
    START_SERVER_SESSION: 'music:start-server-session',
    /** renderer 引擎服务器音乐进度上报（QYP3-038）：Progress/Stopped 回传服务器。 */
    REPORT_SERVER_PROGRESS: 'music:report-server-progress',
    GET_LYRICS: 'music:get-lyrics',
    /** 服务器曲目歌词（QYP3-020b）：Jellyfin 端点，Emby 无词。 */
    GET_SERVER_LYRICS: 'music:get-server-lyrics',
    /** 手动导入 .lrc（QYP3-021）：文件对话框 → 落盘到 lyrics 分区。 */
    IMPORT_LYRICS: 'music:import-lyrics',
    /** webaudio 起播/停止时上报激活态（媒体键双用途路由）。 */
    SET_ENGINE_ACTIVE: 'music:set-engine-active',
    /** 全局媒体键转发（renderer 引擎激活时 main → renderer）。 */
    ON_COMMAND: 'music:on-command',
    /**
     * main → renderer：音乐会话被非音乐媒体（视频）取代（QYP3-026）。
     * renderer 据此停掉 renderer 引擎并清空音乐控制条状态。
     */
    ON_SESSION_END: 'music:on-session-end',
    /**
     * 离线频谱（QYP3-050）：主进程是"当前 mpv 音乐曲目"的权威，所以取数据
     * 不带参数，返回 ready / pending / unavailable / failed / none 五态。
     */
    GET_SPECTRUM: 'music:get-spectrum',
    /** main → renderer：某曲目的离线频谱已算完（只带 mediaId，数据由上面那支取）。 */
    ON_SPECTRUM_READY: 'music:on-spectrum-ready',
  },
  /** 睡眠定时（P2）：到点暂停播放，音乐/视频通用（会话内有效，不持久化）。 */
  SLEEP: {
    GET_STATE: 'sleep:get-state',
    /** 设置分钟数（0 = 关闭）。 */
    SET: 'sleep:set',
    /** main → renderer：定时到点（renderer 侧停 renderer 引擎音乐）。 */
    ON_EXPIRED: 'sleep:on-expired',
  },
  DESKLYRICS: {
    /** 打开桌面歌词窗口（ADR-0008）。 */
    SHOW: 'desklyrics:show',
    HIDE: 'desklyrics:hide',
    /** 查询当前桌面歌词窗口开关及样式（修复设置页重进状态丢失）。 */
    STATUS: 'desklyrics:status',
    /** renderer → main：当前曲目 + 歌词 + 播放位置（节流 ≤10Hz）。 */
    STATE: 'desklyrics:state',
    /** main → 桌面歌词窗口：状态/样式推送。 */
    EVENT: 'desklyrics:event',
    /** 样式设置（字号/锁定）→ 应用并持久化。 */
    SET_STYLE: 'desklyrics:set-style',
  },
  PLAYLIST: {
    LIST: 'playlist:list',
    CREATE: 'playlist:create',
    RENAME: 'playlist:rename',
    DELETE: 'playlist:delete',
    GET_ITEMS: 'playlist:get-items',
    ADD_ITEMS: 'playlist:add-items',
    REMOVE_ITEM: 'playlist:remove-item',
    REORDER: 'playlist:reorder',
    EXPORT_M3U8: 'playlist:export-list',
    EXPORT_XSPF: 'playlist:export-xspf',
  },
  UNIFIED: {
    CONTINUE_WATCHING: 'unified:continue-watching',
    RECENT: 'unified:recent',
    SEARCH: 'unified:search',
    NEXT_UP: 'unified:next-up',
    BOX_SETS: 'unified:box-sets',
  },
  ONLINE: {
    GET_LIBRARIES: 'online:get-libraries',
    GET_ITEMS: 'online:get-items',
    GET_ITEM_DETAILS: 'online:get-item-details',
    GET_SIMILAR: 'online:get-similar',
    GET_GENRES: 'online:get-genres',
    MARK_PLAYED: 'online:mark-played',
    MARK_UNPLAYED: 'online:mark-unplayed',
    /** 服务器歌单条目（P2 只读）：`/Playlists/{id}/Items`。 */
    GET_PLAYLIST_ITEMS: 'online:get-playlist-items',
  },
  /** 影视自定义片单（QYP4-003，与音乐歌单 playlists 物理隔离）。 */
  VIDEO_PLAYLIST: {
    LIST: 'video-playlist:list',
    CREATE: 'video-playlist:create',
    RENAME: 'video-playlist:rename',
    DELETE: 'video-playlist:delete',
    GET_ITEMS: 'video-playlist:get-items',
    ADD_ITEMS: 'video-playlist:add-items',
    REMOVE_ITEM: 'video-playlist:remove-item',
    REORDER: 'video-playlist:reorder',
  },
  PROGRESS: {
    GET: 'progress:get',
    ON_UPDATED: 'progress:on-updated',
  },
  SETTINGS: {
    GET: 'settings:get',
    SET: 'settings:set',
    GET_SERVERS: 'settings:get-servers',
    SAVE_SERVER: 'settings:save-server',
    DELETE_SERVER: 'settings:delete-server',
    TEST_SERVER: 'settings:test-server',
    SECRETS_PERSISTENT: 'settings:secrets-persistent',
    DETECT_SERVER: 'settings:detect-server',
    DISCOVER_LAN: 'settings:discover-lan',
    PING_SOURCES: 'settings:ping-sources',
  },
  WINDOW: {
    /** 精简模式浮窗（QYP3-035）：主窗口原地缩小/复原。 */
    SET_COMPACT_MODE: 'window:set-compact-mode',
    /** 音乐模式（QYP3-044）：主窗口原地变竖窄屏，退出恢复原尺寸。 */
    SET_MUSIC_MODE: 'window:set-music-mode',
    /** 渲染层 reload 后回填窗口 profile（QYP3-044 修复）。 */
    GET_PROFILE: 'window:get-profile',
    /** 无边框窗口（QYP3-042）：自绘标题栏的三个按钮。 */
    MINIMIZE: 'window:minimize',
    TOGGLE_MAXIMIZE: 'window:toggle-maximize',
    CLOSE: 'window:close',
    IS_MAXIMIZED: 'window:is-maximized',
    /** 自绘缩放热区（QYP3-042）：按边/角 + 位移增量改 bounds。 */
    RESIZE_DELTA: 'window:resize-delta',
    /** main → renderer：最大化状态变化（按钮图标随之切换）。 */
    ON_MAXIMIZE_CHANGE: 'window:on-maximize-change',
  },
  /** 系统资源压力（QYP3-036）：主进程采样 loadavg，推送/查询压力档。 */
  RESOURCE: {
    GET_PRESSURE: 'resource:get-pressure',
    ON_PRESSURE: 'resource:on-pressure',
  },
  SHORTCUTS: {
    APPLY: 'shortcuts:apply',
    APPLY_MPV: 'shortcuts:apply-mpv',
  },
  // Phase 2 unified catalog domain (handlers land in QYP2-008+; the channel
  // names are part of the QYP2-002 contract and must not be renamed).
  CATALOG: {
    PICK_DIR: 'catalog:pick-dir',
    SOURCE_LIST: 'catalog:source-list',
    SOURCE_TEST: 'catalog:source-test',
    SOURCE_SAVE: 'catalog:source-save',
    SOURCE_REMOVE: 'catalog:source-remove',
    /** 来源转域（QYP3-055）：把已有来源改成音乐/影视来源（已索引内容不动）。 */
    SOURCE_SET_PURPOSE: 'catalog:source-set-purpose',
    /** 来源启用/禁用状态切换。 */
    SOURCE_SET_ENABLED: 'catalog:source-set-enabled',
    SOURCE_HEALTH: 'catalog:source-health',
    SCAN_START: 'catalog:scan-start',
    SCAN_CANCEL: 'catalog:scan-cancel',
    SCAN_EVENTS: 'catalog:scan-events',
    LIST: 'catalog:list',
    GET: 'catalog:get',
    SEARCH: 'catalog:search',
  },
  SUBTITLES: {
    PICK_FILE: 'subtitles:pick-file',
    IMPORT: 'subtitles:import',
    LIST: 'subtitles:list',
    REMOVE: 'subtitles:remove',
    SET_DEFAULT: 'subtitles:set-default',
    SEARCH_REMOTE: 'subtitles:search-remote',
    DOWNLOAD_REMOTE: 'subtitles:download-remote',
    LIST_ONLINE_LOCAL: 'subtitles:list-online-local',
    ATTACH_ONLINE_LOCAL: 'subtitles:attach-online-local',
    REMOVE_ONLINE_LOCAL: 'subtitles:remove-online-local',
    SET_STYLE: 'subtitles:set-style',
  },
  METADATA: {
    GET: 'metadata:get',
    SAVE: 'metadata:save',
    RESTORE: 'metadata:restore',
    PICK_IMAGE: 'metadata:pick-image',
    IMPORT_IMAGES: 'metadata:import-images',
  },
  MEDIA: {
    DELETE_PREVIEW: 'media:delete-preview',
    DELETE_EXECUTE: 'media:delete-execute',
  },
  RESUME: {
    SERIES: 'resume:series',
    NEXT: 'resume:next',
  },
  AUTO_NEXT: {
    EVENT: 'auto-next:event',
    CANCEL: 'auto-next:cancel',
    GET_ENABLED: 'auto-next:get-enabled',
    SET_ENABLED: 'auto-next:set-enabled',
    /** main → renderer：全局快捷键要求切上一集/下一集（QYP3-068q）。 */
    ON_COMMAND: 'auto-next:command',
  },
  FAVORITES: {
    LIST: 'favorites:list',
    TOGGLE: 'favorites:toggle',
    CHECK: 'favorites:check',
  },
  APP: {
    GET_VERSION: 'app:get-version',
    GET_MEMORY: 'app:get-memory',
  },
  SKIP_SEGMENTS: {
    GET_SETTINGS: 'skip-segments:get-settings',
    SET_SETTING: 'skip-segments:set-setting',
    GET_OVERRIDE: 'skip-segments:get-override',
    SET_OVERRIDE: 'skip-segments:set-override',
  },
  /** 外观主题（QYP4-001b）：系统深浅色查询与变更推送。 */
  THEME: {
    GET_SYSTEM: 'theme:get-system',
    ON_SYSTEM_CHANGE: 'theme:on-system-change',
  },
  /** 视频高光书签（QYP4-012）。 */
  BOOKMARKS: {
    /** 书签（QYP4-012） */
    LIST: 'bookmarks:list',
    ADD: 'bookmarks:add',
    RENAME: 'bookmarks:rename',
    REMOVE: 'bookmarks:remove',
    JUMP: 'bookmarks:jump',
  },
  /** OpenList / WebDAV 免扫直览远程挂载（QYP4-013/022）。 */
  REMOTE: {
    LIST_MOUNTS: 'remote:list-mounts',
    SAVE_OPENLIST: 'remote:save-openlist',
    REMOVE_MOUNT: 'remote:remove-mount',
    SET_MOUNT_ENABLED: 'remote:set-mount-enabled',
    TEST_OPENLIST: 'remote:test-openlist',
    LIST_TREE: 'remote:list-tree',
    SEARCH_TREE: 'remote:search-tree',
    SAVE_115: 'remote:save-115',
    START_115_QR: 'remote:start-115-qr',
    POLL_115_QR: 'remote:poll-115-qr',
    TEST_115: 'remote:test-115',
  },
  /** 实时弹幕控制（QYP4-017）。 */
  DANMAKU: {
    GET_SETTINGS: 'danmaku:get-settings',
    SET_SETTINGS: 'danmaku:set-settings',
    IMPORT_FILE: 'danmaku:import-file',
    MATCH_CURRENT: 'danmaku:match-current',
    CLEAR: 'danmaku:clear',
    GET_STATUS: 'danmaku:get-status',
  },
  /** 系统外部播放器拉起（QYP4-019）。 */
  EXTERNAL_PLAYER: {
    LIST: 'external-player:list',
    LAUNCH: 'external-player:launch',
  },
  /** DLNA 局域网投屏（QYP4-019）。 */
  DLNA: {
    DISCOVER: 'dlna:discover',
    CAST: 'dlna:cast',
    STOP: 'dlna:stop',
  },
  /** Subsonic / OpenSubsonic (Navidrome) 音乐源（QYP4-020）。 */
  SUBSONIC: {
    LIST_SERVERS: 'subsonic:list-servers',
    SAVE_SERVER: 'subsonic:save-server',
    REMOVE_SERVER: 'subsonic:remove-server',
    TEST_CONNECTION: 'subsonic:test-connection',
    GET_ALBUMS: 'subsonic:get-albums',
    GET_ALBUM_SONGS: 'subsonic:get-album-songs',
    GET_ARTISTS: 'subsonic:get-artists',
    GET_ARTIST_SONGS: 'subsonic:get-artist-songs',
    GET_PLAYLISTS: 'subsonic:get-playlists',
    GET_PLAYLIST_SONGS: 'subsonic:get-playlist-songs',
    SEARCH: 'subsonic:search',
    SCROBBLE: 'subsonic:scrobble',
  },
  /** 离线下载中心（QYP4-023）。 */
  DOWNLOADS: {
    LIST: 'downloads:list',
    STATS: 'downloads:stats',
    ENQUEUE: 'downloads:enqueue',
    PAUSE: 'downloads:pause',
    RESUME: 'downloads:resume',
    REMOVE: 'downloads:remove',
    PICK_DIR: 'downloads:pick-dir',
    SET_QUOTA: 'downloads:set-quota',
    ON_PROGRESS: 'downloads:on-progress',
  },
  /** Trakt 观影实时同步（QYP4-024）。 */
  TRAKT: {
    GET_STATUS: 'trakt:get-status',
    START_DEVICE_AUTH: 'trakt:start-device-auth',
    POLL_DEVICE_TOKEN: 'trakt:poll-device-token',
    SAVE_CREDENTIALS: 'trakt:save-credentials',
    SET_ENABLED: 'trakt:set-enabled',
    DISCONNECT: 'trakt:disconnect',
  },
  /** 豆瓣评分与短评实验插件（QYP4-025 · ADR-0006）。 */
  DOUBAN: {
    GET_STATUS: 'douban:get-status',
    SET_ENABLED: 'douban:set-enabled',
    RESET_BREAKER: 'douban:reset-breaker',
    CLEAR_CACHE: 'douban:clear-cache',
    LOOKUP: 'douban:lookup',
  },
  /** 授权与付费解锁（免费基础版 + Pro 付费全解锁）。 */
  LICENSE: {
    GET_STATUS: 'license:get-status',
    ACTIVATE_ONLINE: 'license:activate-online',
    ACTIVATE_OFFLINE: 'license:activate-offline',
    IMPORT_FILE: 'license:import-file',
    DEACTIVATE: 'license:deactivate',
    CHECK_STATUS: 'license:check-status',
    ON_CHANGE: 'license:on-change',
  },
  LX_MUSIC: {
    GET_STATUS: 'lx-music:get-status',
    LOAD_SOURCE: 'lx-music:load-source',
    SET_ENABLED: 'lx-music:set-enabled',
    SEARCH: 'lx-music:search',
    RESOLVE_URL: 'lx-music:resolve-url',
    START_DOWNLOAD: 'lx-music:start-download',
    CANCEL_DOWNLOAD: 'lx-music:cancel-download',
    REMOVE_DOWNLOAD: 'lx-music:remove-download',
    CLEAR_FINISHED_DOWNLOADS: 'lx-music:clear-finished-downloads',
    SHOW_IN_FOLDER: 'lx-music:show-in-folder',
    GET_DOWNLOADS: 'lx-music:get-downloads',
    GET_DOWNLOAD_DIR: 'lx-music:get-download-dir',
    PICK_DOWNLOAD_DIR: 'lx-music:pick-download-dir',
    OPEN_DOWNLOAD_DIR: 'lx-music:open-download-dir',
    PICK_LOCAL_SOURCE: 'lx-music:pick-local-source',
    ON_DOWNLOAD_PROGRESS: 'lx-music:on-download-progress',
  },
} as const;
