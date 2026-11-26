import { episodeOrderTuple } from './resume-resolver';

/**
 * Auto-next episode (QYP2-035, plan §12.3).
 *
 * 硬性规则：
 * - 仅自然 EOF 触发（mpv eof-reached；手动停止/崩溃/断开/退出走的是
 *   disconnect/crashed 事件，本控制器根本不监听它们）；
 * - 同一个 EOF 只触发一次（按当前 media 去重，loadfile 后重置）；
 * - 最终进度保存先于倒计时（wiring 侧：PlaybackStateManager 的 eof
 *   保存先注册，本控制器后注册——EventEmitter 顺序保证）；
 * - 倒计时期间取消 → 什么都不发生；fire 后由 renderer 走既有
 *   resolvePlayback + loadFile（顺序：保存 → 切 current media → load）。
 *
 * 「最后一集不显示倒计时」由 renderer 判定：拿不到下一集时立即取消。
 * 下一集的选择算法（pickNextEpisode）是纯函数，也在本文件。
 */

export interface AutoNextEpisodeLike {
  itemId: number | string;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  title?: string | null;
  mediaSourceId?: string | null;
}

export interface AutoNextMediaSnapshot {
  mediaType: string;
  mediaId: string;
  seriesName?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

export type AutoNextEvent =
  | { type: 'countdown'; seconds: number; media: AutoNextMediaSnapshot }
  | { type: 'fire'; media: AutoNextMediaSnapshot }
  | { type: 'cancelled'; reason: 'user' | 'no-next-episode' | 'setting' }
  | { type: 'ignored'; reason: 'not-episode' | 'duplicate' };

/**
 * 给定当前集（季/集号），在全集列表里选下一集（季集升序；同季看集号，
 * 跨季取下一季第一集；特别篇 S0 参与同一排序）。找不到 → null。
 */
export function pickNextEpisode(
  episodes: AutoNextEpisodeLike[],
  currentSeason: number | null | undefined,
  currentEpisode: number | null | undefined
): AutoNextEpisodeLike | null {
  const [cs, ce] = episodeOrderTuple(currentSeason, currentEpisode);
  const candidates = episodes
    .map((entry) => ({ entry, key: episodeOrderTuple(entry.seasonNumber, entry.episodeNumber) }))
    .filter(({ key }) => key[0] > cs || (key[0] === cs && key[1] > ce))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]);
  return candidates[0]?.entry ?? null;
}

/**
 * 给定当前集（季/集号），在全集列表里选**上一集**（QYP3-068q）：与
 * `pickNextEpisode` 完全对称（季集降序，跨季取上一季最后一集）。找不到 → null。
 *
 * 手动「上一集」与自动连播共用同一套排序键：渲染层不复制算法，只把方向
 * 传给主进程。
 */
export function pickPreviousEpisode(
  episodes: AutoNextEpisodeLike[],
  currentSeason: number | null | undefined,
  currentEpisode: number | null | undefined
): AutoNextEpisodeLike | null {
  const [cs, ce] = episodeOrderTuple(currentSeason, currentEpisode);
  const candidates = episodes
    .map((entry) => ({ entry, key: episodeOrderTuple(entry.seasonNumber, entry.episodeNumber) }))
    .filter(({ key }) => key[0] < cs || (key[0] === cs && key[1] < ce))
    .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1]);
  return candidates[0]?.entry ?? null;
}

/**
 * 事件面（plan §12.3「手动停止/崩溃/退出不触发」的接线固化）：
 * - 仅 eof 进入倒计时；
 * - disconnect（mpv 关窗/被杀）与 crashed 立即取消 pending 倒计时——
 *   mpv 都没了，5 秒后 fire 只会让 renderer 复活进程误播下一集；
 * - 应用退出：will-quit 清理链销毁 player，disconnect 语义覆盖。
 */
export function wireAutoNext(
  player: { on(event: string, listener: () => void): unknown },
  controller: AutoNextController
): void {
  player.on('eof', () => controller.handleEof());
  player.on('disconnect', () => controller.cancel('user'));
  player.on('crashed', () => controller.cancel('user'));
}

