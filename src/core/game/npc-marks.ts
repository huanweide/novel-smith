/**
 * 世界标记 + 感知门（2026-11-27）
 *
 * 用户原话（拆解）：
 *  - 「npc 可进行符合人设的**主动行动**……在 20 个回合前就已经把你兄弟杀了，
 *     你可能永远不知道，明面上可能已经隐瞒」；
 *  - 「发布悬赏令（**静默甚至不出现正文**，只是其个人行动，但是结果你在某某城市
 *     某某地区某某势力给你下了通缉令）」；
 *  - 「不是比如"霸天给我下了通缉令"等毫无生气的话语」；
 *  - 「玩家如果不具备知道的条件（正文内）……玩家不主动看其行动意图（一个小入口）」。
 *
 * 已有的 `world-agents.ts` 解决了"谁这一回合想做什么"（8 种人际动作 + 配额 + 说出理由）。
 * 缺的是**图谋兑现之后落到世界上的东西**：`scheme` 被标记 done 之后什么也不发生，
 * 世界看起来像在密谋，其实什么都没变。
 *
 * 本文件只补这一段，不另造议程体系：
 *
 *   scheme 兑现 → WorldMark（通缉 / 禁入 / 挂账）
 *              → 两条文本，各走各的路：
 *                  · `text`  世界事实上簿（客观陈述，不带动机）
 *                  · `notice` 只有玩家**亲眼去看**才给他（告示上到底写了什么）
 *              → `describeMarkHint` 只给环境异常：「告示墙今天围了几个人，
 *                 看见你走近，话就停了」
 *
 * 三条硬规矩：
 *  1. 不写动机。"他想杀你"是最土的一句；只写"画像""赏格""翻过去的单子"。
 *  2. 默认静默。标记不会自己弹到正文里，要玩家**走到那个地方**才可能察觉。
 *  3. 只认引擎算得出的：只从已有议程的 kind/target/reason 派生，不解析正文。
 */

import type { NpcAgenda } from "./world-agents";

export type MarkKind = "wanted" | "ban" | "debt";

export interface WorldMark {
  id: string;
  kind: MarkKind;
  /** 谁下的（人名） */
  by: string;
  /** 对谁（玩家名） */
  target: string;
  /** 在哪儿生效（空串 = 哪里都认这张脸） */
  place: string;
  /** 世界事实：上事件簿的客观陈述 */
  text: string;
  /** 玩家看见的东西：告示/单子上的字。**不写动机，不写落款人** */
  notice: string;
  /** 赏格 / 欠账（贯） */
  amount: number;
  since: number;
  /** 已经亲眼看过（看过就不再重复"告示墙围了人"） */
  seen?: boolean;
}

const MONEY_HINT = /(钱|账|债|货|利|银|贯|价|税)/;

function clean(v: unknown, max = 24): string {
  return String(v ?? "").trim().slice(0, max);
}

function noticeOf(kind: MarkKind, amount: number): string {
  const money = amount > 0 ? `${amount}贯` : "重谢";
  if (kind === "wanted") {
    // 画像比名字狠：玩家知道自己是谁，但不知道是谁下的
    return `画像上的人眉眼看着不像，底下那行字倒是清楚：生擒者赏${money}。落款没有名字，只有一个刀痕。`;
  }
  if (kind === "ban") {
    return `告示是新贴的，墨还没干透：此人不得入内。画的是侧脸，比真人凶。`;
  }
  return `柜上压着一张单子，写着你的名字和一笔数：${money}。掌柜看见你在看它，顺手把单子翻了过去。`;
}

/**
 * 一条「图谋」兑现成什么。
 *
 * 判据全部来自议程本身，不猜：
 *  - 目标是玩家 → 悬赏（他要用别人的手）
 *  - 目标是地名   → 禁入（他要用自己的地盘）
 *  - 理由里出现钱/账/货 → 挂账
 *  - 其余         → 什么都不落（图谋还在暗处，这很正常）
 */
