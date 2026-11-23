function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 统一时长格式化（供播放器控制栏、音乐列表、详情页与观看历史共用）。
 * - 未指定 emptyText 时，非正数/无效值返回空串；播放控制条传 `{ emptyText: '0:00' }`。
 * - 默认按小时/分/秒输出（`H:MM:SS` / `M:SS`）；音乐曲目可传 `{ forceMinutes: true }` 保持 `M:SS`。
 */
export function formatDuration(
  seconds: number | null | undefined,
  options?: { emptyText?: string; forceMinutes?: boolean }
): string {
  const emptyText = options?.emptyText ?? '';
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) {
    return emptyText;
  }
  const total = Math.floor(seconds);
  if (options?.forceMinutes) {
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${pad2(secs)}`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/** 将 Jellyfin/Emby 100ns ticks 转为 `H:MM:SS` / `M:SS`。 */
export function formatRuntimeTicks(ticks?: number): string | undefined {
  if (!ticks) return undefined;
  return formatDuration(ticks / 10_000_000, { emptyText: '0:00' });
}
