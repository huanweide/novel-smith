/**
 * 一轮社会交互结算 —— 「NPC 自己会动」的落点
 *
 * 用户定调（2026-11-17 夜）：NPC 的自主行动就是**调用同一批交互函数**。
 * 所以这一层不做设计，只做接线：
 *   销毁（翻脸到份上）→ 应帖（他愿不愿收）→ 派生动机 → 配额裁决 → 逐个 runSocialCall → 落回账本。
 *
 * 为什么单独一层：
 *   引擎每轮都要跑它（玩家不看面板时世界也要动），社交接口的「推进一拍」也要跑它。
 *   两处各写一遍，就会出现「面板里他递了帖、正文里他根本没动静」——
 *   本项目已经因为两条链各算一套栽过一次（世界推演），不再栽第二次。
 *
 * 纯函数、零模型调用、确定性：同存档同轮 → 同结果。
 */

import { normalizeLinks, severLink, type BondKind, type ContactLink } from "./world-contacts";
import { advanceThreads, normalizeThreads, normalizePendingInbound, type RemoteThread, type PendingInboundMsg } from "./world-inbox";
import { normalizeActions, advanceActions, type PendingAction } from "./world-actions";
import type { AgentBudget } from "./world-agents";
import {
  applySocialCall, isPlayerAlias, runSocialCall, type SocialLogEntry, type SocialVerbId, type SocialStatePatch,
} from "./world-social";
import {
  bondOf, decideLink, deriveDrives, planDrives, severDecisions,
  normalizeDrives, type SocialDrive,
} from "./world-drive";
import { canChat, respondLink } from "./world-contacts";
import { planAction } from "./world-actions";
import type { NpcEvent } from "./world-memory";
import type { UndercurrentIntent } from "./world-chat-recall";
import type { RelaySeed } from "./world-relay";

export interface SocialRoundInput {
  round: number;
  seed: number;
  /** 主角名：只当目标，不当发起人 */
  playerName: string;
  /** 玩家此刻所在地 */
  here: string;
  /** 有名有姓的人（含 NPC，可含主角） */
  people: string[];
  /** 每个人在哪儿。缺省 = 与玩家同处（场景层只保证在场的人） */
  placeOf?: (name: string) => string;
  /** 已知关系性质（人物卡/saga.relations 解析出来的） */
  bonds?: Array<{ a: string; b: string; bond: BondKind }>;
  links?: ContactLink[];
  threads?: RemoteThread[];
  actions?: PendingAction[];
  /** 配对好感账（sim.relations 那份） */
  relations?: Array<{ a: string; b: string; level: number }>;
  /** 玩家对某人的好感（saga.relations，键是人名） */
  playerRelations?: Record<string, number>;
  events?: Array<{ text: string; place: string; round: number }>;
  budget?: Partial<AgentBudget> | null;
  /** 这轮不准动（比如玩家刚开局、或推演关闭） */
  frozen?: boolean;
  /** 手上有东西吗（送礼要） */
  hasItem?: boolean;
  /** 第 2 期：怒气热度 >= 6 的 NPC 列表 */
  grudges?: Array<{ npc: string; heat: number; round: number }>;
  /** 第 2 期：情境闸（当前 beat / 战斗中 / 紧张度） */
  worldContext?: { beat?: string; inBattle?: boolean; tension?: "low" | "mid" | "high"; summary?: string };
  /** 经历流（用于判断异地 NPC 是否知情玩家位置） */
  npcEvents?: NpcEvent[];
  /** 懒生成待读主动消息队列（替代把模板塞进微信气泡） */
  pendingInbound?: PendingInboundMsg[];
}

export interface SocialRoundResult {
  links: ContactLink[];
  threads: RemoteThread[];
  actions: PendingAction[];
  log: SocialLogEntry[];
  relations: Array<{ a: string; b: string; level: number }>;
  /** 本轮的动机（面板「他想做什么」直接读它） */
  drives: SocialDrive[];
  /** 冲着玩家来的（递帖 / 当面动手 / 传音）：界面要弹得出来 */
  towardPlayer: Array<{ actor: string; verb: SocialVerbId; note: string; reason: string }>;
  /** 他应（或不应）了玩家的帖 */
  responded: Array<{ npc: string; accept: boolean; reason: string }>;
  /** 断了谁的路 */
  severed: Array<{ by: string; other: string; reason: string }>;
  /** 配额裁决的说明（不许黑箱） */
  notes: string[];
  /** 一句话变化（进世界流水） */
  fresh: string[];
  /** 第 2 期：世界暗流意图账（仅进主回合参考，由正文 LLM 决定何时演出） */
  intents?: UndercurrentIntent[];
  /** 第 3/4 期：待走一次轻调用做传话变形/信息裂变的线索 */
  relaySeeds?: RelaySeed[];
  /** 懒生成待读主动消息队列 */
  pendingInbound?: PendingInboundMsg[];
}

