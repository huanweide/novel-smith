/**
 * NPC 主动性 —— 「他为什么要来找你」以及「他先做什么」
 *
 * 用户定调（2026-11-17 夜）：
 *   「默认流程为 NPC 先发起交互函数，加好友成功后才能互相传音。」
 *   「NPC 需具备主动添加好友的动机与理由，如潜在盟友、仇人、战友、师父、亲人等，
 *     若开局已存在亲属关系则默认互为好友。」
 *
 * 这一层只回答两个问题，不执行任何动作：
 *   ① **他为什么想动**（动机）——必须说得出理由，说不出就不动；
 *   ② **他这一步先做什么**（动词）——没通传音的，第一步只能是递帖。
 *
 * 三条硬判据：
 *   ① **动机可追溯**：每个动机都能指回一条已存在的事实（亲缘/好感/大事/旧恩）；
 *      指不回去的动机不产出（宁可世界安静，也不编一个人忽然想认识你）。
 *   ② **默认流程不可跳**：需要传音的动机，在没通之前**降级成递帖**——
 *      不存在「NPC 直接给你传音但你还没加他」这种越权。
 *      唯一的例外是仇怨：仇人不会加你为好友，他直接动手。
 *   ③ **配额**：一人一回合一件、全场三件、同类一件（与 world-agents 同口径）。
 */

import type { BondKind, ContactLink } from "./world-contacts";
import { friendState } from "./world-contacts";
import type { SocialVerbId, VerbGroup } from "./world-social";
import { SOCIAL_VERBS, BOND_LABEL, isPlayerAlias } from "./world-social";
import { normalizeBudget, type AgentBudget } from "./world-agents";
import { isGenericName } from "./character-admission";
import type { NpcEvent } from "./world-memory";

/** 动机：不是情绪词，是「哪条事实推得出来」 */
export type MotiveKind =
  /** 血亲/道侣：来看看你、问一句安 */
  | "kin"
  /** 结义：有事要商量 */
  | "sworn"
  /** 师门长辈：要教、要考、要召 */
  | "master"
  /** 门下晚辈：来请教、来请安 */
  | "disciple"
  /** 同门：切磋、通消息 */
  | "peer"
  /** 战友/同袍：示警、结盟 */
  | "comrade"
  /** 对手：手痒，想过一手 */
  | "rival"
  /** 仇怨：动手，或者先布局 */
  | "grudge"
  /** 潜在盟友（关系好/同处一地）：先搭线，再谈事 */
  | "ally"
  /** 听说了一件事，想弄明白 */
  | "curiosity"
  /** 图谋：他要借你的手，或要你的东西 */
  | "appetite"
  /** 欠了情：来还，或来讨 */
  | "debt"
  /** 买卖 */
  | "business";

export const MOTIVE_LABEL: Record<MotiveKind, string> = {
  kin: "亲缘",
  sworn: "结义",
  master: "师门",
  disciple: "门下",
  peer: "同门",
  comrade: "袍泽",
  rival: "较量",
  grudge: "旧怨",
  ally: "结好",
  curiosity: "好奇",
  appetite: "图谋",
  debt: "人情",
  business: "买卖",
};

/**
 * 动机 → 他倾向做的那几个动作（按序，用散列选一个；不是随机，是同世界同结果）。
 *
 * 为什么仇怨里没有 befriend：仇人不会加你好友。
 * 这条是用户口径「如潜在盟友、仇人、战友…」里唯一需要区分的地方——
 * 加好友是**愿意来往**的表达，不是所有关系的默认第一步。
 */
export const MOTIVE_VERBS: Record<MotiveKind, SocialVerbId[]> = {
  kin: ["talk", "gift", "heal"],
  sworn: ["talk", "ally", "gift"],
  master: ["teach", "talk", "warn"],
  disciple: ["teach", "talk", "gift"],
  peer: ["spar", "talk", "teach"],
  comrade: ["warn", "ally", "talk"],
  rival: ["spar", "fight"],
  grudge: ["fight", "spar"],
  ally: ["ally", "talk", "gift"],
  curiosity: ["talk", "warn"],
  appetite: ["talk", "trade"],
  debt: ["gift", "heal", "talk"],
  business: ["trade", "gift"],
};

/**
 * 这些动机**不需要**先通传音，可以直接行动。
 *
 * 只有两类：仇怨（动手不需要许可）与较量（当面切磋，本来就得在跟前）。
 * 其余一律「先搭线，再谈事」——这就是用户说的默认流程。
 */