export function markFromScheme(input: {
  agenda: NpcAgenda;
  playerName: string;
  round: number;
  existing?: WorldMark[];
  /** 玩家去过的地名：目标不是地名时，标记落在他自己的地盘 */
  places?: string[];
}): WorldMark | null {
  const a = input.agenda;
  if (!a || a.kind !== "scheme") return null;
  const npc = clean(a.npc);
  const player = clean(input.playerName);
  if (!npc || !player || npc === player) return null;

  const target = clean(a.target);
  const placeFromTarget = (input.places || []).map((p) => clean(p)).includes(target) ? target : "";
  const place = clean(a.place) || placeFromTarget || "";

  const reason = String(a.reason || "");
  const kind: MarkKind | null =
    target && target === player
      ? "wanted"
      : placeFromTarget
        ? "ban"
        : MONEY_HINT.test(reason)
          ? "debt"
          : null;
  if (!kind) return null;

  const id = `mk-${npc}-${kind}-${place || "any"}`;
  if ((input.existing || []).some((m) => m && m.id === id)) return null;

  const amount = kind === "wanted" ? 10 + (Math.max(1, input.round) % 5) * 5 : kind === "debt" ? 20 : 0;

  const text =
    kind === "wanted"
      ? `${npc}在${place || "各处"}放下话：见到${player}，赏${amount}贯。`
      : kind === "ban"
        ? `${npc}在${place}立了规矩：${player}不得入内。`
        : `${npc}把${player}的名字记进了${place || "自己的"}账里，${amount}贯。`;

  return {
    id,
    kind,
    by: npc,
    target: player,
    place,
    text,
    notice: noticeOf(kind, amount),
    amount,
    since: Math.max(1, Math.floor(input.round)),
  };
}

/**
 * 玩家走到某地时的**第一眼**：只给环境异常，不给结论。
 *
 * 这是整套"暗流"的落点——不是弹「你被通缉了」，而是「告示墙今天围了几个人，
 * 看见你走近，话就停了」。要不要去看，是玩家自己的选择。
 * 不在该地、或已经看过 → 返回空串（不打扰）。
 */
export function describeMarkHint(mark: WorldMark, ctx: { place?: string } = {}): string {
  if (!mark || mark.seen) return "";
  const here = clean(ctx.place);
  if (here && mark.place && mark.place !== here) return "";
  if (mark.kind === "wanted") {
    return "城门里侧的告示墙今天围了几个人。有人指着上头说着什么，看见你走近，话就停了。";
  }
  if (mark.kind === "ban") {
    return "门口新贴了一张纸，边角还压着石头。守门的多看了你一眼，又看了一眼那张纸。";
  }
  return "柜台后头压着一张单子。掌柜的视线在你脸上停了一下，顺手把它翻了过去。";
}

/** 玩家真的去看 / 去问时，才把告示上的字给他（并标记已见，之后不再重复）。 */
export function revealMark(mark: WorldMark): { mark: WorldMark; text: string } {
  if (!mark) return { mark, text: "" };
  return { mark: { ...mark, seen: true }, text: mark.notice || "" };
}

/** 规范化：从存档读回时只认得出形状的，脏数据一律丢掉（不猜）。 */
export function normalizeMarks(raw: unknown): WorldMark[] {
  if (!Array.isArray(raw)) return [];
  const out: WorldMark[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const kind = String(o.kind || "");
    if (kind !== "wanted" && kind !== "ban" && kind !== "debt") continue;
    const id = clean(o.id, 64);
    const by = clean(o.by);
    const target = clean(o.target);
    if (!id || !by || !target) continue;
    out.push({
      id,
      kind,
      by,
      target,
      place: clean(o.place),
      text: String(o.text || "").slice(0, 200),
      notice: String(o.notice || "").slice(0, 240),
      amount: Math.max(0, Math.floor(Number(o.amount) || 0)),
      since: Math.max(1, Math.floor(Number(o.since) || 1)),
      ...(o.seen === true ? { seen: true } : {}),
    });
  }
  return out.slice(-12);
}

/** 还没被玩家看见、且落在他此刻所在地的标记（一次只给一条，不刷屏）。 */
export function unseenMarksHere(marks: WorldMark[], place: string): WorldMark[] {
  const here = clean(place);
  return (marks || []).filter((m) => m && !m.seen && (!m.place || !here || m.place === here));
}
