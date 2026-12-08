/**
 * /api/game/world/thread —— 聊天系统（传音 / 群聊）的唯一入口
 *
 * 用户定调（2026-11-17，三稿合并）：
 *   「可以发给任何人，前提是二人互加聊天传音」
 *   「人与人需要加上传音符聊天才能互相聊天，npc 也是，需要主动提出交互」
 *   「聊天记录是可以看的」「人物要记得聊天记录，聊出来的事情当个事记住」
 *   「整体做成一个我们的聊天系统平台，微信一样的」
 *
 * 所以这里不只是"发消息"，而是一整套：
 *   GET      会话列表 + 待处理申请 + 联系人 + 某个人的完整记录
 *   request  递名帖（NPC 主动找人也是走这条）
 *   respond  应 / 不应（只有被申请那一方能应）
 *   send     发一句话（**必须先通**，否则 409 说清原因）
 *   advance  推进一步：一次把这件事说完
 *   skip     不回（合法）
 *   read     标记已读（未读点的唯一依据）
 *
 * 硬约束：
 *   ① 没互加不能发 —— 单向递帖 ≠ 通了；
 *   ② 一次谈完，不拖回合；
 *   ③ 谈完就落一条记忆（双方各记一条），notable 进世界事实；
 *   ④ 玩家可以不回，NPC 也可以不回（有图谋/险境）。
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyError } from "@/lib/api-error";
import { parseExtensions, serializeExtensions, mergeExtensions } from "@/core/game/session-extensions";
import { normalizePlaces } from "@/core/game/place-ledger";
import { resolveSkin } from "@/core/game/world-simulation";
import {
  advanceThreads, appendNpcReply, describeThread, inboundThread, normalizePendingInbound, normalizeThreads,
  openThread, pushOutgoing, skipReply, speakingAvailability,
  type PendingInboundMsg, type RemoteThread, type ThreadIntent,
} from "@/core/game/world-inbox";
import {
  canChat, incomingRequests, acceptedPartners, otherSide, requestGuard, requestLink,
  recordAcquaintResult, respondLink, ticketFor, type ContactLink,
} from "@/core/game/world-contacts";
import { appendEvent, normalizeNpcEvents, type NpcEvent } from "@/core/game/world-memory";
import { normalizeOffers, offersWith } from "@/core/game/world-offer";
import { completeText } from "@/core/llm/client";
import { buildChatList, mergeMemos, threadToMemos, type ChatMemo } from "@/core/game/world-chat";
import {
  deriveAgendas, isInboundToPlayer, normalizeBudget, planAgentRound,
  type NpcAgenda,
} from "@/core/game/world-agents";
import { normalizeActions, pendingOnly, planAction, type PendingAction } from "@/core/game/world-actions";
import { appendEvents, normalizeWorldEvents, type WorldEvent } from "@/core/game/world-events";
import { markFromScheme, normalizeMarks, type WorldMark } from "@/core/game/npc-marks";
import { decideLink } from "@/core/game/world-drive";
import { activeMood, normalizeMoods } from "@/core/game/chat-delta";
import {
  describePromise, normalizePromises, promisesWith, type ChatPromise,
} from "@/core/game/world-promise";
import {
  heardBy, normalizeHeard, type HeardEntry,
} from "@/core/game/world-heard";
import { loadScene } from "@/lib/game-scene";

function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const INTENTS: ThreadIntent[] = ["ask", "ally", "warn", "meet", "gift", "scheme", "chat"];

type Body = {
  sessionId?: string;
  action?: "request" | "respond" | "acquaint" | "open_inbound" | "send" | "advance" | "skip" | "read" | "budget";
  kind?: "dm" | "group";
  with?: string;
  members?: string[];
  text?: string;
  topic?: string;
  intent?: ThreadIntent;
  threadId?: string;
  accept?: boolean;
  reason?: string;
  budget?: { perNpcPerRound?: number; globalPerRound?: number; perKindPerRound?: number };
};

async function loadSession(sessionId: string) {
  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, sagaId: true, currentRound: true, extensions: true,
      states: { orderBy: { round: "desc" }, take: 1, select: { entities: true } },
    },
  });
  if (!session) return null;

  const ext = parseExtensions(session.extensions);
  const places = normalizePlaces(ext.places);
  const entities = (session.states[0]?.entities as unknown as Array<{ name?: string; type?: string; kind?: string }>) || [];
  const names = new Set<string>();
  for (const e of entities) {
    const type = e?.type || e?.kind || "";
    if (e?.name && (type === "character" || type === "person" || type === "player")) names.add(e.name);
  }

  const saga = session.sagaId
    ? await prisma.gameSaga.findUnique({
        where: { id: session.sagaId },
        select: { characterSheets: true, playAsName: true, relations: true },
      })
    : null;
  const sheets = (saga?.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets))
    ? (saga.characterSheets as Record<string, unknown>)
    : {};
  for (const key of Object.keys(sheets)) if (key) names.add(key);

  let player = saga?.playAsName || "";
  let present: string[] = [];
  // 人名池的权威来源是场景层：在场 + 认识但不在场 + 地图上的人。
  // 只查实体表会在「开局 entities 为空」时全军覆没（真机踩过）。
  try {
    const { scene, map, playerName } = await loadScene(sessionId);
    present = (scene.present || []).filter(Boolean);
    for (const n of present) if (n) names.add(n);
    for (const n of scene.knownElsewhere || []) if (n) names.add(n);
    for (const cell of map?.cells || []) for (const p of cell?.people || []) if (p?.name) names.add(p.name);
    for (const p of map?.unplaced || []) if (p?.name) names.add(p.name);
    if (playerName) player = playerName;
  } catch {
    /* 场景层拿不到就退回实体表的结果 */
  }

  // 玩家对某人的好感（saga.relations 键是人名）：NPC 决定「应不应你的帖」要用它
  const relRaw = (saga?.relations && typeof saga.relations === "object" && !Array.isArray(saga.relations))
    ? (saga.relations as Record<string, { level?: number }>)
    : {};
  const relations: Record<string, number> = {};
  for (const [k, v] of Object.entries(relRaw)) {
    const n = Number(v?.level);
    if (k && Number.isFinite(n)) relations[k] = n;
  }

  return { session, ext, places, known: Array.from(names), present, player, relations, sheets };
}