const ACT_WITHOUT_FRIENDSHIP: MotiveKind[] = ["grudge", "rival"];

export interface SocialDrive {
  /** 稳定 id：同世界重算得出同一个（可回放核对） */
  id: string;
  /** 谁想动 */
  actor: string;
  /** 对谁 */
  target: string;
  /** 他这一步准备调用哪个交互函数 */
  verb: SocialVerbId;
  motive: MotiveKind;
  /** 为什么——面板上要念得出来，提示词里也能用 */
  reason: string;
  place: string;
  dueRound: number;
  status: "intent" | "done" | "held" | "dropped";
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function levelOf(relations: Array<{ a: string; b: string; level: number }> | undefined, a: string, b: string): number {
  const hit = (relations || []).find((r) => (r.a === a && r.b === b) || (r.a === b && r.b === a));
  return hit ? hit.level : 0;
}

/**
 * 两人之间有没有"名分"（师门/亲族/盟友/情缘…）。
 *
 * 导出给 `runSocialRound` 用（2026-11-28）：NPC 之间隔着一座城还能递上话，
 * 凭的不是传音符，是这层早就有的关系。**泛泛之交不算**——`acquaintance` 返回 null，
 * 所以"认识的人"不能当通道用，只有真有名分的才行。
 */
export function bondOf(bonds: Array<{ a: string; b: string; bond: BondKind }> | undefined, a: string, b: string): BondKind | null {
  const hit = (bonds || []).find((r) => (r.a === a && r.b === b) || (r.a === b && r.b === a));
  return hit && hit.bond !== "acquaintance" ? hit.bond : null;
}

/** 亲缘类动机（这些直接来自 bond，不需要再看好感） */
const BOND_MOTIVE: Record<BondKind, MotiveKind | null> = {
  kin: "kin",
  sworn: "sworn",
  master: "master",
  disciple: "disciple",
  peer: "peer",
  comrade: "comrade",
  lover: "kin",
  rival: "rival",
  enemy: "grudge",
  ally: "ally",
  acquaintance: null,
};

export interface DeriveDriveInput {
  /** 有名有姓的人（含 NPC）。主角可以在这里，但**不能**作为 actor */
  people: string[];
  /** 主角名：只当目标，不当发起人 */
  playerName?: string;
  /** 已知关系性质（来自人物卡/saga.relations/好友链） */
  bonds?: Array<{ a: string; b: string; bond: BondKind }>;
  /** 好感账（a|b 配对） */
  relations?: Array<{ a: string; b: string; level: number }>;
  /** 好友链：判断"通没通" */
  links?: ContactLink[];
  /** 已发生的世界大事 */
  events?: Array<{ text: string; place: string; round: number }>;
  /** 经历流/传闻流（用于派生「听说的恩怨」） */
  npcEvents?: NpcEvent[];
  /** 当前所在地（事件的"此处"判定） */
  here?: string;
  round: number;
  seed: number;
  /** 本回合最多派生几条（默认 6，再由 budget 决定真正执行几条） */
  limit?: number;
  /** 是否允许把主角当成目标（默认 true——NPC 主动找玩家是核心） */
  includePlayer?: boolean;
  /**
   * 两人是否在同一处。缺省 = 不在（保守：宁可降级成递话，也不要凭空"当面动刀"）。
   * 它决定「当面类动作用不用降级」——见 `resolveVerb`。
   */
  samePlace?: (a: string, b: string) => boolean;
}

/**
 * 派生「谁想对谁做什么」。
 *
 * 判据顺序（先硬后软，越往上越不需要猜）：
 *   ① 亲缘/师门/结义/仇怨 → 直接由 bond 定动机（这是"理由"最硬的一种）；
 *   ② 好感 ≤ -30 → 旧怨；≥ +30 → 结好；
 *   ③ 有大事 → 好奇（想弄明白）；
 *   ④ 什么都没有 → 不动。
 */
export function deriveDrives(input: DeriveDriveInput): SocialDrive[] {
  const player = (input.playerName || "").trim();
  const includePlayer = input.includePlayer !== false;
  const all = Array.from(new Set((input.people || []).filter(Boolean)));
  // 「主角 / 你 / 老者 / 店小二」这类不是有名有姓的人：
  // 让"主角"作为 NPC 去加好友，是最典型的一类荒唐（真机里 entities 就叫"主角"）。
  const npcs = all.filter(
    (p) => p !== player && !isPlayerAlias(p) && !isGenericName(p)
  );
  if (!npcs.length) return [];

  const limit = Math.max(1, Math.min(8, input.limit ?? 6));
  const out: SocialDrive[] = [];
  const seen = new Set<string>();

  for (const npc of npcs) {
    if (out.length >= limit) break;

    const candidates = [
      ...npcs.filter((p) => p !== npc),
      ...(includePlayer && player && player !== npc ? [player] : []),
    ];
    if (!candidates.length) continue;

    let picked: { motive: MotiveKind; target: string; why: string } | null = null;

    // ① 关系性质：最硬的动机来源
    for (const t of candidates) {
      const bond = bondOf(input.bonds, npc, t);
      const motive = bond ? BOND_MOTIVE[bond] : null;
      if (bond && motive) {
        picked = {
          motive,
          target: t,
          why: `${t}是他的${BOND_LABEL[bond]}（${MOTIVE_LABEL[motive]}），该有来往`,
        };
        break;
      }
    }

    // ② 好感：结怨最深 / 交情最厚的那一个
    if (!picked) {
      const scored = candidates
        .map((t) => ({ t, lv: levelOf(input.relations, npc, t) }))
        .sort((a, b) => Math.abs(b.lv) - Math.abs(a.lv));
      const top = scored[0];
      if (top && top.lv <= -30) {
        picked = { motive: "grudge", target: top.t, why: `与${top.t}结怨已深（${top.lv}），这笔账放不下` };
      } else if (top && top.lv >= 30) {
        picked = { motive: "ally", target: top.t, why: `与${top.t}有旧交（+${top.lv}），想再走近一步` };
      }
    }

    // ③ 听说的恩怨（第 4 期：读 rumor 中涉及玩家的负面传闻）
    if (!picked && player && (input.npcEvents || []).length) {
      const rumor = [...(input.npcEvents || [])]
        .reverse()
        .find((e) =>
          e.kind === "rumor"
          && e.knownBy.includes(npc)
          && /(羞辱|杀|伤|怒|抢|骗|翻脸|恩怨|欺负)/.test(e.line)
        );
      if (rumor) {
        picked = {
          motive: "curiosity",
          target: player,
          why: `听说「${rumor.line.slice(0, 24)}」，心里起了提防与问责之心`,
        };
      }
    }

    // ③b 事件：听说了一件事（不听自己本人的事，避免「周捕头听说周捕头闭门不出」）
    if (!picked && (input.events || []).length) {
      const ev = [...(input.events || [])]
        .sort((a, b) => b.round - a.round)
        .find((e) => e?.text && !e.text.includes(npc));
      if (ev?.text) {
        picked = {
          motive: "curiosity",
          target: candidates[hashInt(`${npc}|${ev.text}|${input.seed}`) % candidates.length],
          why: `听说了「${ev.text.slice(0, 16)}」，想弄明白`,
        };
      }
    }

    if (!picked) continue; // 说不出理由就不动

    // 动词：动机给偏好，散列选一个（确定性）
    const pool = MOTIVE_VERBS[picked.motive];
    const want = pool[hashInt(`${npc}|${picked.target}|${picked.motive}|${input.seed}`) % pool.length];
    const coLocated = input.samePlace ? input.samePlace(npc, picked.target) : false;

    // 仇怨/较量本来就是当面的事：人不在跟前，他这口气先压着——
    // 不会"隔空动手"，也不会转头去加好友（那是另一种人）。
    if (!coLocated && (picked.motive === "grudge" || picked.motive === "rival")) continue;

    // 默认流程：需要传音的，没通之前先递帖；当面类动作人不在跟前也要降级
    const { verb, reason } = resolveVerb({
      want, motive: picked.motive, actor: npc, target: picked.target,
      why: picked.why, links: input.links, round: input.round,
      coLocated,
    });

    const id = `dr-${npc}-${verb}-${picked.target}-${input.round}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      actor: npc,
      target: picked.target,
      verb,
      motive: picked.motive,
      reason,
      place: input.here || "",
      dueRound: input.round + 1,
      status: "intent",
    });
  }

  return out;
}

/**
 * 「想做的动作」→「这一步实际能做的动作」。
 *
 * 这就是用户要的默认流程，落在代码里只有这几行：
 *   - 当面类动作、人不在跟前 → 降级（没通就递帖，通了就递话）；
 *   - 要传音的动机，没通 → 降级成 `befriend`，理由里写清「先搭线」；
 *   - 仇怨/较量 → 当面才能做，人不在跟前也只能先递帖（仇人找你，不需要你同意）；
 *   - 已经通了、人也在 → 原样。
 */
export function resolveVerb(input: {
  want: SocialVerbId;
  motive: MotiveKind;
  actor: string;
  target: string;
  why: string;
  links?: ContactLink[];
  round: number;
  coLocated?: boolean;
}): { verb: SocialVerbId; reason: string } {
  const verb = SOCIAL_VERBS[input.want];
  if (!verb) return { verb: "talk", reason: input.why };

  const friends = friendState(input.links, input.actor, input.target).state === "friends";
  // 当面类动作：人不在跟前，这一步做不成——不是取消，而是换成"先搭线/先递话"
  if (verb.where === "here" && input.coLocated !== true) {
    return friends
      ? { verb: "talk", reason: `${input.why}；人不在跟前，只能先递话` }
      : { verb: "befriend", reason: `${input.why}；人不在跟前，先搭上线` };
  }
  if (!verb.needsFriend) return { verb: input.want, reason: input.why };
  if (ACT_WITHOUT_FRIENDSHIP.includes(input.motive)) return { verb: input.want, reason: input.why };

  const st = friendState(input.links, input.actor, input.target);
  if (st.state === "friends") return { verb: input.want, reason: input.why };
  if (st.state === "pending-out") {
    return { verb: "befriend", reason: `${input.why}；帖已经递出去了，等他应` };
  }
  if (st.state === "pending-in") {
    return { verb: "befriend", reason: `${input.why}；他递了帖，得先应下才谈得上` };
  }
  if (st.state === "severed") {
    const wait = (Number(st.link?.severedRound) || 0) + 3 - input.round;
    if (wait > 0) {
      return { verb: "befriend", reason: `${input.why}；传音符刚被销毁，得等冷期（还差 ${wait} 轮）` };
    }
  }
  return { verb: "befriend", reason: `${input.why}；还没通传音，先递帖` };
}

// ── 配额：与 world-agents 同口径，不许一回合全场一起动 ─────────────────────

export interface PlanDrivesInput {
  drives: SocialDrive[];
  budget?: Partial<AgentBudget> | null;
  round: number;
  /** 本轮已经做过的（防重复推进） */
  alreadyActedIds?: string[];
}

export interface PlanDrivesResult {
  act: SocialDrive[];
  /** 被配额压住的：留着，下回合还有机会 */
  hold: SocialDrive[];
  /** 为什么压住（面板要说人话） */
  notes: string[];
}

export function planDrives(input: PlanDrivesInput): PlanDrivesResult {
  const budget = normalizeBudget(input.budget);
  const acted = new Set(input.alreadyActedIds || []);
  const pending = (input.drives || [])
    .filter((d) => d.status === "intent" && !acted.has(d.id))
    .sort((a, b) => (a.dueRound - b.dueRound) || (a.id < b.id ? -1 : 1));

  const act: SocialDrive[] = [];
  const hold: SocialDrive[] = [];
  const notes: string[] = [];
  const perNpc = new Map<string, number>();
  const perKind = new Map<VerbGroup, number>();

  for (const d of pending) {
    const group = SOCIAL_VERBS[d.verb]?.group || "往来";
    const npcCount = perNpc.get(d.actor) || 0;
    const kindCount = perKind.get(group) || 0;
    if (act.length >= budget.globalPerRound) {
      hold.push(d);
      continue;
    }
    if (npcCount >= budget.perNpcPerRound) {
      hold.push(d);
      notes.push(`${d.actor}这回合已经动过一次，剩下的只能等下一回合`);
      continue;
    }
    if (kindCount >= budget.perKindPerRound) {
      hold.push(d);
      notes.push(`这回合「${group}」的额度用完了，${d.actor}得换个时候`);
      continue;
    }
    act.push({ ...d, status: "done" });
    perNpc.set(d.actor, npcCount + 1);
    perKind.set(group, kindCount + 1);
  }

  return { act, hold, notes: Array.from(new Set(notes)) };
}

/** 面板/正文注入共用：一句话（避免两处各写一套说法） */
export function describeDrive(d: SocialDrive): string {
  const label = SOCIAL_VERBS[d.verb]?.label || d.verb;
  const where = d.place ? `在${d.place}` : "";
  return `${d.actor}${where}想对${d.target}${label}——${d.reason}`;
}

// ── 应不应帖：好友状态的流转由动机决定，不由随机数决定 ──────────────────────

export interface DecideLinkInput {
  /** 收帖的人 */
  npc: string;
  /** 递帖的人 */
  from: string;
  links?: ContactLink[];
  /** 已知关系性质（来自人物卡/好感链）。不给就只看链上的 bond */
  bonds?: Array<{ a: string; b: string; bond: BondKind }>;
  /** 好感（对递帖人） */
  relation?: number;
  /** 他此刻的动机（图谋在身的人不轻易留话柄） */
  motive?: MotiveKind;
  round: number;
}

/**
 * 他应不应这份传音符。
 *
 * 三条判据（用户要「有理由」）：
 *   ① 亲缘/师门/结义：必应（本来就不该走到递帖这一步，是兜底）；
 *   ② 旧怨（好感 ≤ -30）或图谋在身：不应，且理由说得出；
 *   ③ 其余：应（多一条路不是坏事）。
 * 被拒的人以后可以再递——这是人的事，代码只负责别把门焊死。
 */
export function decideLink(input: DecideLinkInput): { accept: boolean; reason: string } {
  const bond = bondOf(
    [
      ...(input.bonds || []),
      ...(input.links || [])
        .filter((l) => !!l.bond)
        .map((l) => ({ a: l.a, b: l.b, bond: l.bond as BondKind })),
    ],
    input.npc,
    input.from
  );
  if (bond && ["kin", "sworn", "master", "disciple", "peer", "lover"].includes(bond)) {
    return { accept: true, reason: `是你的${BOND_LABEL[bond]}，没有不应之理` };
  }
  if ((input.relation ?? 0) <= -30) {
    return { accept: false, reason: "跟你结着怨，不接你的帖" };
  }
  if (input.motive === "appetite") {
    return { accept: false, reason: "手里有事，不想留话柄" };
  }
  return { accept: true, reason: "多一条路不是坏事" };
}

// ── 主动销毁传音符：翻脸之后，符先断 ────────────────────────────────────────

export interface SeverDecision {
  by: string;
  other: string;
  reason: string;
}

/**
 * 谁会主动销毁传音符。
 *
 * 用户原话：「接收方如果发生什么之类可主动销毁传音符（玩家也可以）」。
 * 判据只有一条硬的：**好感掉到 -40 以下**（不是"随机翻脸"）——
 * 传音等于把行踪露给对方，翻到这个份上还留着符，是把自己往刀口上递。
 * 已经断过的不重复断（幂等）。
 */
export function severDecisions(input: {
  links?: ContactLink[];
  relations?: Array<{ a: string; b: string; level: number }>;
  /** 主角名：玩家自己要不要断，由玩家决定，NPC 不替他断 */
  playerName?: string;
  round: number;
}): SeverDecision[] {
  const player = (input.playerName || "").trim();
  const out: SeverDecision[] = [];
  for (const l of input.links || []) {
    if (l.status !== "accepted") continue;
    const level = levelOf(input.relations, l.a, l.b);
    if (level > -40) continue;
    // 谁先断：不是玩家的那一方（玩家有界面，自己按）
    const by = player && l.a === player ? l.b : player && l.b === player ? l.a : l.a;
    if (player && by === player) continue;
    out.push({ by, other: by === l.a ? l.b : l.a, reason: `与你已到 ${level}，留着传音符只是把行踪递过去` });
  }
  return out;
}

/** 读档容错：只认已知动词与动机，脏的一条就丢，别把面板炸了 */
export function normalizeDrives(raw: unknown): SocialDrive[] {
  if (!Array.isArray(raw)) return [];
  const verbs = new Set(Object.keys(SOCIAL_VERBS));
  const motives = new Set(Object.keys(MOTIVE_LABEL));
  const out: SocialDrive[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-40)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.actor !== "string" || !o.actor.trim()) continue;
    if (typeof o.verb !== "string" || !verbs.has(o.verb)) continue;
    if (typeof o.id !== "string" || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push({
      id: o.id.slice(0, 80),
      actor: o.actor.slice(0, 40),
      target: typeof o.target === "string" ? o.target.slice(0, 40) : "",
      verb: o.verb as SocialVerbId,
      motive: (typeof o.motive === "string" && motives.has(o.motive) ? o.motive : "curiosity") as MotiveKind,
      reason: typeof o.reason === "string" ? o.reason.slice(0, 100) : "",
      place: typeof o.place === "string" ? o.place.slice(0, 40) : "",
      dueRound: Number.isFinite(Number(o.dueRound)) ? Number(o.dueRound) : 0,
      status: o.status === "done" || o.status === "held" || o.status === "dropped" ? o.status : "intent",
    });
  }
  return out;
}
