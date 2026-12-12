/**
 * 约定账 —— 「他答应的事」与「你答应的事」，以及到期之后怎样
 *
 * 用户原话：「聊出来的东西可以生效」「预备结盟」「行动目标（可变）」。
 *
 * 为什么必须有这一层：
 *   P0 的经历流只记得「谈过话」，不记得「谈定了什么」。于是二十轮后他不会说
 *   「渡口那次你让我等了一个时辰」——因为他名下根本没有一件"待办的事"。
 *   约定是唯一能把"一句话"变成"未来某个时刻会自动结算的东西"的桥。
 *
 * 三条判据（缺一条就退化成假分量）：
 *   ① **必带可核验条件**：第几轮（round）/ 在哪（place）/ 哪类事成了算兑现（social）/
 *      好感到多少（relation）。一个都没有 = 无法观测 = 不收（见 `applyChatDelta`）。
 *   ② **有期限**：模型没给期限时，引擎按 `PROMISE_DEFAULT_ROUNDS` 补一个，
 *      并在记录上标 `assumedDue: true`——面板上要说得清"这是引擎定的"。
 *   ③ **到期要出声**：到期标 due（面板可见），宽限 `PROMISE_GRACE_ROUNDS` 轮还没兑现标 broken，
 *      并为双方各写一条 notable 经历。**没兑现不是没发生，是失信发生了。**
 *
 * 纯函数、零模型、可单测。
 */

export type PromiseStatus = "open" | "due" | "kept" | "broken";

/** 可核验条件。**item 不参与自动判定**（物品归属要走 item-gate，这里只记录） */
export interface PromiseCondition {
  /** 第几轮该兑现 */
  round?: number;
  place?: string;
  item?: string;
  /** 交互动词（world-social 的 id）：这事儿成了算兑现 */
  social?: string;
  /** 好感到这个数算兑现 */
  relation?: number;
}

export interface ChatPromise {
  id: string;
  /** 谁应下的 */
  by: string;
  /** 对谁应下的 */
  to: string;
  /** 应了什么（一句人话，≤40 字） */
  what: string;
  madeRound: number;
  /** 到期轮次（模型没给就是引擎补的） */
  dueRound: number;
  /** 期限是引擎补的，不是模型说的 */
  assumedDue?: boolean;
  condition: PromiseCondition;
  status: PromiseStatus;
  knownBy: string[];
}

export const MAX_PROMISES = 40;
/** 模型没给期限时的默认期限（轮） */
export const PROMISE_DEFAULT_ROUNDS = 6;
/** 到期后还等几轮才算失信（给人一次补救的机会） */
export const PROMISE_GRACE_ROUNDS = 2;
/** 失信一次掉多少好感 */
const BROKEN_PENALTY = 3;

function str(v: unknown, max = 60): string {
  return String(v ?? "").trim().slice(0, max);
}

function num(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function hashId(seed: number, ...parts: Array<string | number>): string {
  let h = (0x811c9dc5 ^ Math.trunc(seed || 0)) >>> 0;
  const src = parts.join("|");
  for (let i = 0; i < src.length; i += 1) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `pr-${h.toString(36)}`;
}

/** 读档容错：脏数据丢掉，状态只认四态 */
export function normalizePromises(raw: unknown): ChatPromise[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatPromise[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-MAX_PROMISES * 2)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    const what = str(o.what, 40);
    const by = str(o.by, 20);
    const to = str(o.to, 20);
    if (!what || !by || !to) continue;
    const madeRound = Math.max(0, num(o.madeRound) ?? 0);
    const id = str(o.id, 40) || hashId(0, by, to, what, madeRound);
    if (seen.has(id)) continue;
    seen.add(id);
    const cond = (o.condition && typeof o.condition === "object") ? o.condition : {};
    const condition: PromiseCondition = {
      ...(num(o.dueRound) !== undefined ? { round: num(o.dueRound) } : {}),
      ...(str(cond.place, 20) ? { place: str(cond.place, 20) } : {}),
      ...(str(cond.item, 20) ? { item: str(cond.item, 20) } : {}),
      ...(str(cond.social, 16) ? { social: str(cond.social, 16) } : {}),
      ...(num(cond.relation) !== undefined ? { relation: num(cond.relation) } : {}),
    };
    const status: PromiseStatus =
      o.status === "due" || o.status === "kept" || o.status === "broken" ? o.status : "open";
    out.push({
      id,
      by,
      to,
      what,
      madeRound,
      dueRound: Math.max(madeRound, num(o.dueRound) ?? madeRound + PROMISE_DEFAULT_ROUNDS),
      ...(o.assumedDue === true ? { assumedDue: true } : {}),
      condition,
      status,
      knownBy: Array.isArray(o.knownBy) ? o.knownBy.filter((s: unknown) => !!str(s, 20)).slice(0, 8) : [by, to],
    });
  }
  // 未了的最要紧，排后面（面板/提示词读尾部）
  return out
    .map((p) => p)
    .sort((a, b) => Number(a.status === "open" || a.status === "due") - Number(b.status === "open" || b.status === "due") || a.dueRound - b.dueRound)
    .slice(-MAX_PROMISES);
}

