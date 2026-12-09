# ADR-0010: 主进程统一播放会话状态机

- 状态: Accepted
- 日期: 2026-12-09
- 关联: `src/main/modules/playback-state/playback-session.ts`、`src/main/modules/playback-engine/music-active.ts`

## 背景

此前播放会话的状态分散在多个模块与闭包变量中：

1. `music-active.ts` 维护 `active`（WebAudio 渲染层音乐引擎）与 `mpvMusic`（mpv 播音乐）两个布尔标志；
2. `ipc/index.ts` 闭包各自持有 `audioOnlyVideoMode`、`activeVideoSession` 与 `fileLoadSeq`。

这种分散状态存在隐性耦合风险：例如视频加载、mpv 停播或自然结束时需要分别手动重置多项标志，稍有遗漏就会导致纯听剧状态残留、音乐会话串音或异步字幕/弹幕加载回写过期会话。

## 决策

在主进程引入 `PlaybackSessionController`（位于 `src/main/modules/playback-state/playback-session.ts`），作为所有播放会话状态的单一权威来源，显式建模四种会话类型：

```ts
type PlaybackSessionKind = 'idle' | 'video' | 'audio-mpv' | 'audio-webaudio';
```

状态转移遵循以下核心不变量：

1. **纯听剧与视频会话绑定**：`audioOnlyVideo` 与 `videoSession` 仅在 `kind === 'video'` 时有效；离开视频态（切音乐、停播、结束）必定同步归零。
2. **单调加载代数**：`beginVideoLoad()`、`beginMpvMusicLoad()`、`stopMpv()` 单调递增 `loadSeq`，用于使在途异步副作用（字幕挂载、服务端章节注入、弹幕自动匹配）失效。
3. **mpv 收尾不误伤 WebAudio**：`stopMpv()` 与 `onMpvEnded()` 仅在 `kind` 为 `'video'` 或 `'audio-mpv'` 时回归 `'idle'`，不会覆盖正在后台运行的 `'audio-webaudio'` 会话。
4. **门面平滑兼容**：`music-active.ts` 保留原有 6 个导出函数，全部委托至单例 `playbackSession`，保障现有调用方与测试契约零破坏。

## 后果

- 正面：视频/音频会话切换、音频代际守卫与纯听剧开关归属单一状态机，状态流转可直接在纯 Node 单测中穷举验证。
- 中立：`PlaybackStateManager` 与渲染层 Host 暂继续通过既有 IPC 契约接收同步事件，后续可逐步直接消费统一的会话快照。
