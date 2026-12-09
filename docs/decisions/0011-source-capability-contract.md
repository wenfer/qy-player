# ADR-0011: L1 媒体源能力契约统一

- 状态: Accepted
- 日期: 2026-12-09
- 关联: `src/shared/source-capabilities.ts`、`src/shared/types/catalog.ts`、`src/shared/license.ts`

## 背景

`src/shared/types/catalog.ts` 已经定义了本地与 WebDAV 文件适配器的传输层能力（`SourceCapabilities`：`canSeek` / `canDelete` / `supportsEtag` / `supportsRange`），但产品接入的 7 类媒体来源（`jellyfin`、`emby`、`subsonic`、`local`、`webdav`、`openlist`、`115`）在业务域上的差异此前散落在 IPC 处理器、切流控制、路由跳转与状态栏中，依赖各处硬编码字符串判断。

## 决策

在 `src/shared/source-capabilities.ts` 建立单一声明式能力矩阵 `PROVIDER_CAPABILITIES`，覆盖全部 7 类 `MediaProviderKind`：

- **域归属（`domains`）**：明确每个来源可参与的媒体域（`'video' | 'music'`）。
- **浏览模型（`browseMode`）**：`'server-library' | 'catalog-scan' | 'remote-tree' | 'music-server'`，并由 `resolveProviderRoute(kind, id)` 统一产出前端浏览路由。
- **业务能力标志**：`canSearch`、`canSyncProgress`、`canTranscode`、`canRemoteSubtitles`、`canServerLyrics`、`canSidecarProbe`。
- **商业权益绑定（`requiresPro`）**：显式关联 `FeatureId | null`，并与 `PRO_FEATURES` 通过自动化契约测试交叉校验。

主进程与渲染层通过 `providerSupports`、`getProviderCapabilities` 与 `resolveProviderRoute` 消费同一份事实来源，不再在业务分支里复制能力判断或路由拼接。

## 后果

- 正面：新增、隔离或调整任意媒体源的能力与权益门槛只需修改一处声明；主/渲染两端的路由与能力门禁保持严格对齐。
- 中立：传输层 `SourceCapabilities` 继续服务于具体目录适配器实例，与 L1 来源能力矩阵分层互补。
