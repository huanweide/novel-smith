/**
 * 叙事世界引擎内核 · PDVA 三关 + 玩家法则终局（2026-11-15 野心批次）
 *
 * 定调（野心企划 F2/F8，逐字符锚点见野心企划 best-practices.md §2.1）：
 *  - "Plan–Diff–Validate–Apply (PDVA)"：delta 形如 {"path","op","value","actor"}；
 *  - "SchemaOK ... PermOK ... RuleOK ... Invalid deltas are rejected before any state change"：
 *    三关全过才落状态，任何一关不过，状态原样返回——散文不许悄悄改状态；
 *  - F8：玩家自定义法则与胜负条件（Project.Rule 是现成落点，本层只做纯函数）。
 *
 * 三关各自的职责：
 *  - SchemaOK：形状（路径/操作/值）——形状不对的 delta 连权限都不要看；
 *  - PermOK：权限（actor 能写哪些前缀）——玩家不能替世界做决定；
 *  - RuleOK：法则（玩家立下的 allow/forbid）——自由度的边界由玩家自己画。
 */

// ── 一、delta 与三关 ────────────────────────────────────────────────────────

import { setAtPath, type WorldStateTree } from "./world-tree";

export interface StateDelta {
  path: string;
  op: "set" | "delete";
  value?: unknown;
  actor: string;
  round: number;
}

export type GateName = "SchemaOK" | "PermOK" | "RuleOK";

export interface GateResult {
  gate: GateName;
  ok: boolean;
  reason?: string;
}

/**
 * PermOK 的权限表：actor 类型 → 可写前缀。
 * player 只能写自己的感受与声明（player.* / declare.*）；world / gm 写任意；npc 只写自己名下。
 */
export const PERM_RULES: Array<{ actor: string; prefixes: string[] }> = [
  { actor: "player", prefixes: ["player.", "declare."] },
  { actor: "world", prefixes: [""] },
  { actor: "gm", prefixes: [""] },
];

function actorPrefixes(actor: string): string[] | null {
  if (actor.startsWith("npc.")) return [`npc.${actor.slice(4)}.`];
  const rule = PERM_RULES.find((r) => r.actor === actor);
  return rule ? rule.prefixes : null;
}

/** 三关逐一裁决。全部 ok 才允许 apply——返回数组而不是单个布尔，调试与审计都能指到具体那一关。 */
export function validateDelta(delta: StateDelta, rules: WorldRule[] = []): GateResult[] {
  // SchemaOK：形状
  const schema: GateResult = { gate: "SchemaOK", ok: true };
  if (!delta.path || !delta.path.trim()) schema.ok = false, schema.reason = "路径为空";
  else if (delta.path.includes(" ") || delta.path.startsWith(".") || delta.path.endsWith(".")) {
    schema.ok = false, schema.reason = `路径形状不对：${delta.path}`;
  } else if (delta.op !== "set" && delta.op !== "delete") {
    schema.ok = false, schema.reason = `未知操作：${String(delta.op)}`;
  } else if (delta.op === "set" && delta.value === undefined) {
    schema.ok = false, schema.reason = "set 必须带 value（删除请用 op=delete）";
  } else if (typeof delta.actor !== "string" || !delta.actor) {
    schema.ok = false, schema.reason = "actor 缺失";
  }

  // PermOK：actor 能写哪些前缀
  const perm: GateResult = { gate: "PermOK", ok: true };
  if (schema.ok) {
    const prefixes = actorPrefixes(delta.actor);
    if (!prefixes) {
      perm.ok = false, perm.reason = `未知 actor：${delta.actor}`;
    } else if (!prefixes.some((pfx) => delta.path.startsWith(pfx))) {
      perm.ok = false, perm.reason = `${delta.actor} 不能写 ${delta.path}（允许前缀：${prefixes.map((p) => p || "（任意）").join("、")}）`;
    }
  }

  // RuleOK：玩家法则
  const rule = ruleGate(rules, delta);

  return [schema, perm, rule];
}

// ── 二、玩家法则（F8） ──────────────────────────────────────────────────────

export interface WorldRule {
  id: string;
  /** 人话描述，终局/拦截时给玩家看 */
  text: string;
  /** forbid = 拦 delta；win/lose = 终局判定；allow = 显式放行（记录用） */
  scope: "allow" | "forbid" | "win" | "lose";
  /** 匹配串：对 delta 按路径+值文本匹配；对终局按全树内容匹配 */
  pattern: string;
}

/** RuleOK：forbid 法则的 pattern 命中路径或值的文本 → 拒。没命中 → 过。 */
export function ruleGate(rules: WorldRule[], delta: StateDelta): GateResult {
  const hay = `${delta.path} ${typeof delta.value === "string" ? delta.value : JSON.stringify(delta.value) ?? ""}`;
  const hit = rules.find((r) => r.scope === "forbid" && r.pattern && hay.includes(r.pattern));
  if (hit) return { gate: "RuleOK", ok: false, reason: `玩家法则「${hit.text}」不允许这个改动（命中：${hit.pattern}）` };
  return { gate: "RuleOK", ok: true };
}

/**
 * 应用 delta：三关全过才落树（不可变，返回新树）；任何一关不过，树原样返回。
 * "Invalid deltas are rejected before any state change" —— 这是本文件最重要的一句话。
 */
export function applyDelta(
  tree: WorldStateTree,
  delta: StateDelta,
  rules: WorldRule[] = []
): { ok: boolean; gates: GateResult[]; tree: WorldStateTree } {
  const gates = validateDelta(delta, rules);
  if (!gates.every((g) => g.ok)) return { ok: false, gates, tree };
  const value = delta.op === "set" ? delta.value : undefined;
  return { ok: true, gates, tree: setAtPath(tree, delta.path, value, delta.round, delta.actor) };
}

/** 批量应用（原子）：全部 delta 三关都过才逐条落，否则整批原样返回。 */
export function applyDeltas(
  tree: WorldStateTree,
  deltas: StateDelta[],
  rules: WorldRule[] = []
): { ok: boolean; gates: GateResult[]; tree: WorldStateTree } {
  const gates = deltas.flatMap((d) => validateDelta(d, rules));
  if (!gates.every((g) => g.ok)) return { ok: false, gates, tree };
  let cur = tree;
  for (const d of deltas) {
    cur = setAtPath(cur, d.path, d.op === "set" ? d.value : undefined, d.round, d.actor);
  }
  return { ok: true, gates, tree: cur };
}

// ── 三、终局判定（F8：玩家自定义胜负） ──────────────────────────────────────

export interface EndingVerdict {
  ended: boolean;
  verdict?: "win" | "lose";
  rule?: WorldRule;
}

/**
 * 终局判定：win/lose 法则的 pattern 出现在树内容文本里 → 终局。
 * 玩家说「我成为剑仙时这局算赢」，树上出现「剑仙」就真的赢——自由度的终点由玩家画。
 */
export function checkEnding(rules: WorldRule[], tree: WorldStateTree): EndingVerdict {
  const body = JSON.stringify(tree.nodes);
  const win = rules.find((r) => r.scope === "win" && r.pattern && body.includes(r.pattern));
  if (win) return { ended: true, verdict: "win", rule: win };
  const lose = rules.find((r) => r.scope === "lose" && r.pattern && body.includes(r.pattern));
  if (lose) return { ended: true, verdict: "lose", rule: lose };
  return { ended: false };
}