export async function GET(req: NextRequest) {
  try {
    const sessionId = (req.nextUrl.searchParams.get("sessionId") || "").trim();
    const with_ = (req.nextUrl.searchParams.get("with") || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const loaded = await loadSession(sessionId);
    if (!loaded) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    const ext = loaded.ext;
    const skin = resolveSkin(undefined);
    const round = loaded.session.currentRound || 0;
    const me = loaded.player || "你";
    const threads = normalizeThreads(ext.threads);
    const links = (ext.links || []) as ContactLink[];
    const memos = (ext.chatMemos || []) as ChatMemo[];
    const read = (ext.chatRead || {}) as Record<string, number>;
    const budget = normalizeBudget(ext.agentBudget);
    const agendas = (ext.agendas || []) as NpcAgenda[];
    const plan = planAgentRound({ agendas, round, budget });

    // 会话列表：只列跟我有关的（别人之间的会话不进我的列表，但存档里仍在）
    const sessions = buildChatList({ threads, me, lastRead: read });
    // 指定某个人时，把他的完整记录一并给（聊天界面要能翻历史）
    const detail = with_
      ? threads
          .filter((t) => t.with === with_ && (t.members || []).includes(me))
          .sort((a, b) => (b.lastRound - a.lastRound) || (a.id < b.id ? -1 : 1))
      : [];

    // P1：聊天页要看得见"他此刻什么心情 / 应下过什么 / 跟你提过谁"。
    // 这三样都是引擎态（不在人物卡里），所以只能从这里出。
    const moodList = normalizeMoods(ext.moods);
    const promiseList = normalizePromises(ext.promises as ChatPromise[] | undefined);
    const heardList = normalizeHeard(ext.heard as HeardEntry[] | undefined);

    return NextResponse.json({
      ok: true,
      round,
      me,
      known: loaded.known,
      present: loaded.present,
      cooldowns: Object.fromEntries(
        links
          .filter((l) => l.status === "refused" && l.cooldownUntil && l.cooldownUntil > round && (l.a === me || l.b === me))
          .map((l) => [otherSide(l, me), l.cooldownUntil as number])
      ),
      labels: {
        dm: skin.privateLabel,
        group: skin.groupLabel,
        ticket: ticketFor(),
        incoming: skin.incomingHint,
      },
      budget,
      sessions,
      detail: detail.map((t) => ({ ...t, summary: describeThread(t, skin.privateLabel, skin.groupLabel) })),
      contacts: acceptedPartners(links, me),
      incoming: incomingRequests(links, me).map((l) => ({
        id: l.id, from: otherSide(l, me), round: l.round, ticket: l.ticket,
      })),
      outgoing: links
        .filter((l) => l.status === "pending" && l.requestedBy === me)
        .map((l) => ({ id: l.id, to: otherSide(l, me), round: l.round })),
      memos: memos.slice(-20),
      // 他此刻的心情（过期自动消失，不会挂着十轮前的气）
      mood: with_ ? activeMood(moodList, with_, round) : "",
      // 你俩之间还没了的事（应下的、到期的、没做到的都在里面，附一句人话）
      promises: with_
        ? promisesWith(promiseList, me, with_, 8).map((p) => ({
            id: p.id, by: p.by, what: p.what, dueRound: p.dueRound, status: p.status,
            assumedDue: !!p.assumedDue, line: describePromise(p),
          }))
        : [],
      // 他跟你提过的人（他吹过谁，日后你问起他能答；够格的会自己进人物名录）
      heard: with_ ? heardBy(heardList, with_, 6) : [],
      acting: pendingOnly(normalizeActions(ext.actions), 8).map((a) => ({
        id: a.id, actor: a.actor, note: a.note, dueRound: a.dueRound,
      })),
      held: plan.hold.length,
      pendingFrom: Array.from(
        new Set(normalizePendingInbound(ext.pendingInbound).filter((x) => !x.delivered).map((x) => x.from))
      ),
    });
  } catch (e) {
    const { error, status } = classifyError(e);
    return NextResponse.json({ ok: false, error }, { status });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Body;
    const sessionId = (body.sessionId || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const loaded = await loadSession(sessionId);
    if (!loaded) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    const ext = loaded.ext;
    const me = loaded.player || "你";
    const round = loaded.session.currentRound || 0;
    const seed = stableSeed(loaded.session.id);
    const skin = resolveSkin(undefined);
    const action = body.action || "send";

    let threads = normalizeThreads(ext.threads);
    let links = (ext.links || []) as ContactLink[];
    let memos = (ext.chatMemos || []) as ChatMemo[];
    let agendas = (ext.agendas || []) as NpcAgenda[];
    let budget = normalizeBudget(ext.agentBudget);
    const read = { ...(ext.chatRead || {}) } as Record<string, number>;

    const persist = async (next: {
      threads?: RemoteThread[]; links?: ContactLink[]; memos?: ChatMemo[];
      agendas?: NpcAgenda[]; budget?: typeof budget; read?: Record<string, number>;
      npcEvents?: NpcEvent[];
      pendingInbound?: PendingInboundMsg[];
      worldEvents?: WorldEvent[];
      /** NPC 图谋兑现后落到世界上的标记（通缉/禁入/挂账） */
      worldMarks?: WorldMark[];
      /** NPC 起的跨轮动作（要命/送礼…）：和玩家共用同一张 PendingAction 表 */
      actions?: PendingAction[];
    }) => {
      // 写前重读：请求开始时那份 ext 在这段时间里可能已被正文推进改过。
      // 只覆盖本次真的改了的键，其余（worldEvents/sim/attempts…）交给最新快照保住。
      const fresh = await prisma.gameSession.findUnique({
        where: { id: sessionId }, select: { extensions: true },
      });
      const merged = mergeExtensions(fresh?.extensions ?? ext, {
        ...(next.threads ? { threads: next.threads } : {}),
        ...(next.links ? { links: next.links } : {}),
        ...(next.memos ? { chatMemos: next.memos } : {}),
        ...(next.agendas ? { agendas: next.agendas } : {}),
        ...(next.budget ? { agentBudget: next.budget } : {}),
        ...(next.read ? { chatRead: next.read } : {}),
        ...(next.worldEvents ? { worldEvents: next.worldEvents } : {}),
        ...(next.npcEvents ? { npcEvents: next.npcEvents } : {}),
        ...(next.pendingInbound ? { pendingInbound: next.pendingInbound } : {}),
        ...(next.worldMarks ? { worldMarks: next.worldMarks } : {}),
        ...(next.actions ? { actions: next.actions } : {}),
      });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: merged as any } });
    };

    const wrap = (t: RemoteThread) => ({ ...t, summary: describeThread(t, skin.privateLabel, skin.groupLabel) });

    // ── 递名帖 ────────────────────────────────────────────────────────────
    if (action === "request") {
      const to = String(body.with || "").trim();
      if (!to) return NextResponse.json({ ok: false, error: "要指定递给谁" }, { status: 400 });
      if (to === me) return NextResponse.json({ ok: false, error: "不用给自己递名帖" }, { status: 400 });
      if (!loaded.known.includes(to)) {
        return NextResponse.json(
          { ok: false, error: `你还不知道怎么找到${to}——先在世界里见过他` },
          { status: 409 }
        );
      }
      // 门与写入分开：`requestGuard` 管「能不能递」（含销毁后的冷期），
      // `requestLink` 只管「怎么记」。两处合一才会出现"刚被断就能立刻再递"的漏洞。
      const guard = requestGuard(links, { from: me, to, round });
      if (!guard.allowed) return NextResponse.json({ ok: false, error: guard.reason }, { status: 409 });
      const r = requestLink(links, { from: me, to, round });
      links = r.links;
      await persist({ links });
      return NextResponse.json({
        ok: true,
        link: r.link,
        note: r.link.status === "accepted"
          ? `你和${to}早通了。`
          : `${ticketFor()}递出去了，等${to}应下。`,
      });
    }

    // ── 结识推演（第 3 期：陌生人门禁 → 剧情+人设软判断） ─────────────────
    if (action === "acquaint") {
      const to = String(body.with || "").trim();
      const reasonInput = String(body.reason || body.text || "").trim().slice(0, 120);
      if (!to) return NextResponse.json({ ok: false, error: "要指定想结识谁" }, { status: 400 });
      if (to === me) return NextResponse.json({ ok: false, error: "不用结识自己" }, { status: 400 });
      if (!loaded.known.includes(to)) {
        return NextResponse.json({ ok: false, error: `你还不知道${to}这号人物` }, { status: 409 });
      }
      const guard = requestGuard(links, { from: me, to, round });
      if (!guard.allowed) {
        return NextResponse.json({ ok: false, error: guard.reason }, { status: 409 });
      }
      const recentRows = await prisma.gameState.findMany({
        where: { sessionId },
        orderBy: { round: "desc" },
        take: 3,
        select: { round: true, narrative: true },
      }).catch(() => []);
      const recentText = recentRows.slice().reverse().map((r) => `第${r.round}轮：${String(r.narrative || "").slice(-260)}`).join("\n");
      const sheet = (loaded.sheets?.[to] && typeof loaded.sheets[to] === "object") ? (loaded.sheets[to] as Record<string, any>) : {};
      const npcEvs = normalizeNpcEvents(ext.npcEvents)
        .filter((e) => e.knownBy.includes(to) && (e.knownBy.includes(me) || e.who.includes(me)))
        .slice(-4)
        .map((e) => e.line);
      const relLevel = loaded.relations[to] ?? 0;
      const moodNow = activeMood(normalizeMoods(ext.moods), to, round);
      const sys = [
        "你是剧情推演裁判，判断「玩家想与目标角色结识/交换传音方式」此刻是否成立、对方会不会答应。",
        "综合考量：1) 剧情里双方是否有交集或合理契机；2) 此刻情境是否合宜；3) 对方性格、好感与当前心情。",
        "只输出一个 JSON 对象：{\"accept\": true或false, \"reason\": \"一句话人话理由（<=40字）\"}，不要解释。",
      ].join("\n");
      const usr = [
        `申请人：${me}；目标：${to}${loaded.present.includes(to) ? "（当前同处一地）" : "（目前不在身边）"}`,
        `目标人设：${[sheet.role, sheet.personality].filter(Boolean).join("；") || "暂无详述"}`,
        `当前好感：${relLevel}${moodNow ? `；此刻心情：${moodNow}` : ""}`,
        `玩家结识理由：${reasonInput || "（未附额外理由，看最近剧情是否有交集）"}`,
        npcEvs.length ? `双方过往交集：\n${npcEvs.join("\n")}` : "",
        recentText ? `最近正文：\n${recentText}` : "",
      ].filter(Boolean).join("\n\n");

      let verdict = { accept: false, reason: "你们素无深交，对方暂无意深谈。" };
      try {
        const raw = await completeText(sys, usr, { temperature: 0.3, maxTokens: 180, json: true });
        const m = /\{[\s\S]*\}/.exec(String(raw || ""));
        if (m) {
          const parsed = JSON.parse(m[0]);
          verdict = {
            accept: parsed.accept === true,
            reason: String(parsed.reason || "").trim().slice(0, 60) || verdict.reason,
          };
        }
      } catch {
        verdict = { accept: loaded.present.includes(to) && relLevel >= 0, reason: loaded.present.includes(to) ? "当面寒暄后，彼此留了传音记号。" : "素昧平生，对方无从得知你的来意。" };
      }

      const rec = recordAcquaintResult(links, {
        from: me,
        to,
        accept: verdict.accept,
        round,
        cooldownRounds: 3,
        ticket: ticketFor(),
      });
      links = rec.links;
      let npcEvents = normalizeNpcEvents(ext.npcEvents);
      if (verdict.accept) {
        npcEvents = appendEvent(npcEvents, {
          line: `${me}设法结识了${to}，双方互通了传音`,
          kind: "meet",
          who: [me, to],
          knownBy: [me, to],
          round,
          weight: "notable",
          seed,
        });
      }
      await persist({ links, ...(verdict.accept ? { npcEvents } : {}) });
      return NextResponse.json({
        ok: true,
        accepted: verdict.accept,
        reason: verdict.reason,
        cooldownUntil: rec.link.cooldownUntil,
        link: rec.link,
      });
    }

    // ── 应 / 不应 ─────────────────────────────────────────────────────────
    if (action === "respond") {
      const other = String(body.with || "").trim();
      const r = respondLink(links, { by: me, other, accept: !!body.accept, round });
      if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 409 });
      links = r.links;
      const npcEvents = appendEvent(normalizeNpcEvents(ext.npcEvents), {
        line: body.accept ? `${me}应下了${other}的传音名帖` : `${me}婉拒了${other}的传音名帖`,
        kind: "meet",
        who: [me, other],
        knownBy: [me, other],
        round,
        weight: body.accept ? "notable" : "minor",
        seed,
      });
      await persist({ links, npcEvents });
      return NextResponse.json({
        ok: true,
        note: body.accept ? `应下了。往后你和${other}可以互递消息。` : `你没收${other}的名帖。`,
      });
    }

    // ── 懒生成主动消息（点开红点窗口时由 LLM 按人设现写人话） ─────────────────
    if (action === "open_inbound") {
      const target = String(body.with || "").trim();
      if (!target) return NextResponse.json({ ok: false, error: "缺少对象" }, { status: 400 });
      const inboundList = normalizePendingInbound(ext.pendingInbound);
      const pending = inboundList.find((x) => x.from === target && !x.delivered);
      if (!pending) return NextResponse.json({ ok: true, generated: false });

      const recentRows = await prisma.gameState.findMany({
        where: { sessionId },
        orderBy: { round: "desc" },
        take: 3,
        select: { round: true, narrative: true },
      }).catch(() => []);
      const recentText = recentRows.slice().reverse().map((r) => `第${r.round}轮：${String(r.narrative || "").slice(-260)}`).join("\n");
      const sheet = (loaded.sheets?.[target] && typeof loaded.sheets[target] === "object")
        ? (loaded.sheets[target] as Record<string, any>)
        : {};
      const relLevel = loaded.relations[target] ?? 0;
      const moodNow = activeMood(normalizeMoods(ext.moods), target, round);
      const sys = [
        `你在扮演「${target}」，主动给「${me}」发一条传音消息。`,
        `人设：${[sheet.role, sheet.personality, sheet.speech].filter(Boolean).join("；") || "按他在故事里的身份与脾气说话"}`,
        sheet.memory ? `你记得的事：${String(sheet.memory).slice(0, 140)}` : "",
        `当前关系好感：${relLevel}${moodNow ? `；此刻心情：${moodNow}` : ""}`,
        "要求：完全用他自己的口吻和语感直接开口说 1–2 句自然的话（共 20–70 字）。绝不要出现「听说了」「想弄明白」这类系统汇报腔。",
      ].filter(Boolean).join("\n");
      const usr = [
        `你想找他说话的由头（仅供参考，用你自己的话讲）：${pending.reason}`,
        recentText ? `最近发生的事：\n${recentText}` : "",
        "请直接输出他发出去的消息正文，不要引号、不要名字前缀。",
      ].filter(Boolean).join("\n\n");

      let textOut = "";
      try {
        const raw = await completeText(sys, usr, { temperature: 0.85, maxTokens: 160 });
        textOut = String(raw || "")
          .replace(/^[「『"']+|[」』"']+$/g, "")
          .replace(new RegExp(`^${target}[：:]\\s*`), "")
          .trim()
          .slice(0, 140);
      } catch {
        textOut = "";
      }

      const nextInbound = inboundList.map((x) => (x.id === pending.id ? { ...x, delivered: true } : x));
      if (!textOut) {
        await persist({ pendingInbound: nextInbound });
        return NextResponse.json({ ok: true, generated: false });
      }

      const existing = threads.find((t) => t.kind === "dm" && t.with === target && t.status !== "closed")
        || threads.find((t) => t.kind === "dm" && t.with === target);
      const base = existing || openThread({
        kind: "dm", with: target, from: target, members: [me, target],
        topic: textOut.slice(0, 14), intent: "chat", round, seed,
      });
      const updatedThread = appendNpcReply(base, {
        texts: [textOut],
        round,
        seed: seed + target.length,
        from: target,
      });
      threads = existing
        ? threads.map((t) => (t.id === existing.id ? updatedThread : t))
        : [...threads, updatedThread].slice(-40);
      await persist({ threads, pendingInbound: nextInbound });
      return NextResponse.json({ ok: true, generated: true, thread: wrap(updatedThread) });
    }

    // ── 已读 ─────────────────────────────────────────────────────────────
    if (action === "read") {
      const id = String(body.threadId || "").trim();
      const t = threads.find((x) => x.id === id);
      if (!t) return NextResponse.json({ ok: false, error: "没有这条会话" }, { status: 404 });
      read[id] = Math.max(read[id] || 0, t.lastRound || round);
      await persist({ read });
      return NextResponse.json({ ok: true, read });
    }

    if (action === "budget") {
      budget = normalizeBudget({ ...budget, ...(body.budget || {}) });
      await persist({ budget });
      return NextResponse.json({ ok: true, budget });
    }

    // ── 发消息 ───────────────────────────────────────────────────────────
    if (action === "send") {
      const kind: "dm" | "group" = body.kind === "group" ? "group" : "dm";
      const text = String(body.text || "").trim();
      if (!text) return NextResponse.json({ ok: false, error: "说点什么再发" }, { status: 400 });
      const who = String(body.with || "").trim();
      let groupMembers: string[] = [];

      if (kind === "dm") {
        if (!who) return NextResponse.json({ ok: false, error: "要指定发给谁" }, { status: 400 });
        // 铁律：没互加就发不出去（单向递帖 ≠ 通了）
        const gate = canChat(links, me, who);
        if (!gate.allowed) return NextResponse.json({ ok: false, error: gate.reason }, { status: 409 });
      } else {
        groupMembers = [me, ...(body.members || []).filter((m) => loaded.known.includes(m))];
        const notYet = (body.members || []).filter((m) => !canChat(links, me, m).allowed);
        if (groupMembers.length < 3) {
          return NextResponse.json({ ok: false, error: "群聊至少要有三个人" }, { status: 409 });
        }
        if (notYet.length) {
          return NextResponse.json(
            { ok: false, error: `群里还有没互加的人：${notYet.join("、")}。先递名帖` },
            { status: 409 }
          );
        }
      }

      const intent: ThreadIntent = INTENTS.includes(body.intent as ThreadIntent)
        ? (body.intent as ThreadIntent)
        : undefined as unknown as ThreadIntent;

      const existing = threads.find((t) => t.kind === kind && t.with === who && t.status !== "closed");
      const base = existing || openThread({
        kind,
        with: kind === "group" ? (who || "临时群") : who,
        from: me,
        ...(kind === "group" ? { members: groupMembers } : {}),
        // 话题取主干：整句塞进去，他的回话会变成「你问……。我知道一些」这种复读
        topic: String(body.topic || text.split(/[，,。！？!?；;：:]/)[0] || text).slice(0, 14),
        intent: intent || "chat",
        round,
        seed,
      });
      const nextThread = pushOutgoing(base, { text, round, from: me, seed, intent });
      threads = existing
        ? threads.map((t) => (t.id === existing.id ? nextThread : t))
        : [...threads, nextThread].slice(-40);
      await persist({ threads });

      return NextResponse.json({
        ok: true,
        thread: wrap(nextThread),
        waiting: "话递过去了。他这一轮还没接——等到下一次往来才会回。",
      });
    }

    // ── 不回（合法） ──────────────────────────────────────────────────────
    if (action === "skip") {
      const id = String(body.threadId || "").trim();
      const target = threads.find((t) => t.id === id) || threads.find((t) => t.with === String(body.with || "").trim());
      if (!target) return NextResponse.json({ ok: false, error: "没有这条会话" }, { status: 404 });
      const nextThread = skipReply(target, round);
      threads = threads.map((t) => (t.id === target.id ? nextThread : t));
      await persist({ threads });
      return NextResponse.json({
        ok: true,
        thread: wrap(nextThread),
        note: nextThread.status === "closed" ? "这事就搁下了。" : "先不理他。他还等着。",
      });
    }

    // ── 推进一步：一次谈完 ────────────────────────────────────────────────
    const selfRound = Math.max(round, ...threads.map((t) => t.replyDueRound || 0), 0);
    const agendaOf = (npc: string) => agendas.find((a) => a.npc === npc && a.status !== "dropped");
    const available = speakingAvailability({ agendaOf });

    // NPC 主动：先看要不要递名帖（没通就不能直接发消息，这是用户点名的规矩）
    const derived = deriveAgendas({
      people: loaded.known.filter((n) => n !== me),
      places: [loaded.places.current, ...loaded.places.known].filter(Boolean),
      round: selfRound + 1,
      seed,
      playerName: me,
    });
    const mergedAgendas = [...agendas.filter((a) => a.status === "intent"), ...derived];
    const plan = planAgentRound({ agendas: mergedAgendas, round: selfRound + 1, budget });
    agendas = [...mergedAgendas.filter((a) => !plan.act.some((x) => x.id === a.id)), ...plan.act];

    // 玩家递出去的名帖：轮到对方处置——不能永远悬着。
    // 判据收敛到 `decideLink`（亲缘必应 / 结怨不应 / 图谋在身不应 / 其余应），
    // 早先这里写的是「身上有图谋就拖」，既是重复实现，也和社交面板判得不一样。
    const responded: Array<{ npc: string; accept: boolean; reason: string }> = [];
    for (const l of links.filter((x) => x.status === "pending" && x.requestedBy === me)) {
      const other = otherSide(l, me);
      const verdict = decideLink({
        npc: other,
        from: me,
        links,
        relation: loaded.relations?.[other] ?? 0,
        motive: agendaOf(other)?.kind === "scheme" ? "appetite" : undefined,
        round: selfRound + 1,
      });
      const r = respondLink(links, { by: other, other: me, accept: verdict.accept, round: selfRound + 1 });
      if (r.ok) {
        links = r.links;
        responded.push({ npc: other, accept: verdict.accept, reason: verdict.reason });
      }
    }

    const requested: string[] = [];
    /**
     * 图谋兑现（2026-11-27）：`scheme` 不再"标记 done 就没了"。
     *
     * 它落到世界上——赏格 / 禁入 / 挂账——但**不通知玩家**：
     * 不弹提示、不进正文、不发消息。玩家只有在走到那个地方、
     * 看见告示墙围了人，才可能察觉（提示层见 npc-marks 的 describeMarkHint）。
     */
    let worldMarks = normalizeMarks(ext.worldMarks);
    const freshMarks: WorldMark[] = [];
    /**
     * NPC 的「要命」——和玩家「一刀捅了他」走**同一条 PendingAction 结算**，
     * 只是没有正文、没人告诉玩家。玩家可能二十回合后才知道，也可能永远不知道。
     *
     * 目标只允许是别的 NPC：玩家自己的死要走另一套（战力/结局），这里不碰。
     */
    let npcActions = normalizeActions(ext.actions);
    for (const a of plan.act) {
      if (a.kind === "kill" && a.target && a.target !== me) {
        const planned = planAction({
          actor: a.npc,
          kind: "kill",
          target: a.target,
          place: a.place || loaded.places.current || "",
          round: selfRound + 1,
          seed,
          requireRounds: 2,
          riskDelta: 10,
        });
        npcActions = [...npcActions, planned];
        continue;
      }
      if (a.kind === "scheme") {
        const mk = markFromScheme({
          agenda: a,
          playerName: me,
          round: selfRound + 1,
          existing: worldMarks,
          places: [loaded.places.current, ...loaded.places.known].filter(Boolean),
        });
        if (mk) {
          worldMarks = [...worldMarks, mk].slice(-12);
          freshMarks.push(mk);
        }
        continue;
      }
      if (!isInboundToPlayer(a, me)) continue;
      const gate = canChat(links, me, a.npc);
      if (!gate.allowed && !gate.link) {
        // 还没递过：他先递名帖（NPC 主动提出交互）
        const r = requestLink(links, { from: a.npc, to: me, round: selfRound + 1 });
        links = r.links;
        requested.push(a.npc);
        continue;
      }
      if (!gate.allowed) continue; // 递过了在等 / 被拒了：不再骚扰
      const dup = threads.some((t) => t.status !== "closed" && t.with === a.npc);
      if (dup) continue;
      threads = [...threads, inboundThread(a, { round: selfRound + 1, seed, playerName: me })].slice(-40);
    }

    const advanced = advanceThreads(threads, {
      round: selfRound,
      seed,
      playerName: me,
      agendaOf,
      available,
      maxThreadsPerRound: 2,
    });
    threads = advanced.threads;

    // 谈完的会话 → 落一条记忆（双方各一条），notable 进世界事实
    const freshMemos: ChatMemo[] = [];
    for (const t of threads) {
      if (!t.resolved) continue;
      if (t.lastRound !== selfRound) continue; // 只记这一轮刚谈完的
      freshMemos.push(...threadToMemos(t, me));
    }
    if (freshMemos.length) memos = mergeMemos(memos, freshMemos);

    const notable = freshMemos.filter((m) => m.weight === "notable");
    let worldEvents = normalizeWorldEvents(ext.worldEvents);
    if (notable.length) {
      const incoming: WorldEvent[] = notable.map((m) => ({
        id: `chat-${m.id}`,
        tick: 0,
        round: m.round,
        scope: "local" as const,
        place: "",
        text: m.fact,
        importance: "notable" as const,
        knownBy: [m.npc, me],
        source: `chat:${m.threadId}`,
      }));
      worldEvents = appendEvents(worldEvents, incoming);
    }

    // 图谋兑现的事实也上簿（但 knownBy 为空：**没人告诉玩家**）。
    // 他走进那个地方、或有人恰好在那儿，才可能听说——这就是信息差本身。
    if (freshMarks.length) {
      worldEvents = appendEvents(
        worldEvents,
        freshMarks.map((m) => ({
          id: `mark-${m.id}`,
          tick: 0,
          round: selfRound + 1,
          scope: "local" as const,
          place: m.place,
          text: m.text,
          importance: "notable" as const,
          knownBy: [] as string[],
          source: `scheme:${m.by}`,
        }))
      );
    }

    await persist({ threads, links, memos, agendas, worldEvents, worldMarks, actions: npcActions });

    return NextResponse.json({
      ok: true,
      round: selfRound,
      threads: threads.map(wrap),
      fresh: advanced.fresh,
      closed: advanced.closed,
      silences: advanced.silences,
      memos: freshMemos,
      // 他主动递了名帖：界面要能弹出来让人应
      requested,
      // 他应了我递出去的名帖（或拖着没应）
      responded,
      acted: plan.act.map((a) => a.id),
      held: plan.hold.length,
    });
  } catch (e) {
    const { error, status } = classifyError(e);
    return NextResponse.json({ ok: false, error }, { status });
  }
}
