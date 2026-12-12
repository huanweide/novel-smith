/**
 * combat.ts —— 实力悬殊的硬约束（纯函数，零 IO）
 *
 * 用户原话（2026-11-28）：「比如我发帖申请切磋，可能完全见不到，
 * 或者被拒绝的语义，**或者被暴打**」。
 *
 * 「被暴打」如果只在提示词里请求，模型八成会写成"苦战惨胜"——
 * 因为那样更好看。所以实力差要有**硬约束**：差到一定程度，只允许一档结果。
 *
 * 但这里有个坑必须承认：境界名是作者起的名（「域界巅峰」「后天三重」），
 * 没有统一标准。**判不出体系就返回 null，一点不约束**——
 * 宁可让它自由演，也不能拿一张错误的表去锁死叙事。
 * 只认这些在仙侠/武侠里通用、且顺序没争议的词：
 */
const RANKS = [
  "凡", "后天", "先天", "练气", "筑基", "金丹", "元婴", "化神", "炼虚", "合体", "大乘", "渡劫",
];
/** 同一境界的常见异写；真机卡片写“炼气”，旧表只认“练气”导致实力约束完全失效。 */
const REALM_ALIASES: Record<string, string> = {
  "炼气": "练气",
  "練氣": "练气",
  "築基": "筑基",
  "金丹期": "金丹",
  "元婴期": "元婴",
};

const NUM: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

/** 抽境界里的数字（「三重」→3，「十二层」→12，「3阶」→3） */
function numIn(s: string): number | null {
  const m = s.match(/([一二三四五六七八九十]{1,2}|\d{1,2})\s*(?:重|层|阶|品|星|段|级)/);
  if (!m) return null;
  const raw = m[1];
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  if (raw === "十") return 10;
  if (raw.length === 2 && raw[0] === "十") return 10 + (NUM[raw[1]] ?? 0);
  if (raw.length === 2 && raw[1] === "十") return (NUM[raw[0]] ?? 1) * 10;
  return NUM[raw] ?? null;
}

export interface RealmScore {
  /** 大境界在表里的序号（1 起）；表里没有就是 null */
  rank: number | null;
  /** 同一境界里的层数（1-12），没有就 1 */
  level: number;
  /** 巅峰/圆满这类顶端标记 */
  peak: boolean;
}

/**
 * 拆一个境界说法。
 *
 * 例：「后天三重」→ { rank: 2, level: 3 }
 *     「练气十二层」→ { rank: 4, level: 12 }
 *     「域界巅峰」→ { rank: null, level: 1, peak: true } —— 不认识，交给调用方放弃约束
 */
export function parseRealm(realm?: string | null): RealmScore {
  const original = String(realm || "");
  const s = Object.entries(REALM_ALIASES)
    .sort((a, b) => b[0].length - a[0].length)
    .reduce((text, [from, to]) => text.split(from).join(to), original);
  const hit = RANKS.findIndex((r) => r && s.includes(r));
  return {
    rank: hit >= 0 ? hit + 1 : null,
    level: numIn(s) ?? 1,
    peak: /巅峰|圆满|大圆满|极致/.test(s),
  };
}

export type CombatBand = "crush" | "edge" | "even";

export interface CombatConstraint {
  band: CombatBand;
  /** 直接塞进 prompt 的一行；null 表示判不出，不要注入 */
  line: string | null;
}

/**
 * 两边差多少。
 *
 * 判据（只在**两边都认得**时给结果）：
 *   · 大境界差 ≥2       → crush（被压制，只许这一档结果）
 *   · 大境界差 1        → edge （撑得住几招，但下风）
 *   · 同境界差 ≥5 层    → crush
 *   · 同境界差 3-4 层   → edge
 *   · 其余              → even
 * 任一边 rank 为 null（作者自造境界）→ null，不约束。
 */
export function combatConstraint(input: {
  mine?: string | null;
  theirs?: string | null;
}): CombatConstraint | null {
  const a = parseRealm(input.mine);
  const b = parseRealm(input.theirs);
  if (a.rank == null || b.rank == null) return null;

  const rankGap = a.rank - b.rank;
  const levelGap = a.level - b.level;

  let band: CombatBand = "even";
  if (rankGap <= -2 || (rankGap === 0 && levelGap <= -5)) band = "crush";
  else if (rankGap >= 2 || (rankGap === 0 && levelGap >= 5)) band = "crush";
  else if (rankGap !== 0 || Math.abs(levelGap) >= 3) band = "edge";

  const mine = String(input.mine || "").slice(0, 20);
  const theirs = String(input.theirs || "").slice(0, 20);

  if (band === "crush") {
    // 谁被压制要看符号：rankGap 为负 = 我不如他
    const iLose = rankGap < 0 || (rankGap === 0 && levelGap < 0);
    return {
      band,
      line: iLose
        ? `【实力悬殊】你（${mine}）对他（${theirs}）：这一点上你差得远。这一战只能写成「被压制、被一击放倒、连还手的空当都没有」——不许写平手，也不许写惨胜。`
        : `【实力悬殊】你（${mine}）对他（${theirs}）：他差你很远。动手的话，他只可能被压制或逃——但别写成屠杀，写下你留没留手。`,
    };
  }
  if (band === "edge") {
    return {
      band,
      line: `【实力有差】你（${mine}）对他（${theirs}）：差着一档。你可以撑，但下风是常态——赢要靠旁的东西（地利、兵器、他分心），不能靠硬拼。`,
    };
  }
  return {
    band,
    line: `【实力相当】你（${mine}）对他（${theirs}）：胜负没有注定，写清楚这一次是谁先占到便宜、为什么。`,
  };
}
