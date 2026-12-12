/**
 * 主剧情的「传音回忆」与「世界暗流」装配（第 1 期 + 第 2 期）
 *
 * 硬预算：
 *   - buildChatRecallBlock: 全场 <= 400 字，每人 <= 120 字
 *   - buildUndercurrentsBlock: 全场 <= 200 字，仅作「可选演出素材」
 *
 * 纯函数、零模型调用。
 */

import type { NpcEvent } from "./world-memory";
import type { ChatPromise } from "./world-promise";
import type { ChatMemo } from "./world-chat";
import type { PendingAction } from "./world-actions";
import type { RemoteThread } from "./world-inbox";

export interface UndercurrentIntent {
  actor: string;
  target: string;
  kind: "hostile" | "travel" | "inquire";
  note: string;
  round: number;
  staged?: boolean;
}

export interface OfferSummary {
  npc: string;
  dir: "give" | "want";
  item: string;
  note?: string;
  status?: string;
}

function cleanLine(s: string, max = 80): string {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * 主剧情召回：把「近期聊天结论 + 还没了的约定」按优先级压缩进 <=400 字预算。
 * 优先级：
 *   1. 在场/涉及角色的 open/due 约定（全场 <= 3 条）
 *   2. npcEvents 中该角色与玩家共同 knownBy 的 notable talk/promise 事件（每人 <= 2 条）
 *   3. chatMemos 中的 notable 兜底（每人 <= 1 条）
 */
export function buildChatRecallBlock(input: {
  events?: NpcEvent[];
  promises?: ChatPromise[];
  memos?: ChatMemo[];
  threads?: RemoteThread[];
  names: string[];
  playerName: string;
  round: number;
  budget?: number;
}): string {
  const budget = Math.max(120, input.budget ?? 480);
  const names = Array.from(new Set((input.names || []).map((n) => String(n || "").trim()).filter(Boolean)));
  const player = String(input.playerName || "").trim();
  const threads = input.threads || [];
  if (!names.length && !threads.length) return "";

  const nameSet = new Set(names);
  const sections: string[] = [];

  // ① 刚聊完的即时对话（最高优先级，不限 weight，确保切回正文立刻记得）
  const freshThreads = threads
    .filter((t) => t.kind === "dm" && (input.round - (t.lastRound || 0)) <= 1 && (t.messages || []).some((m) => m.by === "player"))
    .sort((a, b) => (b.lastRound || 0) - (a.lastRound || 0))
    .slice(0, 2);
  if (freshThreads.length) {
    const tLines = freshThreads.map((t) => {
      const lastTwo = (t.messages || []).slice(-2);
      const snippet = lastTwo.map((m) => `${m.by === "player" ? "你" : t.with}说「${cleanLine(m.text, 36)}」`).join(" → ");
      return `· 与${t.with}：${snippet}`;
    });
    let sec = `【刚聊完】\n${tLines.join("\n")}`;
    if (sec.length > 160) sec = `${sec.slice(0, 159)}…`;
    sections.push(sec);
  }

  // ① open/due 约定（全场 <= 3）
  const activePromises = (input.promises || [])
    .filter((p) => (p.status === "open" || p.status === "due") && (nameSet.has(p.by) || nameSet.has(p.to)))
    .slice(-3);
  if (activePromises.length) {
    const pLines = activePromises.map((p) => {
      const due = p.status === "due" ? "（已到期）" : `（第${p.dueRound}轮前）`;
      return `· ${p.by}→${p.to}：${cleanLine(p.what, 48)}${due}`;
    });
    sections.push(`【未了约定】\n${pLines.join("\n")}`);
  }

  // ② & ③ 按角色组装（每人小节 <= 120 字）
  const events = input.events || [];
  const memos = input.memos || [];
  for (const npc of names) {
    const npcEvs = events
      .filter((e) =>
        e.weight === "notable"
        && (e.kind === "talk" || e.kind === "promise" || e.kind === "promise_kept" || e.kind === "promise_broken")
        && e.knownBy.includes(npc)
        && (!player || e.knownBy.includes(player) || e.who.includes(player))
      )
      .slice(-2);

    const npcMemos = memos
      .filter((m) => m.npc === npc && (m.weight === "notable" || input.round - (m.round || 0) <= 1))
      .slice(-1);

    const bullets: string[] = [];
    const seenFact = new Set<string>();
    for (const ev of npcEvs) {
      const txt = cleanLine(ev.line, 64);
      if (txt && !seenFact.has(txt)) {
        seenFact.add(txt);
        bullets.push(`· 第${ev.round}轮：${txt}`);
      }
    }
    for (const m of npcMemos) {
      const txt = cleanLine(m.fact, 64);
      if (!txt) continue;
      if (bullets.some((b) => b.includes(txt.slice(0, 12)))) continue;
      bullets.push(`· 第${m.round}轮：${txt}`);
    }
    if (!bullets.length) continue;

    let sec = `【${npc}】${bullets.join("；")}`;
    if (sec.length > 120) sec = `${sec.slice(0, 119)}…`;
    sections.push(sec);
  }

  if (!sections.length) return "";
  let out = sections.join("\n");
  if (out.length > budget) out = `${out.slice(0, budget - 1)}…`;
  return out;
}

/**
 * 世界暗流（<= 200 字）：只放「意图与伏笔」，交由正文 LLM 视剧情节奏决定何时演出。
 */
export function buildUndercurrentsBlock(input: {
  intents?: UndercurrentIntent[];
  actions?: PendingAction[];
  offers?: OfferSummary[];
  promises?: ChatPromise[];
  round: number;
  budget?: number;
}): string {
  const budget = Math.max(80, input.budget ?? 200);
  const lines: string[] = [];

  for (const it of (input.intents || []).slice(-4)) {
    const tag = it.staged ? "[候场] " : "";
    lines.push(`· ${tag}${it.actor}：${cleanLine(it.note, 56)}`);
  }

  for (const act of (input.actions || []).filter((a) => a.status === "waiting" && a.kind === "travel").slice(-3)) {
    lines.push(`· ${act.actor}正在赶往${act.place || "此处"}（约第${act.dueRound}轮到）`);
  }

  for (const ofr of (input.offers || []).filter((o) => !o.status || o.status === "pending").slice(-3)) {
    const msg = ofr.dir === "give"
      ? `${ofr.npc}有意把「${ofr.item}」送给你`
      : `${ofr.npc}想要你的「${ofr.item}」`;
    lines.push(`· ${msg}${ofr.note ? `（${cleanLine(ofr.note, 24)}）` : ""}`);
  }

  for (const p of (input.promises || []).filter((x) => x.status === "due" || (x.status === "open" && x.dueRound - input.round <= 1)).slice(-2)) {
    lines.push(`· 约定临期：${p.by}应下「${cleanLine(p.what, 36)}」`);
  }

  if (!lines.length) return "";
  let out = lines.join("\n");
  if (out.length > budget) out = `${out.slice(0, budget - 1)}…`;
  return out;
}
