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
    day: Number.isFinite(day) ? Math.max(1, Math.min(3_600_000, Math.trunc(day))) : 1,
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

/**
 * 跨章开场时间校准（2026-12-06 QA-26）。
 *
 * 章末可能停在夜里，下一章开场直接写“天亮醒来 / 次日清晨”。
 * 普通回合有动作代价推进，但开场没有玩家行动，旧逻辑只会沿用旧时钟。
 * 这里只认正文里的**明确时间跳跃证据**，不凭“醒了”擅自加天：
 *   · 次日 / 翌日 / 第二日 / 三日后 / 数日后；
 *   · 前一晚之后出现“天亮/晨光/破晓”，且同段有“昨夜/睡/醒”。
 */
export function inferOpeningClock(narrative: string, previous: unknown): WorldClock {
  const prev = normalizeClock(previous);
  const text = String(narrative || "");
  if (!text) return prev;

  // 只认叙事中的时间推进，不认对话里的约定（“改日再战/次日他会来”）。
  const narration = text
    .split(/\n+/)
    .filter((line) => !/^\s*[“"「『]/.test(line))
    .join("\n");
  const laterDays = /(?:三日|3日|三天|3天)后/.test(narration) ? 3
    : /(?:两日|二日|2日|两天|2天)后/.test(narration) ? 2
      : /(?:数日|几日|数天|几天)后/.test(narration) ? 3
        : /(?:次日|翌日|第二天|第二日)(?:清晨|早晨|一早|天明|天亮|醒来|抵达|来到|动身)/.test(narration) ? 1
          : 0;
  if (laterDays > 0) {
    return { day: prev.day + laterDays, period: /(?:黄昏|日暮|傍晚|入夜|夜里)/.test(text) ? 3 : 0 };
  }

  const looksDawn = /(?:天光|天亮|天明|晨光|清晨|拂晓|破晓|日头要出来)/.test(text);
  const mentionsSleepOrLastNight = /(?:昨夜|昨晚|一夜|睡|醒)/.test(text);
  if (prev.period >= 2 && looksDawn && mentionsSleepOrLastNight) {
    return { day: prev.day + 1, period: 0 };
  }
  return prev;
}

export interface NarrativeTimeShift {
  /** 明确说出的整年跨度；“数年/许久”没有具体数字时为 null。 */
  years: number | null;
  /** 明确说出的日跨度。 */
  days: number;
  /** 是否检出“多年后/数年后”等无法量化的时间推进。 */
  vagueYears: boolean;
  /** 可展示的证据句，供年度大事记使用。 */
  evidence: string;
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};

/** 只解析时间短语里的整数，不把“第三章”“三十岁”误认成三年。 */
export function parseDurationNumber(raw: string): number | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (/^\d{1,4}$/.test(text)) return Number(text);
  if (/^十[一二三四五六七八九]?$/.test(text)) return text === "十" ? 10 : 10 + CN_DIGITS[text.slice(1)];
  if (/^[一二两三四五六七八九]$/.test(text)) return CN_DIGITS[text];
  if (/^二十[一二三四五六七八九]?$/.test(text)) return 20 + (text.length > 2 ? CN_DIGITS[text.slice(2)] : 0);
  if (/^三十[一二三四五六七八九]?$/.test(text)) return 30 + (text.length > 2 ? CN_DIGITS[text.slice(2)] : 0);
  if (/^[四五六七八九]十[一二三四五六七八九]?$/.test(text)) {
    return CN_DIGITS[text[0]] * 10 + (text.length > 2 ? CN_DIGITS[text.slice(2)] : 0);
  }
  if (/^[一二三四五六七八九]?百(?:零[一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)?$/.test(text)) {
    const hundred = CN_DIGITS[text[0]] || 1;
    const rest = text.slice(text.indexOf("百") + 1).replace(/^零/, "");
    return hundred * 100 + (rest ? parseDurationNumber(rest) || 0 : 0);
  }
  if (/^[一二三四五六七八九]?千(?:零[一二三四五六七八九]|[一二三四五六七八九]?百[零一二三四五六七八九]*|[一二三四五六七八九]?十[一二三四五六七八九]?)?$/.test(text)) {
    const thousand = CN_DIGITS[text[0]] || 1;
    const rest = text.slice(text.indexOf("千") + 1).replace(/^零/, "");
    return thousand * 1000 + (rest ? parseDurationNumber(rest) || 0 : 0);
  }
  return null;
}

/**
 * 正文中的明确时间跳跃（2026-12-06）。
 *
 * 只看叙述行，不看引号里的约定；排除“三年前/当年”等回忆与“三年后再说”
 * 这类尚未发生的承诺。调用方仍需保证同一段正文只结算一次。
 */
export function extractNarrativeTimeShift(narrative: string): NarrativeTimeShift {
  const lines = String(narrative || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^\s*[“"「『]/.test(line));
  let years: number | null = null;
  let days = 0;
  let vagueYears = false;
  let evidence = "";

  for (const line of lines) {
    if (/三年前|五年前|多年前|数年前|当年|回想|回忆|记忆中/.test(line)) continue;
    const yearPattern = /([一二两三四五六七八九十百零\d]{1,6})\s*(?:年|载|春秋)(?:的)?(?:时间|光阴|岁月)?(?:之后|以后|后|过去|转瞬即逝|匆匆而过|一晃而过|弹指而过)/g;
    let match: RegExpExecArray | null;
    while ((match = yearPattern.exec(line))) {
      const value = parseDurationNumber(match[1]);
      if (value === null || value <= 0 || value > 10000) continue;
      if (/(?:再说|再议|再来|报仇|复仇|登门|挑战|约定|相约)/.test(line.slice(Math.max(0, match.index - 8), match.index + match[0].length + 10))) continue;
      if (!evidence) evidence = line.slice(0, 160);
      years = Math.max(years || 0, value);
    }
    if (/(?:数年|数年之后|几年后|数年以后|数载之后|几载之后|多年以后|多年之后|不知过了多少年|岁月匆匆)/.test(line)
      && !/(?:再说|再议|约定|相约)/.test(line)) {
      vagueYears = true;
      if (!evidence) evidence = line.slice(0, 160);
    }
    const dayPattern = /([一二两三四五六七八九十百零\d]{1,6})\s*(?:日|天)(?:之后|以后|后|过去)/g;
    while ((match = dayPattern.exec(line))) {
      const value = parseDurationNumber(match[1]);
      if (value === null || value <= 0 || value > 3650) continue;
      days = Math.max(days, value);
      if (!evidence) evidence = line.slice(0, 160);
    }
    if (/(?:次日|翌日|第二天|第二日)/.test(line) && !/(?:再说|再议|约定|相约)/.test(line)) {
      days = Math.max(days, 1);
      if (!evidence) evidence = line.slice(0, 160);
    }
  }
  return { years, days, vagueYears, evidence };
}

/** 把明确跨年落到时钟；只增不减，不把“数年”擅自换算成具体天数。 */
export function applyNarrativeTimeShift(previous: WorldClock, shift: NarrativeTimeShift): WorldClock {
  const prev = normalizeClock(previous);
  const extraDays = shift.days + (shift.years || 0) * 360;
  if (extraDays <= 0) return prev;
  return { ...prev, day: Math.max(prev.day, prev.day + extraDays) };
}

/**
 * 跨章开场的最终时钟：数字日跳跃由通用解析器统一加一次；
 * 没有数字日时才使用“次日/天亮醒来”的专用推断，避免双重叠加。
 */
export function resolveOpeningClock(narrative: string, previous: unknown): WorldClock {
  const prev = normalizeClock(previous);
  const shift = extractNarrativeTimeShift(narrative);
  const inferred = inferOpeningClock(narrative, prev);
  const base = shift.days > 0 ? { ...prev, period: inferred.period } : inferred;
  return applyNarrativeTimeShift(base, shift);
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
