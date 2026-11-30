/**
 * 待完成的行动 —— 「不能虚空成功」
 *
 * 用户原话（2026-11-17）：
 *   「如果需要行动，时间，则等待完成，不能虚空成功，比如杀人，没杀你直接假装杀了，
 *     做事情需要时间」
 *
 * 这条不是新功能，是**已有一条铁律的延伸**：
 *   尝试律说「选择只是尝试，不是结果」；这一层说「想做 ≠ 做到，做到要时间」。
 *   两句话合起来，才算把"玩家点一下、世界立刻配合"的黑箱关掉。
 *
 * 三条硬判据：
 *   ① `planAction` **永远**返回 `waiting`——没有"立即成功"这条代码路径；
 *   ② 每类行动都有最短耗时（杀人至少两回合：找时机、动手）；
 *   ③ 到点也只是"可能成"，有风险；不满足条件就 aborted（放弃），不硬凑。
 *
 * 这一层零模型调用、确定性可回放。
 */

export type ActionKind =
  /** 杀人/除人 */
  | "kill"
  /** 切磋：点到为止，试深浅，不结死仇 */
  | "spar"
  /** 动手：真打（不一定杀人，但会伤人、会结仇） */
  | "fight"
  /** 偷/摸东西 */
  | "steal"
  /** 约见赴约 */
  | "meet"
  /** 送礼/交接 */
  | "gift"
  /** 送信/带货 */
  | "deliver"
  /** 护送 */
  | "escort"
  /** 图谋（布局，不是动手） */
  | "scheme"
  /** 远行 */
  | "travel";

export const ACTION_LABEL: Record<ActionKind, string> = {
  kill: "动手",
  spar: "切磋",
  fight: "交手",
  steal: "下手偷",
  meet: "赴约",
  gift: "交到手上",
  deliver: "送到",
  escort: "护送",
  scheme: "布局",
  travel: "走一趟",
};

/**
 * 最短耗时（回合）。这是"做事需要时间"的硬编码，不是建议值。
 * 杀人 2 回合：第一回合只能是"找时机、摸清他什么时候落单"，第二回合才谈得上动手。
 * 这一点是用户举的例子，不能松。
 */
export const MIN_ROUNDS: Record<ActionKind, number> = {
  kill: 2,
  /** 切磋一回合就够：出招、见深浅，不用铺垫 */
  spar: 1,
  /** 交手两回合：先试、再动真格——和杀人一样不能一轮就写完 */
  fight: 2,
  steal: 1,
  meet: 1,
  gift: 1,
  deliver: 1,
  escort: 2,
  scheme: 2,
  travel: 1,
};

/** 基础风险（0-100）：越高越容易失败。杀人/偷盗天生不保险。 */
export const BASE_RISK: Record<ActionKind, number> = {
  kill: 55,
  spar: 12,
  fight: 45,
  steal: 45,
  meet: 5,
  gift: 5,
  deliver: 20,
  escort: 30,
  scheme: 25,
  travel: 10,
};

export type ActionStatus = "waiting" | "done" | "failed" | "aborted";