const EMPTY: SocialRoundResult = {
  links: [], threads: [], actions: [], log: [], relations: [], drives: [],
  towardPlayer: [], responded: [], severed: [], notes: [], fresh: [], intents: [], relaySeeds: [], pendingInbound: [],
};

/**
 * 跑一轮。
 *
 * 顺序有讲究：**先断后应再动**。
 *   - 先断：好感已经翻到 -40 的人，这一轮不该还收得到消息；
 *   - 再应：悬着的帖要有人处置，否则界面永远显示「等他应」；
 *   - 再动：动机派生用的是处置之后的关系。
 */
export function runSocialRound(input: SocialRoundInput): SocialRoundResult {
  if (input.frozen) return { ...EMPTY, links: normalizeLinks(input.links) };

  const round = Math.max(0, Math.floor(input.round || 0));
  const seed = input.seed || 1;
  const player = (input.playerName || "").trim();
  // 「主角/你/我」是主角的别名，不是 NPC——不过滤就会让"主角"自己去加好友、应帖
  // （2026-11-21 真机复现：responded 里冒出 npc='主角'，记忆里踩过同样的坑）。
  const people = Array.from(new Set((input.people || []).filter((n) => !!n && !isPlayerAlias(n))));
  const placeOf = input.placeOf || (() => input.here || "");

  let links = normalizeLinks(input.links);
  let threads = normalizeThreads(input.threads);
  let actions = normalizeActions(input.actions);
  let relations = [...(input.relations || [])];
  let patch: SocialStatePatch = { links, threads, actions, events: [], log: [] };

  const notes: string[] = [];
  const fresh: string[] = [];
  const towardPlayer: SocialRoundResult["towardPlayer"] = [];
  const responded: SocialRoundResult["responded"] = [];
  const severed: SocialRoundResult["severed"] = [];
  const intents: UndercurrentIntent[] = [];
  const relaySeeds: RelaySeed[] = [];
  let pendingInbound = normalizePendingInbound(input.pendingInbound);
  const highTension = !!(input.worldContext?.inBattle || input.worldContext?.tension === "high");

  const relOf = (npc: string): number => {
    if (npc === player) return 0;
    const v = input.playerRelations?.[npc];
    return Number.isFinite(Number(v)) ? Number(v) : 0;
  };

  // ── ① 翻脸断符 ────────────────────────────────────────────────────────
  for (const d of severDecisions({ links, relations, playerName: player, round })) {
    const r = severLink(links, { by: d.by, other: d.other, round, reason: d.reason });
    if (!r.ok || !r.link) continue;
    links = r.links;
    severed.push({ by: d.by, other: d.other, reason: d.reason });
    const entry: SocialLogEntry = {
      id: `soc-sever-${d.by}-${d.other}-${round}`,
      round, actor: d.by, target: d.other, verb: "sever",
      text: `${d.by}销毁了与${d.other}的传音符：${d.reason}`,
      outcome: "ok",
      knownBy: [d.by, d.other],
    };
    patch = applySocialCall(patch, {
      ok: true, verb: "sever", reason: "", note: "",
      links, log: entry,
    });
    if (d.other === player) fresh.push(`${d.by}把传音符销毁了——这条路断了`);
  }

  // ── ② 悬着的帖：轮到收帖的人处置 ──────────────────────────────────────
  const drivesSeed = deriveDrives({
    people: [...people, player].filter(Boolean),
    playerName: player,
    bonds: input.bonds,
    relations,
    links,
    events: input.events,
    npcEvents: input.npcEvents,
    here: input.here,
    round: round + 1,
    seed,
    // 同处 = 同一个地方且不是空；空地方的两条人命不该被判成"当面"
    samePlace: (a, b) => !!placeOf(a) && placeOf(a) === placeOf(b),
  });
  const motiveOf = (npc: string) =>
    drivesSeed.find((d) => d.actor === npc)?.motive;

  for (const l of [...links]) {
    if (l.status !== "pending") continue;
    const by = l.requestedBy;
    const other = by === l.a ? l.b : l.a;
    // 只有 NPC 会自己处置；玩家那边由界面点（不许替玩家点头）
    if (other === player) continue;
    if (!people.includes(other)) continue;
    const pairLevel = relations.find(
      (r) => (r.a === by && r.b === other) || (r.a === other && r.b === by)
    )?.level;
    const verdict = decideLink({
      npc: other,
      from: by,
      links,
      bonds: input.bonds,
      relation: by === player ? relOf(other) : (pairLevel ?? 0),
      motive: motiveOf(other),
      round,
    });
    const r = respondLink(links, { by: other, other: by, accept: verdict.accept, round });
    if (!r.ok) continue;
    links = r.links;
    const entry: SocialLogEntry = {
      id: `soc-resp-${other}-${by}-${round}`,
      round, actor: other, target: by, verb: "befriend",
      text: verdict.accept ? `${other}应了${by}的帖：${verdict.reason}` : `${other}没接${by}的帖：${verdict.reason}`,
      outcome: "ok",
      knownBy: [other, by],
    };
    patch = applySocialCall({ ...patch, links }, {
      ok: true, verb: "befriend", reason: "", note: "", links, log: entry,
    });
    responded.push({ npc: other, accept: verdict.accept, reason: verdict.reason });
    if (by === player) {
      fresh.push(verdict.accept ? `${other}应了你的帖，往后可以互递消息` : `${other}没接你的帖：${verdict.reason}`);
    }
  }

  // ── ③' 怒气意图分流（第 2 期：不直接结算攻击，只产意图与赶路/打听） ────────
  const npcEvents = input.npcEvents || [];
  for (const g of input.grudges || []) {
    const npc = String(g.npc || "").trim();
    if (!npc || npc === player || isPlayerAlias(npc) || (g.heat || 0) < 6) continue;
    const npcPlace = placeOf(npc);
    const coLocated = !!npcPlace && !!input.here && npcPlace === input.here;
    if (coLocated) {
      intents.push({
        actor: npc,
        target: player,
        kind: "hostile",
        round: round + 1,
        staged: highTension,
        note: highTension
          ? `与你积怨极深（怒气 ${g.heat}/10），正值乱局，伺机偷袭或战后登门`
          : `怒火未消（${g.heat}/10），就在近处，随时可能寻仇动手`,
      });
      continue;
    }
    const knowsPlayer =
      canChat(links, npc, player).allowed
      || npcEvents.some(
        (e) =>
          round - e.round <= 10
          && e.knownBy.includes(npc)
          && (e.knownBy.includes(player) || e.who.includes(player))
      );
    if (knowsPlayer && input.here) {
      const alreadyTraveling = actions.some(
        (a) => a.status === "waiting" && a.kind === "travel" && a.actor === npc && a.place === input.here
      );
      if (!alreadyTraveling) {
        const act = planAction({
          actor: npc,
          kind: "travel",
          target: player,
          place: input.here,
          round: round + 1,
          seed,
        });
        actions = [...actions, act];
      }
      intents.push({
        actor: npc,
        target: player,
        kind: "travel",
        round: round + 1,
        staged: highTension,
        note: `怒气未消（${g.heat}/10），正往${input.here}赶来找你`,
      });
      fresh.push(`${npc}怒气未消，正在赶往${input.here}`);
    } else {
      const informant = people.find((p) => p !== npc && canChat(links, npc, p).allowed) || "";
      intents.push({
        actor: npc,
        target: informant || player,
        kind: "inquire",
        round: round + 1,
        staged: highTension,
        note: informant
          ? `怒火中烧（${g.heat}/10），正在向${informant}打听你的下落`
          : `怒火中烧（${g.heat}/10），正在四处打听你的下落`,
      });
    }
  }

  // ── ③ 派生动机 + 配额 ─────────────────────────────────────────────────
  const plan = planDrives({ drives: drivesSeed, budget: input.budget, round: round + 1 });
  notes.push(...plan.notes);

  const nextDrives: SocialDrive[] = [
    ...drivesSeed.filter((d) => !plan.act.some((a) => a.id === d.id) && !plan.hold.some((h) => h.id === d.id)),
    ...plan.hold.map((d) => ({ ...d, status: "held" as const })),
    ...plan.act,
  ];

  // ── ④ 逐个调用交互函数（第 3 期：NPC 主动递帖每拍全图 <=2） ──
  let befriendToPlayerCount = 0;
  for (const drive of plan.act) {
    if (drive.actor === player) continue; // 玩家自己按界面，不替他动
    if (drive.target === player && drive.verb === "befriend") {
      if (befriendToPlayerCount >= 2) continue;
      befriendToPlayerCount += 1;
    }
    // 原则 3（叙事优先）：针对玩家的敌对动作不直接走机制层结算，转入意图账交正文 LLM 演出
    if (drive.target === player && (drive.verb === "fight" || drive.verb === "kill")) {
      intents.push({
        actor: drive.actor,
        target: player,
        kind: "hostile",
        round: round + 1,
        staged: highTension,
        note: highTension
          ? `${drive.reason}（正值乱局，伺机而动）`
          : `${drive.reason}（寻仇在即）`,
      });
      continue;
    }
    if (drive.target === player && (drive.verb === "talk" || drive.verb === "ally" || drive.verb === "warn")) {
      // 彻底禁止把系统动机模板塞进玩家微信气泡：改为进 pendingInbound 亮红点，点开时由 LLM 按人设现写人话
      if (!pendingInbound.some((x) => x.from === drive.actor && !x.delivered)) {
        pendingInbound = [
          ...pendingInbound,
          {
            id: `inb-${drive.actor}-${round + 1}`,
            from: drive.actor,
            reason: drive.reason,
            verb: drive.verb,
            round: round + 1,
            delivered: false,
          },
        ].slice(-12);
      }
      towardPlayer.push({
        actor: drive.actor,
        verb: drive.verb,
        note: "发来一条新消息",
        reason: drive.reason,
      });
      continue;
    }
    const coLocated = placeOf(drive.actor) === placeOf(drive.target) && !!placeOf(drive.actor);
    /**
     * NPC 自己的门路（2026-11-28 用户：「改成 npc 可以自由交往」）：
     * 两边都不是玩家、人物卡上又确有名分（师门/亲族/盟友…），
     * 就不必等玩家发传音符——他们本来就有联系的办法。
     * 玩家在里面的每一条路都照旧过 `canChat`，一点没松。
     */
    const npcBond = drive.target !== player && !!bondOf(input.bonds, drive.actor, drive.target);
    const res = runSocialCall({
      verb: drive.verb,
      actor: drive.actor,
      target: drive.target,
      round: round + 1,
      seed,
      reason: drive.reason,
      /**
       * 「他到底想说什么」——不传这一句，`talk` 会被判成「空话递不出去」。
       *
       * 真机现场（三垣江湖第 16 轮）：socialLog 里 NPC 之间的 talk 全是
       * 「空话递不出去」。查下来不是通道挡的，是**压根没给话**——
       * `runSocialRound` 只传了 `reason`（为什么想找他），没传 `subject`（想说什么），
       * 而 `runSocialCall` 的 talk 分支要求 subject 非空。
       *
       * 这一句是**本意**，不是台词：台词由 `world-npc-speech` 的 `speechPrompt`
       * 按各人说话方式重写成人话（那条链早就在，只是一直没话可改）。
       */
      ...(drive.verb === "talk" || drive.verb === "ally" || drive.verb === "warn"
        ? { subject: drive.reason }
        : {}),
      state: {
        links,
        threads,
        coLocated,
        known: true,
        relation: drive.target === player ? relOf(drive.actor) : undefined,
        hasItem: input.hasItem !== false,
        byPlayer: false,
        place: placeOf(drive.actor) || input.here,
        ...(npcBond ? { npcBond: true } : {}),
      },
    });
    patch = applySocialCall(patch, res);
    links = patch.links || links;
    threads = patch.threads || threads;
    actions = patch.actions || actions;
    if (patch.relations) relations = patch.relations;

    if (drive.target === player) {
      towardPlayer.push({
        actor: drive.actor,
        verb: drive.verb,
        note: res.note,
        reason: drive.reason,
      });
      if (res.ok) fresh.push(`${drive.actor}对你${labelOf(drive.verb)}：${res.note}`);
    } else if (res.ok) {
      fresh.push(`${drive.actor}对${drive.target}${labelOf(drive.verb)}`);
    }
  }

  // ── ⑤ 要花时间的行动往前推（到点才结算，不许虚空成功） ────────────────
  actions = advanceActions(actions, {
    round: round + 1,
    seed,
    // 位置条件：动手/送礼的人要还在目标跟前，否则这条行动作废（说清为什么）
    conditionsOf: (a) => {
      if (a.kind !== "fight" && a.kind !== "spar" && a.kind !== "gift") return {};
      return { coLocated: placeOf(a.actor) === placeOf(a.target) };
    },
  });
  for (const a of actions) {
    if (a.status === "done" || a.status === "failed" || a.status === "aborted") {
      if (a.outcome) fresh.push(a.outcome);
    }
  }

  // ── ⑥ NPC 之间的往来：自己谈，不谈完不收场 ──────────────────────────────
  // 只推进「参与者里没有玩家」的会话：玩家的会话由玩家在界面上回，
  // 引擎替他回话等于替他答应事情（这条已经踩过，不能再踩）。
  const npcOnly = threads.filter((t) => !(t.members || []).includes(player));
  const due = npcOnly.filter((t) => t.status === "awaiting" && (t.replyDueRound ?? Infinity) <= round + 1);
  if (due.length) {
    const adv = advanceThreads(threads, {
      round: round + 1,
      seed,
      maxThreadsPerRound: 2,
      playerName: player,
    });
    threads = adv.threads;
    for (const t of threads) {
      if (!t.resolved) continue;
      if (!(t.members || []).includes(player)) {
        const bits = (t.members || []).filter(Boolean);
        if (bits.length >= 2) fresh.push(`${bits[0]}与${bits.slice(1).join("、")}把「${t.topic || "那件事"}」谈完了`);
      }
    }
  }

  // 收集本拍值得做传话变形/信息裂变的种子（由调用方决定是否执行至多 1 次轻调用）
  for (const g of input.grudges || []) {
    const npc = String(g.npc || "").trim();
    if (!npc || npc === player || isPlayerAlias(npc) || (g.heat || 0) < 6) continue;
    const candidates = people.filter((p) => p !== npc && p !== player).slice(0, 6);
    if (!candidates.length) continue;
    relaySeeds.push({
      npc,
      kind: "grudge",
      reason: `与${player}发生严重冲突（怒气 ${g.heat}/10），可能向熟人倾诉或求援`,
      candidates,
    });
  }

  return {
    links,
    threads,
    actions,
    log: patch.log || [],
    relations,
    drives: nextDrives,
    towardPlayer,
    responded,
    severed,
    notes,
    fresh,
    intents,
    relaySeeds: relaySeeds.slice(0, 4),
    pendingInbound,
  };
}

