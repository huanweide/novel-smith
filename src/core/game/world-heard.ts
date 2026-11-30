/**
 * 听闻录 —— 「他跟你提到过的人」，以及这些人什么时候该有张卡
 *
 * 用户原话：「天下英雄人物，不一定是人物卡已经有的」「世界英雄辈出」
 *          「角色卡相互补充」
 *
 * 与人物卡的分工（别混）：
 *   人物卡  = 已经立住的人（有身份、有性格、有记忆）
 *   听闻录  = 只在别人嘴里出现过的人（一条传闻，一张"听说卡"）
 *
 * 为什么先不建卡：**一次提及就建卡，名录三天就刷满**，玩家分不清谁要紧。
 * 所以门槛是 `mentions >= 2`（两个不同的人提过，或同一个人两次提到都算），
 * 到门槛才建议立卡——立卡动作仍由玩家点（`ChatCenter` 的「记进名录」），
 * 因为"这个人重不重要"最终是作者的判断，不是计数器的判断。
 *
 * 三个来源都记 `from`（谁说的）——传闻必须有人负责：
 *   玩家日后追问「向庚是谁」，能答出"陈伯提过"，而不是"凭空知道"。
 *
 * 纯函数、零模型。
 */

import { isGenericName } from "./character-admission";

export interface HeardEntry {
  /** 被提到的人（必须是名字，不是「店小二」这类泛称） */
  name: string;
  /** 别人嘴里的身份（一行，不是小传） */
  role?: string;
  /** 别人嘴里的具体事情（一条，够了再加会变味） */
  desc?: string;
  /** 谁提过他 */
  from: string[];
  firstRound: number;
  lastRound: number;
  /** 被提及次数（去重后按轮次累计） */
  mentions: number;
}

/** 上限：听闻录不是档案库，40 条足够撑起"这世界有很多人" */
export const MAX_HEARD = 40;
/** 到几次才建议立卡 */
export const PROMOTE_AT = 2;

function str(v: unknown, max = 60): string {
  return String(v ?? "").trim().slice(0, max);
}

export function normalizeHeard(raw: unknown): HeardEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: HeardEntry[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-MAX_HEARD * 2)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    const name = str(o.name, 20);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      ...(str(o.role, 24) ? { role: str(o.role, 24) } : {}),
      ...(str(o.desc, 80) ? { desc: str(o.desc, 80) } : {}),
      from: Array.isArray(o.from) ? Array.from(new Set(o.from.map((s: unknown) => str(s, 20)).filter(Boolean))).slice(0, 8) : [],
      firstRound: Math.max(0, Number(o.firstRound) || 0),
      lastRound: Math.max(0, Number(o.lastRound) || 0),
      mentions: Math.max(1, Math.trunc(Number(o.mentions) || 1)),
    });
  }
  return out.slice(-MAX_HEARD);
}

export interface NoteMentionInput {
  name: string;
  role?: string;
  desc?: string;
  /** 谁提的 */
  from: string;
  round: number;
}

/**
 * 记一次提及。
 *
 * 合并规则（同一个人被多次提起）：
 *   · `role` 先到先得——第一个说的人定调（后说的不改身份，避免"一会散修一会掌门"）
 *   · `desc` 补空不覆盖（第二条传闻只在第一条为空时填）
 *   · `from` 去重加入（谁提过都要留着，玩家追问时能溯源）
 *   · `mentions` 只在**新的提名人**或新轮次时 +1（同一句话重复抽取不刷计数）
 */
export function noteMention(list: HeardEntry[] | undefined, input: NoteMentionInput): {
  list: HeardEntry[];
  entry: HeardEntry;
  created: boolean;
  counted: boolean;
} {
  const base = list || [];
  const name = str(input.name, 20);
  const from = str(input.from, 20);
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const role = str(input.role, 24);
  const desc = str(input.desc, 80);
  const at = base.findIndex((e) => e.name === name);

  if (at < 0) {
    const entry: HeardEntry = {
      name,
      ...(role ? { role } : {}),
      ...(desc ? { desc } : {}),
      from: from ? [from] : [],
      firstRound: round,
      lastRound: round,
      mentions: 1,
    };
    return { list: [...base, entry].slice(-MAX_HEARD), entry, created: true, counted: true };
  }

  const prev = base[at];
  const newVoice = !!from && !prev.from.includes(from);
  const newRound = round > prev.lastRound;
  const counted = newVoice || newRound;
  const entry: HeardEntry = {
    ...prev,
    ...(!prev.role && role ? { role } : {}),
    ...(!prev.desc && desc ? { desc } : {}),
    from: from && !prev.from.includes(from) ? [...prev.from, from].slice(0, 8) : prev.from,
    lastRound: Math.max(prev.lastRound, round),
    mentions: counted ? prev.mentions + 1 : prev.mentions,
  };
  const next = [...base];
  next[at] = entry;
  return { list: next, entry, created: false, counted };
}