/** 立一条约定（已通过条件校验；不要在别处再拼一遍） */
export function makePromise(input: {
  by: string;
  to: string;
  what: string;
  madeRound: number;
  dueRound?: number;
  assumedDue?: boolean;
  condition?: PromiseCondition;
  seed?: number;
}): ChatPromise | null {
  const what = str(input.what, 40);
  const by = str(input.by, 20);
  const to = str(input.to, 20);
  if (!what || !by || !to) return null;
  const madeRound = Math.max(0, Math.trunc(input.madeRound) || 0);
  const dueRaw = num(input.dueRound);
  const dueRound = dueRaw !== undefined
    ? Math.max(madeRound + 1, dueRaw)
    : madeRound + PROMISE_DEFAULT_ROUNDS;
  const condition: PromiseCondition = { ...(input.condition || {}), round: dueRound };
  return {
    id: hashId(input.seed ?? 0, by, to, what, madeRound),
    by,
    to,
    what,
    madeRound,
    dueRound,
    ...(input.assumedDue && dueRaw === undefined ? { assumedDue: true } : {}),
    condition,
    status: "open",
    knownBy: [by, to],
  };
}

function samePair(a: string, b: string, x: string, y: string): boolean {
  return (a === x && b === y) || (a === y && b === x);
}

