/**
 * 聊天视图与聊天记忆 —— 「聊天记录能看」「聊出来的事要当个事记住」
 *
 * 用户原话（2026-11-17）：
 *   「聊天记录是可以看的呀」「还有人物要记得聊天记录，聊出来的事情当个事记住」
 *   「打开其聊天界面，头像+聊天信息」「整体希望做成一个我们的聊天系统平台，微信一样的」
 *   「到别人界面看到信息是他的聊天记录」
 *
 * 这一层不生成正文、不调模型，只做三件事：
 *   ① 把会话账本整理成**会话列表视图**（头像/最后一条/未读/能不能发）；
 *   ② 把一段谈完的会话，压成**一句能被记住的事**（写进记忆，也能进世界事实）；
 *   ③ 判断哪些会话玩家还没读（未读点）。
 */

import type { RemoteThread } from "./world-inbox";

/**
 * 合并后的会话：**跟一个人只有一条聊天**（微信就是这样）。
 *
 * 为什么必须合并：每次「话题谈完」都会新开一条 thread，若按 thread 列出来，
 * 同一个人的 5 段历史会变成列表里的 5 行（真机实测，读起来像刷屏）。
 * 这里把同一对象的线程并成一条时间线，`id` 取最近那条（发消息复用它）。
 */
export interface MergedChat {
  id: string;
  kind: "dm" | "group";
  title: string;
  partner?: string;
  members: string[];
  /** 全部历史消息，按轮次升序 */
  messages: RemoteThread["messages"];
  lastRound: number;
  status: RemoteThread["status"];
  resolved: boolean;
  resolution?: RemoteThread["resolution"];
  silenceReason?: string;
  topic: string;
  intent: string;
  /** 有几段（谈完一次算一段）——给"往下翻还有"留个底 */
  segments: number;
}

/** 按「跟谁」合并：私聊按对方名，群聊按群名。 */
export function mergeChats(threads: RemoteThread[], me: string): MergedChat[] {
  const buckets = new Map<string, RemoteThread[]>();
  for (const t of threads || []) {
    const key = `${t.kind}:${t.with}`;
    const list = buckets.get(key) || [];
    list.push(t);
    buckets.set(key, list);
  }

  const out: MergedChat[] = [];
  for (const [key, list] of buckets) {
    // 最新的一段决定「现在是什么状态、能不能接着发」
    const sorted = [...list].sort(
      (a, b) => ((a.lastRound ?? 0) - (b.lastRound ?? 0)) || (a.id < b.id ? -1 : 1)
    );
    const latest = sorted[sorted.length - 1];
    // 消息全量合并：同一个人的历史**一句都不能丢**（这是"聊天记录可以看"的底线）
    const messages = sorted
      .flatMap((t) => (t.messages || []).map((m, i) => ({ m, seg: t.openedRound ?? 0, i })))
      .sort((x, y) => (x.m.round - y.m.round) || (x.seg - y.seg) || (x.i - y.i))
      .map((x) => x.m);

    const members = Array.from(new Set(sorted.flatMap((t) => t.members || [])));
    out.push({
      id: latest.id,
      kind: latest.kind,
      title: latest.with,
      ...(latest.kind === "dm" ? { partner: latest.with } : {}),
      members,
      messages,
      lastRound: latest.lastRound || 0,
      status: latest.status,
      resolved: !!latest.resolved,
      ...(latest.resolution ? { resolution: latest.resolution } : {}),
      ...(latest.silenceReason ? { silenceReason: latest.silenceReason } : {}),
      topic: latest.topic || "",
      intent: latest.intent || "chat",
      segments: sorted.length,
    });
    void key;
  }

  // 最近的排前面
  return out.sort((a, b) => (b.lastRound - a.lastRound) || (a.title < b.title ? -1 : 1));
}

/** 会话列表里一行 */
export interface ChatSessionView {
  id: string;
  kind: "dm" | "group";
  /** 列表上显示的标题：私聊=对方名字；群聊=群名 */
  title: string;
  /** 私聊时的对方（用来取头像） */
  partner?: string;
  members: string[];
  lastText: string;
  lastRound: number;
  /** 未读条数（对方说的、我还没看的） */
  unread: number;
  status: RemoteThread["status"];
  resolved: boolean;
  /** 这一句是不是在等他 */
  waiting: boolean;
  /** 能不能继续发（话题结束就不能） */
  canSend: boolean;
  topic: string;
  /** 合并了几段历史 */
  segments: number;
}

export interface BuildChatListInput {
  threads: RemoteThread[];
  /** 玩家自己 */
  me: string;
  /** 每个会话读到第几轮（未读判定） */
  lastRead?: Record<string, number>;
}

/**
 * 会话列表：**只列跟我有关的**，且**一个人一行**。
 *
 * 「到别人界面看到信息是他的聊天记录」——别人之间的会话不进我的列表，
 * 但它们仍在账本里（存档不丢），只是不冒充「我的聊天」。
 */