function labelOf(verb: SocialVerbId): string {
  const map: Record<SocialVerbId, string> = {
    befriend: "递了帖", talk: "递了话", group: "开了群", sever: "断了传音",
    dissolve: "断了名分", post: "贴了帖子", mail: "寄了信",
    spar: "邀了一手", fight: "动了手", kill: "下了杀手", gift: "送了东西", trade: "谈买卖",
    heal: "治了伤", escort: "护了一程", ally: "提结盟", warn: "示了警", teach: "过了手",
    dual: "与道侣独处", family: "看了家室",
  };
  return map[verb] || verb;
}

/** 面板：把「他为什么来找你」写成一行（与 describeDrive 同源，但面向玩家） */
export function explainTowardPlayer(t: SocialRoundResult["towardPlayer"][number]): string {
  return `${t.actor}${labelOf(t.verb)}——${t.reason}`;
}

/** 只读一句话：这一轮世界在人情上来回了几趟 */
export function summarizeRound(r: SocialRoundResult): string {
  const bits: string[] = [];
  if (r.severed.length) bits.push(`断了 ${r.severed.length} 条传音`);
  if (r.responded.length) bits.push(`${r.responded.filter((x) => x.accept).length} 人应了帖`);
  if (r.towardPlayer.length) bits.push(`${r.towardPlayer.length} 件事冲着你来`);
  return bits.length ? bits.join("，") : "";
}
