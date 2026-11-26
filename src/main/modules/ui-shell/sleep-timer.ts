/**
 * 睡眠定时（P2 + QYP4-016）：到点暂停播放，音乐与视频通用；支持固定分钟数与
 * `'end-of-item'`（播完当前集/曲停止并阻断自动连播）。
 *
 * 只存在于主进程本次会话内，不写配置——"重启后旧定时还在跑"才是意外。
 * 时钟与定时器可注入，便于测试（无需真实等待）。
 */

export type SleepTimerMode = 'minutes' | 'end-of-item' | null;

export interface SleepTimerState {
  active: boolean;
  /** 定时模式：按分钟倒计时或播完当前条目。 */
  mode: SleepTimerMode;
  /** 已设置的分钟数；未启用或 end-of-item 为 null。 */
  minutes: number | null;
  /** 触发时刻（epoch ms）；未启用或 end-of-item 为 null。 */
  expiresAt: number | null;
  /** 剩余毫秒；未启用或 end-of-item 为 null。 */
  remainingMs: number | null;
}

/** 上限 24 小时，防止脏值把定时器设成天文数字。 */
export const SLEEP_MAX_MINUTES = 1440;

export interface SleepTimerDeps {
  now: () => number;
  setTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
  /** 到点回调（暂停播放 + 通知 renderer）。 */
  onExpire: () => void;
}

export class SleepTimer {
  private readonly deps: SleepTimerDeps;
  private handle: ReturnType<typeof setTimeout> | null = null;
  private expiresAt: number | null = null;
  private minutes: number | null = null;
  private mode: SleepTimerMode = null;

  constructor(deps: SleepTimerDeps) {
    this.deps = deps;
  }

  /**
   * 设置定时（分钟数 或 `'end-of-item'`）。0 或非法值 = 关闭。
   * 返回归一后的分钟数（0 = 已关闭/end-of-item）。
   */
  set(value: unknown): number {
    if (value === 'end-of-item') {
      this.clear();
      this.expiresAt = null;
      this.minutes = null;
      this.mode = 'end-of-item';
      return 0;
    }
    const min = Number(value);
    if (!Number.isFinite(min) || min <= 0) {
      this.cancel();
      return 0;
    }
    const clamped = Math.min(SLEEP_MAX_MINUTES, Math.floor(min));
    this.clear();
    const ms = clamped * 60_000;
    this.expiresAt = this.deps.now() + ms;
    this.minutes = clamped;
    this.mode = 'minutes';
    this.handle = this.deps.setTimer(() => this.expire(), ms);
    return clamped;
  }

  cancel(): void {
    this.clear();
    this.expiresAt = null;
    this.minutes = null;
    this.mode = null;
  }

  isEndOfItem(): boolean {
    return this.mode === 'end-of-item';
  }

  /** EOF 时由播放流消费：若为播完当前停止模式，清状态并触发 onExpire，返回 true。 */
  consumeEndOfItem(): boolean {
    if (this.mode !== 'end-of-item') return false;
    this.mode = null;
    this.expiresAt = null;
    this.minutes = null;
    this.deps.onExpire();
    return true;
  }

  state(): SleepTimerState {
    if (this.mode === 'end-of-item') {
      return {
        active: true,
        mode: 'end-of-item',
        minutes: null,
        expiresAt: null,
        remainingMs: null,
      };
    }
    if (this.expiresAt === null) {
      return { active: false, mode: null, minutes: null, expiresAt: null, remainingMs: null };
    }
    return {
      active: true,
      mode: 'minutes',
      minutes: this.minutes,
      expiresAt: this.expiresAt,
      remainingMs: Math.max(0, this.expiresAt - this.deps.now()),
    };
  }

  /** 一次性定时：先清状态再回调（避免回调里再读到"仍在计时"）。 */
  private expire(): void {
    this.handle = null;
    this.expiresAt = null;
    this.minutes = null;
    this.mode = null;
    this.deps.onExpire();
  }

  private clear(): void {
    if (this.handle !== null) {
      this.deps.clearTimer(this.handle);
      this.handle = null;
    }
  }
}