export function buildChatList(input: BuildChatListInput): ChatSessionView[] {
  const me = (input.me || "").trim();
  const lastRead = input.lastRead || {};
  const out: ChatSessionView[] = [];

  for (const c of mergeChats(input.threads, me)) {
    // 「跟我有关」不能只看 members：私聊线程的 members 早期只存了对方。
    // 「我发过」的判据按 kind 分开——
    //   私聊：老存档玩家消息 from 可能是「你」，by=player 是唯一可靠标记，保留宽松；
    //   群聊：必须认 from===me。若认 by=player，别人之间的群里只要有过玩家一句，
    //        就会漏进我的会话列表——这是信息差泄漏，不是便利。
    const said = c.messages.some((m) => m.from === me || (c.kind === "dm" && m.by === "player"));
    const mine = c.kind === "dm"
      ? (c.title === me || c.members.includes(me) || said)
      : (c.members.includes(me) || said);
    if (!mine) continue;

    const last = c.messages[c.messages.length - 1];
    // 未读：对方说的、且在我读过的轮次之后（按人合并后，读一次整条都算读了）
    const since = lastRead[c.id] ?? 0;
    const unread = c.messages.filter((m) => m.by !== "player" && m.round > since).length;

    out.push({
      id: c.id,
      kind: c.kind,
      title: c.title,
      ...(c.kind === "dm" ? { partner: c.partner } : {}),
      members: c.members,
      lastText: last?.text || "（还没有话）",
      lastRound: c.lastRound,
      unread,
      status: c.status,
      resolved: c.resolved,
      waiting: c.status === "awaiting",
      topic: c.topic,
      // 2026-11-17 深夜：聊天不锁窗。谈完了可以接着聊下一件——
      // 用户原话「本身就是一个聊天，微信的……你这里直接没了」。
      canSend: true,
      segments: c.segments,
    });
  }

  // mergeChats 已按最近轮次排过；同轮按标题稳定排序
  return out.sort((a, b) => (b.lastRound - a.lastRound) || (a.title < b.title ? -1 : 1));
}

/** 一条记忆：谁记住了什么事 */
export interface ChatMemo {
  id: string;
  /** 记住这件事的人（NPC 名；玩家自己的记忆不入库，正文就是他的记忆） */
  npc: string;
  threadId: string;
  round: number;
  /** 一句话陈述 */
  fact: string;
  /** 重量：notable 会进世界事实与提示词，minor 只在人物卡的"记忆"里 */
  weight: "minor" | "notable";
}

const HEAVY_INTENTS = new Set(["ally", "scheme", "meet"]);

/**
 * 把一段会话压成一句**能被记住的事**。
 *
 * 判据只有三条，都可证伪：
 *   ① 没谈完（没 resolved）就没有结论，只记「谈过」——不能编结局；
 *   ② 重量由 intent 定：结盟/图谋/约见谈成了算 notable，闲话算 minor；
 *   ③ 谁都记：**双方各记一条**——他知道，我也知道，这才叫"两个人谈过"。
 */
export function threadToMemos(thread: RemoteThread, me: string): ChatMemo[] {
  const others = (thread.members || []).filter((n) => n && n !== me);
  const speakers = thread.kind === "group"
    ? Array.from(new Set(thread.messages.filter((m) => m.from !== me).map((m) => m.from))).filter(Boolean)
    : others.length ? others : [thread.with];

  const closing = [...thread.messages].reverse().find((m) => m.closing);
  const verdict = !thread.resolved
    ? "话没说完"
    : thread.resolution === "agreed"
      ? "谈成了"
      : thread.resolution === "refused"
        ? "没谈成"
        : "说清了";
  const topic = thread.topic || "那件事";
  const tail = closing?.text ? `；末了一句：${closing.text}` : "";
  const fact = `与${me || "你"}谈过「${topic}」，${verdict}${tail}`;

  const weight: ChatMemo["weight"] =
    thread.resolved && HEAVY_INTENTS.has(thread.intent) ? "notable" : "minor";

  return speakers.map((npc) => ({
    id: `memo-${thread.id}-${npc}`,
    npc,
    threadId: thread.id,
    round: thread.lastRound || 0,
    fact: fact.slice(0, 160),
    weight,
  }));
}

/** 只保留最新的 N 条，按人分组（人物卡"他记得你说过什么"要按人读）。 */
export function groupMemosByNpc(memos: ChatMemo[], capPerNpc = 6): Record<string, ChatMemo[]> {
  const out: Record<string, ChatMemo[]> = {};
  for (const m of memos || []) {
    const list = out[m.npc] || (out[m.npc] = []);
    list.push(m);
  }
  for (const k of Object.keys(out)) {
    out[k] = out[k].sort((a, b) => b.round - a.round).slice(0, capPerNpc);
  }
  return out;
}

/**
 * 从单次实时聊天的 <<DELTA>> 抽取一条结论账（ChatMemo）。
 * 只有真发生了 promise / share / toward≠0 之一才记，避免闲聊刷屏。
 */
