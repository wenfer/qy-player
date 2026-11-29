const WEEKLY_VERSION_RE = /^(\d{2})\.(\d{1,2})\.(\d{1,2})$/;

export interface IsoYearWeek {
  /** 年两位（基于 ISO 周所属年份 % 100）。 */
  year2: number;
  /** ISO 周数（1..53）。 */
  week: number;
}

export interface WeeklyVersionPair {
  /** 供 package.json / electron-builder / Git Tag 使用的无前导零 SemVer 格式（YY.W.N）。 */
  semver: string;
  /** 供应用内界面与 CHANGELOG 使用的两位补零展示格式（YY.WW.NN）。 */
  display: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 解析周版本三段结构（YY.W.N 或 YY.WW.NN），合法范围：
 * 年两位 >= 20、周 1..53、自增编号 1..99。非周版本格式返回 null。
 */
export function parseWeeklyVersion(raw: string): { year2: number; week: number; seq: number } | null {
  const match = raw.trim().match(WEEKLY_VERSION_RE);
  if (!match) return null;
  const year2 = Number(match[1]);
  const week = Number(match[2]);
  const seq = Number(match[3]);
  if (year2 < 20 || week < 1 || week > 53 || seq < 1 || seq > 99) {
    return null;
  }
  return { year2, week, seq };
}

/**
 * 将底层版本号格式化为「年两位.周两位.自增两位」展示格式（如 26.48.1 -> 26.48.01）。
 * 非周版本格式（如 1.7.0、0.0.0-test）保持原样。
 */
export function formatAppDisplayVersion(raw: string): string {
  const parsed = parseWeeklyVersion(raw);
  if (!parsed) return raw;
  return `${pad2(parsed.year2)}.${pad2(parsed.week)}.${pad2(parsed.seq)}`;
}

/**
 * 按本地日历日期计算 ISO 8601 周年两位与周数（周一为每周第一天，第 1 周含当年首个周四）。
 */
export function getIsoYearWeek(date: Date = new Date()): IsoYearWeek {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return {
    year2: utc.getUTCFullYear() % 100,
    week,
  };
}

/**
 * 基于当前版本与当前时间计算下一发版版本号：
 * 同一（年, 周）下自增编号 +1，跨周/迁移重置为 1。
 */
export function computeNextWeeklyVersion(
  currentVersion: string,
  now: Date = new Date()
): WeeklyVersionPair {
  const { year2, week } = getIsoYearWeek(now);
  const parsed = parseWeeklyVersion(currentVersion);
  const seq = parsed && parsed.year2 === year2 && parsed.week === week ? parsed.seq + 1 : 1;
  if (seq > 99) {
    throw new Error(`同一周内自增编号已超过 99 上限（${year2}.${week}.${seq}）`);
  }
  return {
    semver: `${year2}.${week}.${seq}`,
    display: `${pad2(year2)}.${pad2(week)}.${pad2(seq)}`,
  };
}
