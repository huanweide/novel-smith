/**
 * 世界时钟 —— 纯函数，零依赖
 *
 * 只做「时间只会往前」这一件**逻辑事**，这正是
 * `PROCESS/novel-smith-自由度企划/04-真自由-引擎不许有世界常识.md`
 * 铁律二允许硬编码的三件事之一（在不在 / 有没有 / 过了多久）。
 *
 * 铁律：这里**不许出现**「夜里集市关门」「走路要半天」「人需要睡觉」这类文化规则。
 * 那些由世界书和正文决定，不由代码决定。代价（costPeriods）是动作自带的数据，
 * 不是引擎对世界的假设。
 *
 * 替换掉的是 `page.tsx` 里 `SHICHEN[round % 12]`——把轮次取模当时辰，
 * 第 1 轮与第 13 轮都显示「子时」，玩家花掉的时间根本不存在。
 */

/** 一天四段。不用十二时辰：那需要一天十二动，网文节奏撑不住 */
export const PERIOD_NAMES = ["晨", "午", "暮", "夜"] as const;
export const PERIODS_PER_DAY = PERIOD_NAMES.length;
/** 单轮最多推进两天（03 功能清单 F2：超了截断，回执里如实写「比预想更久」） */
export const MAX_PERIODS_PER_TURN = 8;

export interface WorldClock {
  /** 第几日，从 1 开始 */
  day: number;
  /** 0=晨 1=午 2=暮 3=夜 */
  period: number;
}

export const INITIAL_CLOCK: WorldClock = { day: 1, period: 0 };

/** 中文数字（1-999 够用；更大的数直接写阿拉伯数字，不硬凑） */
export function cnNumber(n: number): string {
  const d = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  const x = Math.max(0, Math.trunc(n));
  if (x === 0) return "零";
  if (x < 10) return d[x];
  if (x < 20) return `十${x % 10 ? d[x % 10] : ""}`;
  if (x < 100) return `${d[Math.floor(x / 10)]}十${x % 10 ? d[x % 10] : ""}`;
  if (x < 1000) {
    const rest = x % 100;
    const tail = rest === 0 ? "" : rest < 10 ? `零${d[rest]}` : cnNumber(rest);
    return `${d[Math.floor(x / 100)]}百${tail}`;
  }
  return String(x);
}

/** 容错：数据库里的 Json 可能是旧档、字符串、缺字段、被手工改坏 */
export function normalizeClock(raw: unknown): WorldClock {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...INITIAL_CLOCK };
  const o = raw as Record<string, unknown>;
  const day = Number(o.day);
  const period = Number(o.period);
  return {
    day: Number.isFinite(day) ? Math.max(1, Math.min(99999, Math.trunc(day))) : 1,
    period: Number.isFinite(period) ? Math.max(0, Math.min(PERIODS_PER_DAY - 1, Math.trunc(period))) : 0,
  };
}

/** 从开局到现在的总段数，用来算跨了几日、有没有倒退 */
export function clockIndex(c: WorldClock): number {
  return (c.day - 1) * PERIODS_PER_DAY + c.period;
}

/**
 * 推进时间。任何行动至少推进 1 段——这不是世界常识，是「时间只会往前」。
 * 额外的段数来自动作代价（verbs.ts 的 costPeriods / 意图牌的 cost），是数据不是规则。
 */
export function advanceClock(prev: WorldClock, periods: number): WorldClock {
  const p = normalizeClock(prev);
  const raw = Number(periods);
  const steps = Math.max(1, Math.min(MAX_PERIODS_PER_TURN, Number.isFinite(raw) ? Math.trunc(raw) : 1));
  const total = clockIndex(p) + steps;
  return {
    day: Math.floor(total / PERIODS_PER_DAY) + 1,
    period: total % PERIODS_PER_DAY,
  };
}

/** 玩家读的那一行：第三日 · 暮 */
export function describeClock(c: WorldClock): string {
  const p = normalizeClock(c);
  return `第${cnNumber(p.day)}日 · ${PERIOD_NAMES[p.period]}`;
}

/** 「时」行左半截：这一趟花了多久 */
export function describeCost(periods: number): string {
  const p = Math.max(1, Math.min(MAX_PERIODS_PER_TURN, Math.trunc(Number(periods) || 1)));
  if (p === 1) return "一刻";
  if (p === 2) return "半日";
  if (p === PERIODS_PER_DAY) return "一日";
  if (p < PERIODS_PER_DAY) return `${cnNumber(p)}刻`;
  const days = Math.floor(p / PERIODS_PER_DAY);
  const rest = p % PERIODS_PER_DAY;
  return rest ? `${cnNumber(days)}日又${cnNumber(rest)}刻` : `${cnNumber(days)}日`;
}

/** 「时」行：必定存在的一行，纯观察动作也要写 */
export function clockLine(prev: WorldClock, next: WorldClock, periods: number): string {
  const cost = describeCost(periods);
  const crossed = normalizeClock(next).day > normalizeClock(prev).day;
  return `时　${cost}　${describeClock(next)}${crossed ? "　（日子往前翻了一页）" : ""}`;
}
