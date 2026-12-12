/**
 * NPC 议程层 —— 「NPC 也有自己的面板」
 *
 * 用户原话（2026-11-17）：
 *   「可以认为 npc 本身也有玩家的面板和行为方式（功能等），真实世界，
 *     （每回合有限制，但是发了就会回复进行直到话题结束-等待推进状态---
 *      而且要合理，不能全部执行，比如一回合全在偷东西，要有目的，要干（太长不行））」
 *
 * 这一层只解决一件事：**谁在这一回合想做哪一件事，以及凭什么是它**。
 * 它不写正文、不调模型、不判世界常识——目的从「已发生的事 + 已有关系」里长出来。
 *
 * 三条硬判据（用户点名，不改）：
 *   ① 每回合有限制：一个 NPC 一回合只能推进 1 件事；全场一回合最多 3 件。
 *   ② 同类不能刷：同一类动作（比如全是「偷」）一回合最多 1 件。
 *   ③ 有目的才动：说不出理由的议程直接丢掉，不产出任何东西。
 */

/** NPC 想做的事。全部是「人际动作」，不是系统操作。 */
export type AgendaKind =
  /** 约见：想见某人 */
  | "meet"
  /** 图谋：想对某人/某势力下手 */
  | "scheme"
  /** 要命：真要他死（和玩家的「杀」是同一个动作，只是没人看见） */
  | "kill"
  /** 单纯聊：有话要说 */
  | "chat"
  /** 爱慕：想靠近某人 */
  | "admire"
  /** 结盟：想绑定某人/某势力 */
  | "ally"
  /** 送礼：想给某人东西 */
  | "gift"
  /** 走动：想去某地 */
  | "travel"
  /** 交易：想换点东西 */
  | "trade";

export const AGENDA_KINDS: AgendaKind[] = [
  "meet", "scheme", "kill", "chat", "admire", "ally", "gift", "travel", "trade",
];

/** 每个动作的中文说法（面板要念得出来，不能是内部枚举）。 */
export const AGENDA_LABEL: Record<AgendaKind, string> = {
  meet: "约见",
  scheme: "图谋",
  kill: "要命",
  chat: "说话",
  admire: "亲近",
  ally: "结盟",
  gift: "送礼",
  travel: "动身",
  trade: "交易",
};

export type AgendaStatus = "intent" | "done" | "dropped";

export interface NpcAgenda {
  /** 稳定 id：npc + kind + 目标 + 派生轮，同一世界重算得出同一 id（可回放核对） */
  id: string;
  npc: string;
  kind: AgendaKind;
  /** 对谁（人名 / 地点 / 势力） */
  target: string;
  place: string;
  /** 打算在第几轮动 */
  dueRound: number;
  status: AgendaStatus;
  /** 为什么——说不出理由的议程不成立 */
  reason: string;
}

/**
 * 每回合的行动预算。
 * 用户要的是「不能全部执行」：不是算力限制，是**世界该有节奏**——
 * 一回合里所有人一起动手，读起来像系统批处理，不像人间。
 */
export interface AgentBudget {
  /** 一个 NPC 一回合最多推进几件（默认 1：他也只有这一个回合） */
  perNpcPerRound: number;
  /** 全场一回合最多推进几件（默认 3） */
  globalPerRound: number;
  /** 同一类动作一回合最多几件（默认 1：不许一回合全在偷东西） */
  perKindPerRound: number;
}

export const DEFAULT_AGENT_BUDGET: AgentBudget = {
  perNpcPerRound: 1,
  globalPerRound: 3,
  perKindPerRound: 1,
};