export interface PendingAction {
  id: string;
  /** 谁在做（NPC 名或主角名） */
  actor: string;
  kind: ActionKind;
  /** 对谁 / 对什么 */
  target: string;
  place: string;
  startedRound: number;
  /** 到这一轮才可能出结果 */
  dueRound: number;
  /** 至少需要几轮（永远不会小于 MIN_ROUNDS[kind]） */
  requireRounds: number;
  status: ActionStatus;
  /** 0-100：失败概率的来源 */
  risk: number;
  /** 人话：他现在在等什么（面板要念得出来） */
  note: string;
  /** 结算后的一句话（成功/失败都说清楚，不许含糊） */
  outcome?: string;
  /**
   * 送礼/交接：手上那件东西叫什么。
   * 结算成功才真扣——「起了头」的时候东西还在自己包里。
   */
  subject?: string;
  /** 情分变化：结算成功才记（失败/放弃不记，免得"送了但没送到"还涨好感） */
  delta?: number;
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export interface PlanActionInput {
  actor: string;
  kind: ActionKind;
  target?: string;
  place?: string;
  round: number;
  seed: number;
  /** 额外风险修正（目标有防备 +20、自己受伤 +15…） */
  riskDelta?: number;
  /** 至少几轮（会被夹到 MIN_ROUNDS 之上，不能比下限更快） */
  requireRounds?: number;
  /** 送礼/交接的那件东西（结算成功才扣） */
  subject?: string;
  /** 情分增减（结算成功才记） */
  delta?: number;
}

/**
 * 立一件"正在做"的事。
 *
 * **永远不返回 done。** 想立刻得手的调用方拿不到这条路——
 * 这就是"不能虚空成功"在代码层的落点：不是靠提示词求模型别写成功，
 * 而是根本没有"立刻成功"这个返回值。
 */
export function planAction(input: PlanActionInput): PendingAction {
  const min = MIN_ROUNDS[input.kind] ?? 1;
  const rounds = Math.max(min, Math.floor(Number(input.requireRounds) || min));
  const risk = Math.min(95, Math.max(0, (BASE_RISK[input.kind] ?? 30) + (input.riskDelta || 0)));
  return {
    id: `act-${input.actor}-${input.kind}-${input.round}-${hashInt(`${input.actor}|${input.target || ""}|${input.seed}`) % 997}`,
    actor: input.actor,
    kind: input.kind,
    target: input.target || "",
    place: input.place || "",
    startedRound: input.round,
    dueRound: input.round + rounds,
    requireRounds: rounds,
    status: "waiting",
    risk,
    note: describeWaiting(input.kind, rounds, input.place || "", input.target || ""),
    ...(input.subject ? { subject: input.subject.slice(0, 40) } : {}),
    ...(Number.isFinite(Number(input.delta)) && Number(input.delta) !== 0
      ? { delta: Math.max(-30, Math.min(30, Math.trunc(Number(input.delta)))) }
      : {}),
  };
}

function describeWaiting(kind: ActionKind, rounds: number, place: string, target: string): string {
  const where = place ? `在${place}` : "";
  switch (kind) {
    case "kill":
      return `${where}盯着${target || "那个人"}，先摸他什么时候落单——还下不了手`;
    case "spar":
      return `${where}正跟${target || "他"}过手，胜负还没分`;
    case "fight":
      return `${where}已经跟${target || "他"}动上手了，一时收不住`;
    case "steal":
      return `${where}等一个手不空的时候`;
    case "meet":
      return `往${where || "约好的地方"}去，还没到`;
    case "gift":
      return `东西还在手上，没交出去`;
    case "deliver":
      return `${where}路上，东西还没送到`;
    case "escort":
      return `${where}护着人走，还没到地方`;
    case "scheme":
      return `${where}在铺垫，还没到能动手的时候`;
    case "travel":
      return `${where}路上`;
    default:
      return `在做（还要 ${rounds} 回合）`;
  }
}

export interface ResolveInput {
  round: number;
  seed: number;
  /** 条件：不满足就 aborted（放弃），不是"硬凑成功" */
  conditions?: {
    /** 人还在不在同一处 */
    coLocated?: boolean;
    /** 目标有没有防备 */
    guarded?: boolean;
    /** 手上有没有需要的东西 */
    hasItem?: boolean;
  };
}

/**
 * 到点结算。
 *
 * 三条路径，**没有"必定成功"**：
 *   - 没到 dueRound → 原样等着（连掷骰都不掷）；
 *   - 条件不满足 → aborted，说清为什么放弃（人不在了 / 没东西 / 对方有防备）；
 *   - 到点且条件满足 → 掷一次（确定性），成或败，都写清楚。
 */
export function resolveAction(action: PendingAction, input: ResolveInput): PendingAction {
  if (action.status !== "waiting") return action;
  if (input.round < action.dueRound) return action;

  const c = input.conditions || {};
  if (c.coLocated === false) {
    return {
      ...action,
      status: "aborted",
      outcome: `${action.target || "人"}已经不在${action.place || "那儿"}了，这趟白等——事情没做成`,
    };
  }
  if (c.hasItem === false) {
    return { ...action, status: "aborted", outcome: `手上没有要用的东西，做不下去` };
  }

  const risk = Math.min(95, action.risk + (c.guarded ? 25 : 0));
  const roll = hashInt(`${input.seed}|${action.id}|${input.round}`) % 100;
  const ok = roll >= risk;

  return {
    ...action,
    status: ok ? "done" : "failed",
    outcome: ok
      ? successLine(action)
      : failureLine(action),
  };
}

function successLine(a: PendingAction): string {
  switch (a.kind) {
    case "kill":
      return `${a.target || "他"}死了。没惊动旁人——至少当时没有`;
    case "spar":
      return `跟${a.target || "他"}过了一手：点到为止，各自心里有了数`;
    case "fight":
      return `跟${a.target || "他"}分了胜负——他吃了亏，这笔账记下了`;
    case "steal":
      return `东西到手了。${a.target ? `${a.target}还没察觉` : ""}`.trim();
    case "meet":
      return `见到了${a.target || "人"}，话说了`;
    case "gift":
      return `东西交到${a.target || "对方"}手上了`;
    case "deliver":
      return `送到了${a.target ? ` ${a.target} 手上` : ""}`.trim();
    case "escort":
      return `${a.target || "人"}平安到了${a.place || "地方"}`;
    case "scheme":
      return `布局成了，接下来只看谁先动`;
    case "travel":
      return `到了${a.place || "地方"}`;
    default:
      return "做成了";
  }
}

function failureLine(a: PendingAction): string {
  switch (a.kind) {
    case "kill":
      return `没得手。${a.target || "他"}避开了这一下，而且知道有人要动他`;
    case "spar":
      return `没试出深浅：他收了手，或者根本没接你的招`;
    case "fight":
      return `吃了亏。${a.target || "他"}比你想象中的难缠，而且从此防着你`;
    case "steal":
      return `手伸到一半，被看见了`;
    case "meet":
      return `没等到${a.target || "人"}——他放了空`;
    case "gift":
      return `东西没送出去，${a.target || "对方"}没接`;
    case "deliver":
      return `路上出了岔子，东西没送到`;
    case "escort":
      return `半路出了事，人没护住`;
    case "scheme":
      return `布局被看破了一半，有人开始防`;
    case "travel":
      return `路没走通，只得回头`;
    default:
      return "没做成";
  }
}

/** 面板/角色卡：说人话，不吐枚举。 */
export function describeAction(a: PendingAction): string {
  const who = a.actor || "他";
  if (a.status === "waiting") return `${who}：${a.note}`;
  if (a.status === "done") return `${who}做成了——${a.outcome || ""}`;
  if (a.status === "failed") return `${who}没做成——${a.outcome || ""}`;
  return `${who}放弃了——${a.outcome || ""}`;
}

/** 把一批行动推进到这一轮（到点才结算，没到点的原样留着）。 */
export function advanceActions(
  actions: PendingAction[],
  input: ResolveInput & { conditionsOf?: (a: PendingAction) => ResolveInput["conditions"] }
): PendingAction[] {
  return actions.map((a) => resolveAction(a, {
    round: input.round,
    seed: input.seed,
    conditions: input.conditionsOf?.(a),
  }));
}

/** 这一轮真正"到点"的行动：waiting → done / failed。只报变化，不重复报历史。 */
export interface SettledEffect {
  id: string;
  actor: string;
  kind: ActionKind;
  target: string;
  subject?: string;
  delta: number;
  ok: boolean;
}

/**
 * 从"结算前 / 结算后"两份行动账里挑出本轮刚落定的那几条。
 *
 * 为什么要单独一个函数：`advanceActions` 只改状态与一句话，**不碰背包也不碰关系**
 * （它活在纯逻辑层，没有物品/关系账）。真机踩到：送礼结算成 done，面板念
 * 「东西交到对方手上了」，可包里那件东西还在——文字说成了，账没动，就是假分量。
 * 结算后的机械后果（扣物、涨情分）由调用方按这份清单执行，规则只有这一处。
 */
export function settledSince(before: PendingAction[], after: PendingAction[]): SettledEffect[] {
  const was = new Map((before || []).map((a) => [a.id, a.status]));
  const out: SettledEffect[] = [];
  for (const a of after || []) {
    if (was.get(a.id) !== "waiting") continue;
    if (a.status !== "done" && a.status !== "failed") continue;
    out.push({
      id: a.id,
      actor: a.actor,
      kind: a.kind,
      target: a.target,
      ...(a.subject ? { subject: a.subject } : {}),
      delta: Number(a.delta) || 0,
      ok: a.status === "done",
    });
  }
  return out;
}

/** 还没了的行动（面板上"他正在做什么"只看这一批）。 */export function pendingOnly(actions: PendingAction[], cap = 12): PendingAction[] {
  return actions.filter((a) => a.status === "waiting").slice(-cap);
}

/** 读档容错：状态不对的丢掉，不让一条脏数据卡住整局。 */
export function normalizeActions(raw: unknown): PendingAction[] {
  if (!Array.isArray(raw)) return [];
  const kinds = new Set(Object.keys(MIN_ROUNDS));
  const out: PendingAction[] = [];
  for (const x of raw.slice(0, 40)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.id !== "string" || typeof o.actor !== "string") continue;
    if (typeof o.kind !== "string" || !kinds.has(o.kind)) continue;
    const status: ActionStatus =
      o.status === "done" || o.status === "failed" || o.status === "aborted" ? o.status : "waiting";
    const kind = o.kind as ActionKind;
    const requireRounds = Math.max(MIN_ROUNDS[kind], Number(o.requireRounds) || MIN_ROUNDS[kind]);
    out.push({
      id: o.id.slice(0, 80),
      actor: o.actor.slice(0, 40),
      kind,
      target: typeof o.target === "string" ? o.target.slice(0, 40) : "",
      place: typeof o.place === "string" ? o.place.slice(0, 40) : "",
      startedRound: Number.isFinite(Number(o.startedRound)) ? Number(o.startedRound) : 0,
      dueRound: Number.isFinite(Number(o.dueRound)) ? Number(o.dueRound) : 0,
      requireRounds,
      status,
      risk: Number.isFinite(Number(o.risk)) ? Math.min(95, Math.max(0, Number(o.risk))) : BASE_RISK[kind],
      note: typeof o.note === "string" ? o.note.slice(0, 80) : describeWaiting(kind, requireRounds, "", ""),
      ...(typeof o.outcome === "string" && o.outcome ? { outcome: o.outcome.slice(0, 120) } : {}),
      ...(typeof o.subject === "string" && o.subject ? { subject: o.subject.slice(0, 40) } : {}),
      ...(Number.isFinite(Number(o.delta)) && Number(o.delta) !== 0
        ? { delta: Math.max(-30, Math.min(30, Math.trunc(Number(o.delta)))) }
        : {}),
    });
  }
  return out;
}