export interface AutoNextOptions {
  countdownMs?: number;
  /** 动态倒计时毫秒（QYP4-016：3~15s 可配置）；缺省退回 countdownMs。 */
  getCountdownMs?: () => number;
  /** 睡眠定时为播完本集停止时返回 true 并阻断连播。 */
  isBlockedBySleep?: () => boolean;
  /** 被睡眠定时阻断时的回调（暂停当前项并通知渲染层）。 */
  onBlockedBySleep?: () => void;
  /** 倒计时每秒回调（用于同步 MPV OSD 提示）。 */
  onCountdownTick?: (secondsLeft: number, media: AutoNextMediaSnapshot) => void;
  /** 设置开关（app_config playback.autoNext）；每秒可变，读取实时。 */
  isEnabled: () => boolean;
  /** 事件广播（main → renderer）。 */
  broadcast: (event: AutoNextEvent) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const DEFAULT_COUNTDOWN_MS = 5000;
const MIN_COUNTDOWN_MS = 3000;
const MAX_COUNTDOWN_MS = 15000;

export function clampAutoNextSeconds(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return 5;
  return Math.min(15, Math.max(3, Math.round(n)));
}

export class AutoNextController {
  private readonly options: Required<Pick<AutoNextOptions, 'countdownMs' | 'isEnabled' | 'broadcast'>> &
    Omit<AutoNextOptions, 'countdownMs' | 'isEnabled' | 'broadcast'>;
  /** 当前去重锚点：同一 media 的重复 eof 被忽略；loadfile 换 media 后重置。 */
  private pendingMediaId: string | null = null;
  private pendingMedia: AutoNextMediaSnapshot | null = null;
  private timerHandle: unknown = null;
  private tickHandle: ReturnType<typeof setInterval> | null = null;

  constructor(options: AutoNextOptions) {
    this.options = {
      ...options,
      countdownMs: options.countdownMs ?? DEFAULT_COUNTDOWN_MS,
      isEnabled: options.isEnabled,
      broadcast: options.broadcast,
    };
  }

  private currentMedia: AutoNextMediaSnapshot | null = null;

  isPending(): boolean {
    return this.timerHandle !== null;
  }

  /**
   * loadfile 成功后调用：新 media 重置去重锚点。倒计时中手动换集时
   * 广播 cancelled——全局 overlay 必须跟着消失（不能停在 0 秒）。
   */
  markLoaded(media: AutoNextMediaSnapshot): void {
    const hadPending = this.timerHandle !== null;
    this.clearPending();
    this.pendingMediaId = null;
    if (media && typeof media.mediaId === 'string') {
      this.currentMedia = media;
    }
    if (hadPending) {
      this.options.broadcast({ type: 'cancelled', reason: 'user' });
    }
  }

  /** 自然 EOF。只有「当前 media 是剧集单集」才可能进入倒计时。 */
  handleEof(): void {
    if (this.options.isBlockedBySleep?.()) {
      this.clearPending();
      this.options.onBlockedBySleep?.();
      this.options.broadcast({ type: 'cancelled', reason: 'setting' });
      return;
    }
    const media = this.currentMedia;
    if (!media) return;
    if (media.seasonNumber == null || media.episodeNumber == null || !media.seriesName) {
      this.options.broadcast({ type: 'ignored', reason: 'not-episode' });
      return;
    }
    if (!this.options.isEnabled()) {
      this.options.broadcast({ type: 'cancelled', reason: 'setting' });
      return;
    }
    if (this.pendingMediaId === media.mediaId && this.timerHandle !== null) {
      // 同一个 EOF 只触发一次（eof-reached 可能重复上报）。
      this.options.broadcast({ type: 'ignored', reason: 'duplicate' });
      return;
    }
    const rawMs = this.options.getCountdownMs ? this.options.getCountdownMs() : this.options.countdownMs;
    const durationMs = this.options.getCountdownMs
      ? Math.min(MAX_COUNTDOWN_MS, Math.max(MIN_COUNTDOWN_MS, Math.round(rawMs)))
      : rawMs;
    let remainingSec = Math.max(1, Math.round(durationMs / 1000));
    this.pendingMediaId = media.mediaId;
    this.pendingMedia = media;
    this.options.broadcast({ type: 'countdown', seconds: remainingSec, media });
    if (this.options.onCountdownTick) {
      this.options.onCountdownTick(remainingSec, media);
      this.tickHandle = setInterval(() => {
        remainingSec = Math.max(0, remainingSec - 1);
        if (remainingSec > 0 && this.pendingMedia) {
          this.options.onCountdownTick?.(remainingSec, this.pendingMedia);
        }
      }, 1000);
    }
    const setTimer = this.options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.timerHandle = setTimer(() => {
      this.timerHandle = null;
      const snapshot = this.pendingMedia;
      this.clearPending();
      if (snapshot) this.options.broadcast({ type: 'fire', media: snapshot });
    }, durationMs);
  }

  /** 倒计时中立即确认切集（如 MPV 窗内按 Enter）。 */
  fireNow(): boolean {
    if (this.timerHandle === null || !this.pendingMedia) return false;
    const snapshot = this.pendingMedia;
    this.clearPending();
    this.options.broadcast({ type: 'fire', media: snapshot });
    return true;
  }

  /** 取消（用户点取消 / renderer 判定无下一集）。 */
  cancel(reason: 'user' | 'no-next-episode'): void {
    if (this.timerHandle === null && this.pendingMediaId === null) return;
    this.clearPending();
    this.options.broadcast({ type: 'cancelled', reason });
  }

  private clearPending(): void {
    if (this.tickHandle !== null) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
    if (this.timerHandle !== null) {
      const clearTimer = this.options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
      clearTimer(this.timerHandle);
      this.timerHandle = null;
    }
    this.pendingMediaId = null;
    this.pendingMedia = null;
  }
}