export function normalizeBudget(raw?: Partial<AgentBudget> | null): AgentBudget {
  const n = (v: unknown, d: number, lo: number, hi: number) => {
    const x = Math.floor(Number(v));
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  return {
    perNpcPerRound: n(raw?.perNpcPerRound, DEFAULT_AGENT_BUDGET.perNpcPerRound, 1, 3),
    globalPerRound: n(raw?.globalPerRound, DEFAULT_AGENT_BUDGET.globalPerRound, 1, 8),
    perKindPerRound: n(raw?.perKindPerRound, DEFAULT_AGENT_BUDGET.perKindPerRound, 1, 3),
  };
}

/** FNV-1a：确定性散列。同输入同输出，不依赖 Math.random。 */
function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export interface DeriveAgendaInput {
  /** 有名有姓、在场的人（主角必须排除——玩家自己不是 NPC） */
  people: string[];
  /** 已知地点 */
  places: string[];
  /** 关系账本：level 正=亲近，负=结怨。决定「图谋」还是「亲近」 */
  relations?: Array<{ a: string; b: string; level: number }>;
  /** 已发生的世界大事（决定「约见/说话」的理由） */
  events?: Array<{ text: string; place: string; round: number }>;
  /** 当前轮次 */
  round: number;
  /** 派生种子（sagaId 之类）：同世界同结果 */
  seed: number;
  /** 主角名，必须排除 */
  playerName?: string;
  /** 本回合最多派生几条议程（默认 4，再由 budget 裁决真正执行几条） */
  limit?: number;
}

/** 某人对某人的关系值（无记录 = 0） */
function levelOf(relations: DeriveAgendaInput["relations"], a: string, b: string): number {
  const hit = (relations || []).find(
    (r) => (r.a === a && r.b === b) || (r.a === b && r.b === a)
  );
  return hit ? hit.level : 0;
}

/**
 * 从「已发生的事 + 已有关系」派生议程。**不编新人物、不编新势力。**
 *
 * 目的从哪来（这是「要有目的」的落地）：
 *   - 关系欠得深（≤ -30）→ 图谋：他要对这个人下手
 *   - 关系好（≥ +30）    → 亲近 / 结盟 / 送礼（按散列选一种）
 *   - 有大事发生在某地    → 约见 / 说话：他想问问那件事
 *   - 什么都没有          → 不说话（宁可不动，也不编动机）
 */
export function deriveAgendas(input: DeriveAgendaInput): NpcAgenda[] {
  const player = (input.playerName || "").trim();
  const people = Array.from(new Set((input.people || []).filter((p) => p && p !== player)));
  const places = (input.places || []).filter(Boolean);
  if (!people.length) return [];

  const limit = Math.max(1, Math.min(8, input.limit ?? 4));
  const out: NpcAgenda[] = [];
  const used = new Set<string>();

  for (const npc of people) {
    if (out.length >= limit) break;

    // ① 关系驱动：先看跟谁结怨 / 跟谁亲近。这是最硬的动机，比随机靠谱。
    const others = people.filter((p) => p !== npc);
    let picked: { kind: AgendaKind; target: string; reason: string } | null = null;

    const hostile = others
      .map((o) => ({ o, lv: levelOf(input.relations, npc, o) }))
      .filter((x) => x.lv <= -30)
      .sort((a, b) => a.lv - b.lv)[0];
    if (hostile) {
      picked = {
        kind: "scheme",
        target: hostile.o,
        reason: `与${hostile.o}结怨已深（${hostile.lv}），这笔账放不下`,
      };
    } else {
      const warm = others
        .map((o) => ({ o, lv: levelOf(input.relations, npc, o) }))
        .filter((x) => x.lv >= 30)
        .sort((a, b) => b.lv - a.lv)[0];
      if (warm) {
        const kinds: AgendaKind[] = ["admire", "ally", "gift"];
        const kind = kinds[hashInt(`${npc}|${warm.o}|${input.seed}`) % kinds.length];
        picked = {
          kind,
          target: warm.o,
          reason: `${npc}与${warm.o}有旧交（+${warm.lv}），想再走近一步`,
        };
      }
    }

    // ② 事件驱动：没私人恩怨，就对「最近发生的事」有反应（问问 / 去看看）
    if (!picked && (input.events || []).length) {
      const ev = (input.events || [])
        .slice()
        .sort((a, b) => b.round - a.round)[0];
      if (ev?.text) {
        const kind: AgendaKind = hashInt(`${npc}|${ev.text}|${input.seed}`) % 2 === 0 ? "meet" : "chat";
        picked = {
          kind,
          target: others.length ? others[hashInt(`${npc}#${ev.text}`) % others.length] : "",
          reason: `听说了「${ev.text.slice(0, 16)}」，想弄明白`,
        };
      }
    }

    // ③ 也算事件的一种：有地点就走动——但同样要有理由（去找人 / 去看事）
    if (!picked && places.length && others.length) {
      const place = places[hashInt(`${npc}@${input.seed}`) % places.length];
      picked = {
        kind: "travel",
        target: others[hashInt(`${npc}!${input.seed}`) % others.length],
        reason: `${npc}要去${place}办点事`,
      };
    }

    if (!picked) continue; // 说不出理由就不动：世界宁可安静，也不编动机
    if (!picked.target) picked.target = npc;

    const place = places.length
      ? places[hashInt(`${npc}${picked.target}${input.seed}`) % places.length]
      : "";
    const agenda: NpcAgenda = {
      id: `ag-${npc}-${picked.kind}-${picked.target}-${input.round}`,
      npc,
      kind: picked.kind,
      target: picked.target,
      place,
      dueRound: input.round + 1,
      status: "intent",
      reason: picked.reason,
    };
    if (used.has(agenda.id)) continue;
    used.add(agenda.id);
    out.push(agenda);
  }

  return out;
}

export interface PlanRoundInput {
  agendas: NpcAgenda[];
  /** 本轮已经做过的（防止同一件事重复推进） */
  alreadyActedIds?: string[];
  budget?: Partial<AgentBudget> | null;
  round: number;
}

export interface PlanRoundResult {
  /** 本回合真正执行的（≤ globalPerRound） */
  act: NpcAgenda[];
  /** 依配额压住的：留着，下一回合还有机会，不是删掉 */
  hold: NpcAgenda[];
  /** 为什么压住（面板要能说给玩家听，不许黑箱） */
  notes: string[];
}

/**
 * 配额裁决：谁能动、谁得等。
 *
 * 顺序是确定的（先按 dueRound 早的，再按 id 字典序），所以同一个世界重算结果一致。
 * 三条否决理由都会写进 notes——玩家看到「他这回合只做成了一件」，
 * 而不是莫名其妙什么都没发生。
 */
export function planAgentRound(input: PlanRoundInput): PlanRoundResult {
  const budget = normalizeBudget(input.budget);
  const acted = new Set(input.alreadyActedIds || []);
  const pending = (input.agendas || [])
    .filter((a) => a.status === "intent" && !acted.has(a.id))
    .sort((x, y) => (x.dueRound - y.dueRound) || (x.id < y.id ? -1 : 1));

  const act: NpcAgenda[] = [];
  const hold: NpcAgenda[] = [];
  const notes: string[] = [];
  const perNpc = new Map<string, number>();
  const perKind = new Map<AgendaKind, number>();

  for (const a of pending) {
    const npcCount = perNpc.get(a.npc) || 0;
    const kindCount = perKind.get(a.kind) || 0;

    if (act.length >= budget.globalPerRound) {
      hold.push(a);
      continue;
    }
    if (npcCount >= budget.perNpcPerRound) {
      hold.push(a);
      notes.push(`${a.npc}这回合已经动过一次，剩下的只能等下一回合`);
      continue;
    }
    if (kindCount >= budget.perKindPerRound) {
      hold.push(a);
      notes.push(`这回合「${AGENDA_LABEL[a.kind]}」的额度用完了，${a.npc}得换个时候`);
      continue;
    }

    act.push({ ...a, status: "done" });
    perNpc.set(a.npc, npcCount + 1);
    perKind.set(a.kind, kindCount + 1);
  }

  // 去重提示：同一句话只说一遍，面板不是日志流
  return { act, hold, notes: Array.from(new Set(notes)) };
}

/** 把一条议程念成人话（面板/正文注入共用同一个说法，避免两处口径不一）。 */
export function describeAgenda(a: NpcAgenda): string {
  const label = AGENDA_LABEL[a.kind] || "动作";
  const where = a.place ? `在${a.place}` : "";
  const who = a.target && a.target !== a.npc ? `对${a.target}` : "";
  return `${a.npc}${where}${who}${label === "动身" ? "动身" : `，想${label}`}`;
}

/**
 * 主动找上玩家的判定：哪些议程会变成「一条发给玩家的消息」。
 *
 * 判据：`chat` / `meet` / `admire` / `gift` 才是**对人**的，
 * `scheme` / `travel` / `trade` 不会直接给玩家发消息（图谋不会先打招呼）。
 * 而且必须主角就是目标，或目标为空（泛泛想说话）。
 */
export function isInboundToPlayer(a: NpcAgenda, playerName: string): boolean {
  if (a.kind !== "chat" && a.kind !== "meet" && a.kind !== "admire" && a.kind !== "gift") return false;
  const p = (playerName || "").trim();
  if (!p) return false;
  return !a.target || a.target === p;
}