/** 够门槛、建议立卡的人（按最近被提起排序） */
export function promotableHeard(list: HeardEntry[] | undefined, min = PROMOTE_AT): HeardEntry[] {
  return (list || [])
    .filter((e) => e.mentions >= min && !!e.name)
    .sort((a, b) => b.lastRound - a.lastRound || b.mentions - a.mentions);
}

/**
 * 该不该给他建一张卡。
 *
 * 判据（2026-11-23 用户改口径：**没有英雄名册，都是角色卡**）：
 *   · 被两个以上的人提过（或同一个人两次提到）——一次提及就建卡会把名录刷满；
 *   · 有人说过他是谁（role 或 desc 至少一条）——只有名字没有身份，建出来也是一张空卡。
 * 泛称（店小二）永远不建卡：那不是一个人（准入规则在 character-admission）。
 */
export function readyForCard(entry: HeardEntry | undefined | null, min = PROMOTE_AT): boolean {
  if (!entry?.name) return false;
  if (entry.mentions < min) return false;
  return !!(entry.role || entry.desc);
}

/** 某个人提过的人（聊天页用：他跟你吹过谁） */
export function heardBy(list: HeardEntry[] | undefined, from: string, limit = 6): HeardEntry[] {
  const who = str(from, 20);
  if (!who) return [];
  return (list || [])
    .filter((e) => e.from.includes(who))
    .sort((a, b) => b.lastRound - a.lastRound)
    .slice(0, Math.max(1, limit));
}

/**
 * 提示词块：他提过谁。
 *
 * 为什么进提示词：玩家第一次听到"向庚"是从他嘴里，日后问「向庚是谁」，
 * 他必须答得出来——否则那句提及等于没发生（正是 P0 的"只记谈过、不记谈了什么"）。
 */
export function renderHeardForPrompt(input: {
  heard: HeardEntry[] | undefined;
  speaker: string;
  limit?: number;
}): string {
  const mine = heardBy(input.heard, input.speaker, input.limit ?? 4);
  if (!mine.length) return "";
  const lines = mine.map((e) => {
    const bits = [e.role, e.desc].filter(Boolean).join("，");
    return `- ${e.name}${bits ? `：${bits}` : ""}`;
  });
  return `【你跟她提过的人（她可能回头问起，别装作不认识）】\n${lines.join("\n")}`;
}

/** 听闻卡 → 立卡时用的草稿（字段对齐 CharacterSheet 的子集） */
export function heardToDraft(entry: HeardEntry): { name: string; role?: string; background?: string } {
  const bg = [
    entry.role ? `${entry.role}。` : "",
    entry.desc ? `${entry.desc}。` : "",
    entry.from.length ? `（${entry.from.join("、")}提过）` : "",
  ].join("").trim();
  return {
    name: entry.name,
    ...(entry.role ? { role: entry.role } : {}),
    ...(bg ? { background: bg } : {}),
  };
}

/**
 * 该为哪些听闻里的人建卡（纯函数：调用方只管把这些名字写进 `characterSheets`）。
 *
 * 这是「没有英雄名册，都是角色卡」的落点：传闻长到够格，就直接长成一张人物卡，
 * 不另立第二张表。三条排除：
 *   · 已经有卡的人 → **绝不覆盖**（玩家手写过的东西不能被一句传闻改写）；
 *   · 泛称（店小二）→ 那不是一个人；
 *   · 没到门槛 / 只有名字没有身份 → 见 `readyForCard`。
 */
export function cardsFromHeard(
  list: HeardEntry[] | undefined,
  existingNames: string[],
  min = PROMOTE_AT
): Array<{ name: string; role?: string; background?: string }> {
  const have = new Set((existingNames || []).map((n) => str(n, 20)));
  return promotableHeard(list, min)
    .filter((e) => readyForCard(e, min) && !have.has(e.name) && !isGenericName(e.name))
    .map(heardToDraft);
}