export function memoFromDelta(input: {
  speaker: string;
  viewer: string;
  round: number;
  threadId?: string;
  delta: Record<string, unknown> | null;
  toward?: number;
}): ChatMemo | null {
  const speaker = String(input.speaker || "").trim().slice(0, 40);
  const viewer = String(input.viewer || "你").trim().slice(0, 20);
  const d = input.delta;
  if (!speaker || !d) return null;

  const round = Math.max(0, Math.trunc(input.round) || 0);
  const p = d.promise && typeof d.promise === "object" && !Array.isArray(d.promise)
    ? (d.promise as Record<string, unknown>)
    : null;
  const pWhat = p ? String(p.what ?? "").trim().slice(0, 40) : "";

  const s = d.share && typeof d.share === "object" && !Array.isArray(d.share)
    ? (d.share as Record<string, unknown>)
    : null;
  const sLine = s ? String(s.line ?? "").trim().slice(0, 60) : "";
  const sNotable = s?.weight === "notable";

  const rawToward = typeof input.toward === "number" ? input.toward : Number(d.toward);
  const toward = Number.isFinite(rawToward) ? Math.trunc(rawToward) : 0;

  if (!pWhat && !sLine && toward === 0) return null;

  const parts: string[] = [];
  if (pWhat) parts.push(`应下「${pWhat}」`);
  if (sLine) parts.push(`讲起「${sLine}」`);
  if (toward !== 0) {
    parts.push(toward <= -5 ? "闹翻" : toward >= 5 ? "深谈投契" : `态度${toward > 0 ? `+${toward}` : toward}`);
  }

  const fact = `与${viewer}谈话：${parts.join("；")}`.slice(0, 160);
  const weight: ChatMemo["weight"] =
    pWhat || sNotable || Math.abs(toward) >= 5 ? "notable" : "minor";

  return {
    id: `memo-delta-${(input.threadId || "dm").slice(0, 40)}-${speaker}-${round}`,
    npc: speaker,
    threadId: (input.threadId || "").slice(0, 60),
    round,
    fact,
    weight,
  };
}

/** 记忆合并：同 id 覆盖，按轮次保留最近的 cap 条（存档只涨不炸）。 */
export function mergeMemos(old: ChatMemo[], incoming: ChatMemo[], cap = 60): ChatMemo[] {
  const map = new Map<string, ChatMemo>();
  for (const m of [...old, ...incoming]) if (m?.id) map.set(m.id, m);
  return Array.from(map.values()).sort((a, b) => a.round - b.round).slice(-cap);
}

/** 读档容错。 */
export function normalizeMemos(raw: unknown): ChatMemo[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatMemo[] = [];
  for (const x of raw.slice(-60)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    if (typeof o.npc !== "string" || !o.npc.trim()) continue;
    if (typeof o.fact !== "string" || !o.fact.trim()) continue;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id.slice(0, 80) : `memo-${o.npc}-${o.round || 0}`,
      npc: o.npc.trim().slice(0, 40),
      threadId: typeof o.threadId === "string" ? o.threadId.slice(0, 60) : "",
      round: Number.isFinite(Number(o.round)) ? Number(o.round) : 0,
      fact: o.fact.slice(0, 160),
      weight: o.weight === "notable" ? "notable" : "minor",
    });
  }
  return out;
}

/**
 * 从记忆里挑出「该进正文/世界事实」的那几条。
 *
 * 只挑 notable：闲话不该污染世界大事；但**人物卡里都留着**（他知道自己聊过什么）。
 */
export function notableMemos(memos: ChatMemo[], cap = 6): ChatMemo[] {
  return (memos || []).filter((m) => m.weight === "notable").slice(-cap);
}

/**
 * 群里这一句，谁来回。（2026-11-21 P0-a 群聊真能用）
 *
 * 微信判据，不是"群里每个人排队回一遍"：
 *   ① 玩家自己永远不回自己；
 *   ② 被 @ 到的优先（最多 2 个）——点名了就该应；
 *   ③ 没人被 @ 就按 seed 确定性挑最多 2 个——群里不会人人接话，
 *      且确定性保证同一句同一个群每次都一样（可回放、不随机）；
 *   ④ 候选由调用方给（只含"已通传音且在群里"的人），这里不猜关系。
 */
export function pickGroupResponders(input: {
  candidates: string[];
  me: string;
  text: string;
  seed: number;
  max?: number;
}): string[] {
  const cap = Math.max(1, Math.min(3, input.max ?? 2));
  const pool = Array.from(new Set((input.candidates || []).filter((n) => n && n !== input.me)));
  if (!pool.length) return [];
  const mentioned = pool.filter((n) => input.text.includes(n));
  if (mentioned.length) return mentioned.slice(0, cap);
  // 确定性轮转：seed + 文本长度当起点，按名字字典序取，保证同一句同一结果
  const start = Math.abs(Math.trunc(input.seed) + input.text.length) % pool.length;
  const sorted = [...pool].sort((a, b) => (a < b ? -1 : 1));
  const out: string[] = [];
  for (let i = 0; i < cap; i++) out.push(sorted[(start + i) % sorted.length]);
  return Array.from(new Set(out));
}