/**
 * 从玩家的自由行动文本里，认出「要花时间的事」（P0-c，2026-11-21）。
 *
 * 用户定调（2026-11-17）：「需要行动、时间的要等待完成，不能虚空成功——比如杀人，
 * 没杀你直接假装杀了」。老代码只有社交面板能 planAction；玩家在正文里说「我去杀他」
 * 只会走尝试律写一段叙事，不落 PendingAction——于是"杀了他"经常一轮就成。
 *
 * 判据刻意严（宁可漏报，不可误报）：
 *   ① 只认明确的动词短语（下表），不靠模型猜；
 *   ② 目标必须是 known 里出现过的人/地（防把「杀了那个谁」也登记成行动）；
 *   ③ meet/fight/spar 这类当面事，位置不在也不拦——由 gateSocial 在真正调用时判。
 * 返回 null 表示"这不是要花时间的事"，正文照旧走尝试律。
 */
const PLAYER_INTENT_PATTERNS: Array<{ kind: ActionKind; re: RegExp }> = [
  { kind: "kill", re: /(?:杀|除掉|做掉|了结|刺杀|暗杀)/ },
  { kind: "steal", re: /(?:偷|摸走|顺走|窃|盗取)/ },
  { kind: "deliver", re: /(?:送(?:信|去|到)|递(?:信|东西)|带货)/ },
  { kind: "escort", re: /(?:护送|带着.+(?:走|去)|陪.+(?:去|走))/ },
  { kind: "travel", re: /(?:前往|赶往|动身去|启程去|远行)/ },
  { kind: "scheme", re: /(?:布局|谋划|设局|暗中安排)/ },
];

export function detectPlayerIntent(input: {
  text: string;
  known: string[];
  actor: string;
  round: number;
  seed: number;
  place?: string;
}): PendingAction | null {
  const text = String(input.text || "").trim();
  if (!text) return null;
  const known = (input.known || []).filter((n) => n && n !== input.actor);
  for (const { kind, re } of PLAYER_INTENT_PATTERNS) {
    if (!re.test(text)) continue;
    // 目标取文本里出现的最长已知名（"杀林舟" 和 "杀林舟的师兄" 都先认林舟）
    const target = known.filter((n) => text.includes(n)).sort((a, b) => b.length - a.length)[0] || "";
    if (!target) continue;
    return planAction({
      actor: input.actor,
      kind,
      target,
      place: input.place || "",
      round: input.round,
      seed: input.seed,
    });
  }
  return null;
}