function samePlace(a: string, b: string): boolean {
  const x = str(a, 20);
  const y = str(b, 20);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

export interface PromiseCheckInput {
  promises: ChatPromise[] | undefined;
  round: number;
  /** 玩家此刻在哪（place 类条件靠它核验） */
  place?: string;
  /** 玩家是谁（分清"他失信"和"你失信"） */
  player?: string;
  /** 最近的交互流水（social 类条件靠它核验） */
  socialLog?: Array<{ actor: string; target: string; verb: string; round: number }>;
  seed?: number;
}

export interface PromiseCheckResult {
  promises: ChatPromise[];
  /** 这一轮新产生的经历（调用方 appendEvent 落库） */
  fresh: Array<{
    line: string;
    kind: "promise" | "promise_kept" | "promise_broken";
    weight: "minor" | "notable";
    who: string[];
    knownBy: string[];
    round: number;
  }>;
  /** 该记到好感账上的（失信才有） */
  toward: Array<{ name: string; delta: number; reason: string }>;
  changed: boolean;
}

/**
 * 每回合核验一次约定。
 *
 * 顺序不能反：**先看有没有兑现的证据，再看有没有到期**。
 * 反了就会出现「他第 12 轮真在渡口等到了你，系统第 15 轮照样判他失信」。
 * 已经 kept/broken 的不再动（历史不重写）。
 */
export function checkPromises(input: PromiseCheckInput): PromiseCheckResult {
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const list = input.promises || [];
  const player = str(input.player, 20);
  const log = input.socialLog || [];
  const fresh: PromiseCheckResult["fresh"] = [];
  const toward: PromiseCheckResult["toward"] = [];
  let changed = false;

  const next = list.map((p) => {
    if (p.status === "kept" || p.status === "broken") return p;
    const past = round < p.madeRound;
    if (past) return p;
    const c = p.condition || {};

    // ① 兑现证据（只认确定性事实：动词流水 / 地点 / 好感）
    if (c.social) {
      const hit = log.some((e) => e.verb === c.social && e.round >= p.madeRound
        && samePair(e.actor, e.target, p.by, p.to));
      if (hit) {
        changed = true;
        fresh.push({
          line: `${p.by}应下的事兑现了：${p.what}`,
          kind: "promise_kept",
          weight: "notable",
          who: [p.by, p.to],
          knownBy: [p.by, p.to],
          round,
        });
        return { ...p, status: "kept" as PromiseStatus };
      }
    }
    // 地点条件要求"后面某一轮真的到了"——同一轮立的约不能当场算兑现
    // （"我在渡口等你"就是在渡口说的，若认同一轮，约定一立就自动完成）
    if (c.place && round > p.madeRound && samePlace(input.place || "", c.place)
      && round <= p.dueRound + PROMISE_GRACE_ROUNDS) {
      changed = true;
      fresh.push({
        line: `${p.by}与${p.to}在${c.place}碰了面，之前应下的「${p.what}」算了`,
        kind: "promise_kept",
        weight: "notable",
        who: [p.by, p.to],
        knownBy: [p.by, p.to],
        round,
      });
      return { ...p, status: "kept" as PromiseStatus };
    }
    if (c.relation !== undefined && c.relation !== null) {
      // 好感类条件由调用方在记录前核验（这里没有好感表，不猜）
    }

    // ② 到期：先标 due（面板上"该兑现了"），给宽限
    if (p.status === "open" && round >= p.dueRound) {
      changed = true;
      fresh.push({
        line: `${p.by}应下的「${p.what}」到期了（第 ${p.dueRound} 轮）`,
        kind: "promise",
        weight: "minor",
        who: [p.by, p.to],
        knownBy: [p.by, p.to],
        round,
      });
      return { ...p, status: "due" as PromiseStatus };
    }

    // ③ 宽限过了还没兑现：失信。谁应的谁掉好感（玩家应下的，掉的是对方对他的看法）
    if (p.status === "due" && round > p.dueRound + PROMISE_GRACE_ROUNDS) {
      changed = true;
      fresh.push({
        line: `${p.by}应下的「${p.what}」没做到`,
        kind: "promise_broken",
        weight: "notable",
        who: [p.by, p.to],
        knownBy: [p.by, p.to],
        round,
      });
      const byPlayer = !!player && p.by === player;
      toward.push(byPlayer
        ? { name: p.to, delta: -BROKEN_PENALTY, reason: "你应下的事没做到，他记着" }
        : { name: p.by, delta: -BROKEN_PENALTY, reason: "他应下的事没做到" });
      return { ...p, status: "broken" as PromiseStatus };
    }

    return p;
  });

  return { promises: next, fresh, toward, changed };
}

/** 两个人之间的约定（面板用：只给他俩的，不把别人之间的约定漏出去） */
export function promisesWith(promises: ChatPromise[] | undefined, a: string, b: string, limit = 12): ChatPromise[] {
  if (!a || !b) return [];
  return (promises || [])
    .filter((p) => samePair(p.by, p.to, a, b))
    .sort((x, y) => y.madeRound - x.madeRound)
    .slice(0, limit);
}

/** 一行人话（面板/回执） */
export function describePromise(p: ChatPromise): string {
  const state = p.status === "kept" ? "兑现了"
    : p.status === "broken" ? "没做到"
      : p.status === "due" ? "到期了"
        : "记着";
  const due = p.assumedDue ? `（第 ${p.dueRound} 轮前，期限是引擎定的）` : `（第 ${p.dueRound} 轮前）`;
  return `${p.by}应下：${p.what}${due}——${state}`;
}

/**
 * 提示词块：他应下的、以及别人应下给他的。
 *
 * 只带 open/due，且最多 3 条——约定是"当下的牵挂"，不是档案。
 */
export function renderPromisesForPrompt(input: {
  promises: ChatPromise[] | undefined;
  speaker: string;
  viewer: string;
  round: number;
  limit?: number;
}): string {
  const mine = promisesWith(input.promises, input.speaker, input.viewer, 20)
    .filter((p) => p.status === "open" || p.status === "due");
  if (!mine.length) return "";
  const limit = Math.max(1, input.limit ?? 3);
  const lines = mine.slice(0, limit).map((p) => {
    const who = p.by === input.speaker ? "你应下的" : `${p.by}应下的`;
    const late = p.status === "due" ? "（已经到期）" : `（第 ${p.dueRound} 轮前）`;
    return `- ${who}：${p.what}${late}`;
  });
  return `【还没了的事——可以主动提起，也可以装作忘了】\n${lines.join("\n")}`;
}
