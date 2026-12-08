/**
 * /api/game/world/social —— 社会交互的唯一入口（玩家侧）
 *
 * 用户定调（2026-11-17 夜）：
 *   「所有角色（含 NPC 与 NPC、NPC 与玩家）均通过同一交互页面和交互函数进行操作，
 *     交互内容包括战斗、切磋、添加好友等，所有玩家可以做的交互，
 *     且均可封装为函数供 NPC 自主调用」
 *   「默认流程为 NPC 先发起交互函数，加好友成功后才能互相传音」
 *   「接收方如果发生什么之类可主动销毁传音符（玩家也可以）」
 *   「玩家独有权限为开设群聊阵盘并拉好友加入」
 *
 * 这个接口只做三件事：**读出现场 → 调用 `runSocialCall` → 落库**。
 * 所有判断都在 core 里（`gateSocial` / `runSocialCall`），接口里不许再写 if 判定，
 * 否则「玩家这条路」与「NPC 那条路」迟早判得不一样。
 *
 *   GET   ?sessionId&with=   现场：关系状态 + 全部动词（含不可用理由）+ 他的动机 + 交互流水
 *   POST  action=call        调用一个交互函数
 *         action=respond     应 / 不应（只有收帖方能应）
 *         action=sever       销毁传音符
 *         action=bond        玩家亲自认定关系（"他是我师妹"）
 *         action=step        让 NPC 自己走一步（同一批函数，配额内）
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyError } from "@/lib/api-error";
import { parseExtensions, serializeExtensions, mergeExtensions } from "@/core/game/session-extensions";
import { normalizePlaces } from "@/core/game/place-ledger";
import { resolveSkin } from "@/core/game/world-simulation";
import { normalizeThreads } from "@/core/game/world-inbox";
import { normalizeActions } from "@/core/game/world-actions";
import { normalizeWorldEvents } from "@/core/game/world-events";
import type { RemoteThread } from "@/core/game/world-inbox";
import type { PendingAction } from "@/core/game/world-actions";
import type { WorldEvent } from "@/core/game/world-events";
import { normalizeBudget } from "@/core/game/world-agents";
import {
  bondOf, ensureBondLink, findLink, otherSide, respondLink, setBond, severLink, ticketFor,
  type BondKind, type ContactLink,
} from "@/core/game/world-contacts";
import {
  BOND_LABEL, bondsFromSheets, applySocialCall, describeRelation, describeSocialLog,
  detectBond, friendList, isPlayerAlias, listVerbs, normalizeSocialLog, runSocialCall, seedBondLinks,
  socialEvent, type SocialCallResult, type SocialLogEntry, type SocialVerbId,
} from "@/core/game/world-social";
import { normalizeDrives, resolveVerb, type SocialDrive } from "@/core/game/world-drive";
import { runSocialRound, summarizeRound, explainTowardPlayer } from "@/core/game/world-social-round";
import { applyNpcMessages, buildRelayBatchPrompt, parseRelayBatchAnswer } from "@/core/game/world-relay";
import { activeHeat } from "@/core/game/chat-delta";
import type { ChatMemo } from "@/core/game/world-chat";
import { appendEvent, buildMemorySummaryPrompt, cleanMemoryText, kindOfSocialVerb, shouldSummarize } from "@/core/game/world-memory";
import {
  collectNpcSpeech, applySpeechRewrites, speechPrompt, parseSpeechLines,
} from "@/core/game/world-npc-speech";
import {
  buildLivePrompt, bumpPair, describeLivePlan, gateLivePlans, lastActOf,
  listLiveActors, motiveForVerb, parseLivePlans, verbLabel,
  type LivePlan, type SheetLike,
} from "@/core/game/world-live";
import { normalizeAssets, settleProduction, type PlaceAsset } from "@/core/game/world-places";
import { completeText } from "@/core/llm/client";
import {
  buildBondRequestPrompt,
  composeBondSteps,
  gateBondRequest,
  isDissolvable,
  parseBondVerdict,
  REQUESTABLE_BONDS,
  type BondRequestContext,
} from "@/core/game/world-betroth";
import { normalizePromises, type ChatPromise } from "@/core/game/world-promise";
import { makeOffer } from "@/core/game/world-offer";
import type { GameItem } from "@/core/game/types";
import {
  buildInteractSettlePrompt,
  buildInteractTurnPrompt,
  normalizeInteractScenes,
  parseInteractSettleAnswer,
  parseInteractTurnAnswer,
  type InteractScene,
  type InteractVerdict,
} from "@/core/game/world-interact";
import { loadScene } from "@/lib/game-scene";

function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * 「他去了哪 / 他最近做了什么」写回人物卡，顺手把玩家对他的好感也写回 saga.relations。
 *
 * 为什么合并成一次写：两张表都在同一个 saga 行上（characterSheets / relations），
 * 分两次 update 会在中途被另一次写（聊天、正文明细）插进来，后写的覆盖先写的。
 * status 做深合并——只改 location，别把 hp / 心情冲掉。
 */
async function applyLiveToSheets(
  sagaId: string,
  patch: Record<string, Record<string, unknown>>,
  relBumps: Array<{ npc: string; level: number }>
): Promise<void> {
  if (!Object.keys(patch).length && !relBumps.length) return;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId }, select: { characterSheets: true, relations: true },
  });
  if (!saga) return;
  const sheets: Record<string, any> =
    saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
      ? { ...(saga.characterSheets as Record<string, any>) }
      : {};
  for (const [name, p] of Object.entries(patch)) {
    const prev = sheets[name] || { name };
    sheets[name] = {
      ...prev,
      ...p,
      ...(p.status && typeof p.status === "object"
        ? { status: { ...(prev.status || {}), ...(p.status as Record<string, unknown>) } }
        : {}),
      updatedAt: new Date().toISOString(),
    };
  }
  const rels: Record<string, any> =
    saga.relations && typeof saga.relations === "object" && !Array.isArray(saga.relations)
      ? { ...(saga.relations as Record<string, any>) }
      : {};
  for (const b of relBumps) {
    const prev = Number(rels[b.npc]?.level ?? 0);
    const next = Math.max(-100, Math.min(100, prev + b.level));
    rels[b.npc] = { ...(rels[b.npc] || {}), level: next };
  }
  await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: sheets, relations: rels } });
}

type Body = {
  sessionId?: string;
  action?: "call" | "respond" | "sever" | "bond" | "request-bond" | "unbind" | "step" | "interact_turn" | "interact_settle";
  verb?: SocialVerbId;
  with?: string;
  text?: string;
  subject?: string;
  members?: string[];
  accept?: boolean;
  reason?: string;
  bond?: BondKind;
  /** 关系请求：玩家开口说的话（可空，空则由模型替他想一句开场） */
  words?: string;
  /** LLM 推演互动场次与收口理由 */
  sceneId?: string;
  topic?: string;
  settleReason?: "player_confirm" | "auto_exit";
};

/**
 * 现场加载：一次把这一轮所有判定要用的东西取齐。
 *
 * 三条来源，各有各的用处，别混：
 *   · 场景层 `loadScene`  → 谁在跟前（当面 / 远程的唯一判据）、在场人名池
 *   · 人物卡 `sheets`     → 谁跟谁是什么关系（亲缘/师门/仇怨）
 *   · 扩展态 `extensions` → 好友链、动机、流水、会话、行动
 */
async function loadSocialContext(sessionId: string) {
  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, sagaId: true, projectId: true, currentRound: true, extensions: true,
      saga: { select: { playAsName: true, characterSheets: true, relations: true, projectId: true } },
      states: { orderBy: { round: "desc" }, take: 1, select: { entities: true, items: true } },
    },
  });
  if (!session) return null;

  const ext = parseExtensions(session.extensions);
  const places = normalizePlaces(ext.places);
  const seed = stableSeed(session.id);
  const round = session.currentRound || 0;

  // 人名池：实体表 → 人物卡 → 场景层（最后这个最可靠：模型不吐实体时只有它有人）
  const names = new Set<string>();
  for (const e of (session.states[0]?.entities as unknown as Array<{ name?: string; type?: string; kind?: string }>) || []) {
    const type = e?.type || e?.kind || "";
    if (e?.name && (type === "character" || type === "person" || type === "player")) names.add(e.name);
  }
  const sheets = (session.saga?.characterSheets && typeof session.saga.characterSheets === "object")
    ? (session.saga.characterSheets as Record<string, unknown>)
    : {};
  for (const k of Object.keys(sheets)) if (k) names.add(k);

  let player = session.saga?.playAsName || "";
  let present: string[] = [];
  let mapPeople: string[] = [];
  try {
    const { scene, map, playerName } = await loadScene(sessionId);
    present = (scene.present || []).filter(Boolean);
    for (const n of present) names.add(n);
    for (const n of scene.knownElsewhere || []) names.add(n);
    for (const cell of map?.cells || []) for (const p of cell?.people || []) if (p?.name) mapPeople.push(p.name);
    for (const n of mapPeople) names.add(n);
    if (playerName) player = playerName;
  } catch {
    /* 场景层拿不到就退回到实体表 */
  }

  // 玩家自己的好感账（saga.relations 是「玩家对某人」，键是人名）
  const relMap = (session.saga?.relations && typeof session.saga.relations === "object" && !Array.isArray(session.saga.relations))
    ? (session.saga.relations as Record<string, { level?: number }>)
    : {};

  const bonds = bondsFromSheets({ sheets, playerName: player });

  // 开局亲缘：读的时候就落一遍（幂等）。老存档也有——不必等重新开局。
  const seeded = seedBondLinks({ links: (ext.links || []) as ContactLink[], bonds, round });
  const links = seeded.links;

  // 手上有东西吗（送礼要用）：按归属算，没有归属的算在玩家身上
  const rawItems = (session.states[0]?.items as unknown as Array<{ owner?: string }>) || [];
  const hasItem = rawItems.some((it) => {
    const owner = (it?.owner || "").trim();
    return !owner || owner === player || owner === "主角" || owner === "你";
  });

  return {
    session, ext, places, seed, round, player,
    known: Array.from(names).filter((n) => n !== player && !isPlayerAlias(n)),
    present,
    relMap,
    bonds,
    links,
    seededCreated: seeded.created,
    hasItem,
    rawItems: rawItems as GameItem[],
    sheets,
    skin: resolveSkin(undefined),
  };
}

export async function GET(req: NextRequest) {
  try {
    const sessionId = (req.nextUrl.searchParams.get("sessionId") || "").trim();
    const withName = (req.nextUrl.searchParams.get("with") || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const ctx = await loadSocialContext(sessionId);
    if (!ctx) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    // 亲缘第一次落库：GET 只读，不该写库——所以这里只在确实新建了才写
    if (ctx.seededCreated.length) {
      const fresh = await prisma.gameSession.findUnique({
        where: { id: sessionId }, select: { extensions: true },
      });
      const next = mergeExtensions(fresh?.extensions ?? ctx.ext, { links: ctx.links });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });
    }

    const me = ctx.player || "你";
    const coLocated = ctx.present.includes(withName);
    const relationLevel = Number(ctx.relMap[withName]?.level ?? 0);
    const verbs = withName
      ? listVerbs({
          me, target: withName, round: ctx.round, links: ctx.links,
          coLocated, known: ctx.known.includes(withName),
          relation: relationLevel, hasItem: ctx.hasItem, byPlayer: true,
          friends: friendList(ctx.links, me).map((f) => f.name),
          sheets: ctx.sheets as Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>,
        })
      : [];

    const rel = withName ? describeRelation(ctx.links, me, withName) : null;
    const log = normalizeSocialLog(ctx.ext.socialLog);
    const drives = normalizeDrives(ctx.ext.drives);

    // 他知道我什么：只给「跟我有关」的动机（别人的图谋不该在界面上泄底）
    const mine = drives
      .filter((d) => d.actor === withName && (d.target === me || !d.target))
      .map((d) => ({ verb: d.verb, reason: d.reason, motive: d.motive, dueRound: d.dueRound, status: d.status }));

    return NextResponse.json({
      ok: true,
      round: ctx.round,
      me,
      ticket: ticketFor(),
      labels: {
        dm: ctx.skin.privateLabel,
        group: ctx.skin.groupLabel,
        incoming: ctx.skin.incomingHint,
        ticket: ticketFor(),
      },
      known: ctx.known.filter((n) => !isPlayerAlias(n)),
      present: ctx.present,
      friends: friendList(ctx.links, me).map((f) => ({
        ...f,
        bondLabel: BOND_LABEL[f.bond],
      })),
      incoming: ctx.links
        .filter((l) => l.status === "pending" && l.requestedBy !== me && (l.a === me || l.b === me))
        .map((l) => ({
          from: otherSide(l, me), round: l.round, ticket: l.ticket,
          bond: l.bond ? BOND_LABEL[l.bond] : "",
        })),
      outgoing: ctx.links
        .filter((l) => l.status === "pending" && l.requestedBy === me)
        .map((l) => ({ to: otherSide(l, me), round: l.round })),
      severed: ctx.links
        .filter((l) => l.status === "severed" && (l.a === me || l.b === me))
        .map((l) => ({
          with: otherSide(l, me), by: l.severedBy || "", round: l.severedRound || 0,
          reason: l.severReason || "",
        })),
      target: withName
        ? {
            name: withName,
            coLocated,
            relation: relationLevel,
            state: rel?.state,
            stateLabel: rel?.label,
            bond: rel?.bond,
            bondLabel: rel?.bondLabel,
            /** 他对我怎么看（他的动机）：界面要说「他为什么来找你」 */
            hisMotive: mine[0] || null,
            motives: mine,
          }
        : null,
      verbs: verbs.map((v) => ({
        id: v.verb.id,
        label: v.verb.label,
        group: v.verb.group,
        where: v.verb.where,
        hint: v.verb.hint,
        allowed: v.allowed,
        reason: v.reason,
        playerOnly: !!v.verb.playerOnly,
      })),
      log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
      interactScenes: normalizeInteractScenes(ctx.ext.interactScenes).filter((s) => !withName || s.with === withName),
      budget: normalizeBudget(ctx.ext.agentBudget),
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
    const ctx = await loadSocialContext(sessionId);
    if (!ctx) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });
    const C = ctx;

    const me = C.player || "你";
    const round = C.round || 0;
    const action = body.action || "call";
    const target = String(body.with || "").trim();

    let links = C.links;
    let threads = normalizeThreads(C.ext.threads);
    let actions = normalizeActions(C.ext.actions);
    let log = normalizeSocialLog(C.ext.socialLog);
    let events = normalizeWorldEvents(C.ext.worldEvents);
    let drives = normalizeDrives(C.ext.drives);
    let relations = [...((C.ext.sim?.relations) || [])];
    /** P3-3：据点结算会改这一栏（只在 step 里赋值；别的动作不写它） */
    let placeAssets: PlaceAsset[] | undefined;

    // 面板重算：闭包只读 C（与 ctx 同一个对象），避免收窄在闭包里失效
    const coLocated = () => C.present.includes(target);
    const verbsOf = () =>
      verbsFor({
        me, target, round, links,
        coLocated: coLocated(),
        known: C.known.includes(target),
        relation: Number(C.relMap[target]?.level ?? 0),
        hasItem: C.hasItem,
        friends: friendList(links, me).map((f) => f.name),
        sheets: C.sheets,
      });
    const stateOf = () =>
      targetFor({
        links, drives, me, target,
        present: C.present,
        relationLevel: Number(C.relMap[target]?.level ?? 0),
      });
    const keep = (res: SocialCallResult) => {
      const l = applyResultTo({ links, threads, actions, events, log, relations }, res);
      links = l.links;
      threads = l.threads;
      actions = l.actions;
      events = l.events;
      log = l.log;
      relations = l.relations;
    };

    const persist = async (extra?: {
      memo?: ChatMemo[];
      appendEv?: Array<Parameters<typeof appendEvent>[1]>;
    }) => {
      // 写前重读：只覆盖本次交互改的键；memo 也要在**最新**快照上追加，不是请求开始那份。
      const fresh = await prisma.gameSession.findUnique({
        where: { id: sessionId }, select: { extensions: true },
      });
      const latest = fresh?.extensions ?? C.ext;
      const latestParsed = parseExtensions(latest);
      // 经历流同理：基于最新那份追加，别把并发的聊天/自由行动写的经历吞掉
      let evs = latestParsed.npcEvents;
      for (const a of extra?.appendEv || []) evs = appendEvent(evs, a);
      const next = mergeExtensions(latest, {
        links,
        threads,
        actions,
        socialLog: log,
        worldEvents: events,
        drives,
        sim: latestParsed.sim ? { ...latestParsed.sim, relations } : latestParsed.sim,
        ...(placeAssets ? { placeAssets } : {}),
        ...(extra?.memo ? { chatMemos: [...((latestParsed.chatMemos) || []), ...extra.memo].slice(-60) } : {}),
        ...(evs ? { npcEvents: evs } : {}),
      });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });
    };

    // ── 调用一个交互函数 ─────────────────────────────────────────────────
    if (action === "call") {
      const verb = (body.verb || "talk") as SocialVerbId;
      const text = String(body.text || body.subject || "").trim();
      const res = runSocialCall({
        verb,
        actor: me,
        target,
        round,
        seed: C.seed,
        subject: text,
        members: body.members,
        state: {
          links,
          threads,
          coLocated: C.present.includes(target),
          known: C.known.includes(target),
          relation: Number(C.relMap[target]?.level ?? 0),
          hasItem: C.hasItem,
          friends: friendList(links, me).map((f) => f.name),
          byPlayer: true,
          genre: C.skin.genre,
          place: C.places.current || "",
          sheets: C.sheets as Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>,
        },
      });

      if (!res.ok) {
        // 被门挡下：也要留痕（"我想过要动手，但他人不在"是信息，不是错误日志）
        log = [...log, res.log].slice(-80);
        await persist();
        return NextResponse.json({ ok: false, error: res.reason, result: brief(res) }, { status: 409 });
      }

      keep(res);

      // 关系被公开改变（结盟成 / 断交 / 交手见血）才够格进世界事实，其余只进流水
      const ev = eventFor(res, me, target, round, C.places.current || "", C.present.includes(target));
      if (ev) events = [...events, ev].slice(-120);

      // 他记住了什么（与聊天记忆同一栏：人物卡里"他记得你说过什么"读的就是它）
      const memos: ChatMemo[] = res.memo
        ? [{
            id: `memo-soc-${res.log.id}`,
            npc: res.memo.npc,
            threadId: res.thread?.id || `soc-${res.log.id}`,
            round,
            fact: res.memo.fact,
            weight: res.memo.weight,
          }]
        : [];
      await persist({
        ...(memos.length ? { memo: memos } : {}),
        // 经历流（2026-11-23）：这件事发生在两边身上，两个人都该记得。
        // 行文直接用 res.log.text（runSocialCall 已经是客观第三人称，不再另写模板）。
        appendEv: [{
          line: res.log.text,
          kind: kindOfSocialVerb(verb).kind,
          weight: kindOfSocialVerb(verb).weight,
          who: [me, target],
          knownBy: [me, target],
          round,
          seed: C.seed,
        }],
      });
      return NextResponse.json({
        ok: true,
        result: brief(res),
        note: res.note,
        verbs: verbsOf(),
        state: stateOf(),
        log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
      });
    }

    // ── 应 / 不应 ────────────────────────────────────────────────────────
    if (action === "respond") {
      const r = respondLink(links, { by: me, other: target, accept: !!body.accept, round });
      if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 409 });
      links = r.links;
      log = [...log, {
        id: `soc-resp-${me}-${target}-${round}`,
        round, actor: me, target, verb: "befriend" as SocialVerbId,
        text: body.accept ? `你应了${target}的帖` : `你没接${target}的帖`,
        outcome: "ok" as const,
        knownBy: [me, target],
      }].slice(-80);
      await persist();
      return NextResponse.json({
        ok: true,
        note: body.accept ? `应下了。往后你和${target}可以互递消息。` : `你没接${target}的帖。`,
        state: stateOf(),
        verbs: verbsOf(),
      });
    }

    // ── 销毁传音符 ───────────────────────────────────────────────────────
    if (action === "sever") {
      const r = severLink(links, { by: me, other: target, round, reason: body.reason });
      if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 409 });
      links = r.links;
      log = [...log, {
        id: `soc-sever-${me}-${target}-${round}`,
        round, actor: me, target, verb: "sever" as SocialVerbId,
        text: `你销毁了与${target}的传音符${body.reason ? `：${body.reason}` : ""}`,
        outcome: "ok" as const,
        knownBy: [me, target],
      }].slice(-80);
      await persist();
      return NextResponse.json({
        ok: true,
        note: `销毁了。这条路断了，冷期过后才谈得上重递。`,
        state: stateOf(),
        verbs: verbsOf(),
      });
    }

    // ── 请求一段关系：先过硬门槛，再由模型演他答不答应 ──────────────────
    //
    // 这是对「点一下就成了我徒弟」的正面替换：
    //   · 硬门槛（够不着/没听见/互斥）零模型判掉，但同样给过程；
    //   · 过了门槛也不直接改关系——交给模型以他的身份当场回应（应/拒/不置可否）；
    //   · 只有他应了才落库。
    if (action === "request-bond") {
      if (!target) return NextResponse.json({ ok: false, error: "要指定向谁请求" }, { status: 400 });
      const want = body.bond;
      if (!want || !REQUESTABLE_BONDS.includes(want)) {
        return NextResponse.json({ ok: false, error: "这种关系不能请求——血亲是开局就定死的，只能查看" }, { status: 400 });
      }
      const existing = bondOf(links, me, target);
      const hasChannel = links.some(
        (l) => l.status === "accepted" && ((l.a === me && l.b === target) || (l.a === target && l.b === me)),
      );
      const ctx: BondRequestContext = {
        me, target, want, round,
        coLocated: C.present.includes(target),
        hasChannel,
        known: C.known.includes(target),
        relation: Number(C.relMap[target]?.level ?? 0),
        existingBond: existing === "acquaintance" ? undefined : existing,
        words: String(body.words || body.text || "").trim(),
      };
      const gate = gateBondRequest(ctx);

      // 张不开嘴：照样把过程说清，不落库、不花 token
      if (!gate.allowed) {
        return NextResponse.json({
          ok: true, allowed: false, gate, steps: composeBondSteps(ctx, gate),
          note: gate.reason,
        });
      }

      const sheet = ((C.sheets as Record<string, unknown>)[target] || {}) as Record<string, any>;
      const realmOf = (n: string) => {
        const s = ((C.sheets as Record<string, unknown>)[n] || {}) as Record<string, any>;
        return String(s.realm || s.realmName || s.level || "").trim();
      };
      const mineRealm = realmOf(me);
      const hisRealm = realmOf(target);
      const realmNote = mineRealm && hisRealm
        ? `你${mineRealm}，他${hisRealm}${mineRealm === hisRealm ? "，境界相当" : ""}。`
        : "";
      const brief = [sheet.role, sheet.title, sheet.identity, sheet.faction || sheet.sect]
        .filter((v) => typeof v === "string" && v.trim())
        .join("，");
      const temperRaw = sheet.personality || sheet.temper || sheet.character || sheet.traits;
      const personality = typeof temperRaw === "string" ? temperRaw : Array.isArray(temperRaw) ? temperRaw.join("、") : "";

      let verdict: ReturnType<typeof parseBondVerdict> = null;
      try {
        const raw = await completeText(
          "你在扮演一个具体的人，不是裁判。只输出 JSON，不写别的话。",
          buildBondRequestPrompt({
            ctx,
            targetBrief: brief || undefined,
            personality: personality || undefined,
            realmNote: realmNote || undefined,
            present: C.present.filter((n) => n !== me && n !== target).slice(0, 4),
          }),
          { temperature: 0.85, maxTokens: 700, json: true },
        );
        verdict = parseBondVerdict(raw);
      } catch {
        verdict = null;
      }

      // 他应了才落库——这一行就是「说通了才成」和「点一下就得」的分界
      if (verdict?.verdict === "accepted") {
        const r = ensureBondLink(links, { a: me, b: target, bond: want, round, ticket: ticketFor(), force: true });
        links = r.links;
      }

      log = [...log, {
        id: `soc-req-${me}-${target}-${round}-${want}`,
        round, actor: me, target, verb: "befriend" as SocialVerbId,
        text: `${me}向${target}求${BOND_LABEL[want] || want}：${
          verdict?.verdict === "accepted" ? "应了" : verdict?.verdict === "refused" ? "拒了" : verdict?.verdict === "undecided" ? "没给准话" : "没对上话"
        }`,
        outcome: "ok" as const,
        knownBy: [me, target],
      }].slice(-80);
      await persist();

      return NextResponse.json({
        ok: true, allowed: true, gate, steps: composeBondSteps(ctx, gate, verdict
          ? { thinking: verdict.thinking, reason: verdict.reason, words: verdict.words, narrative: verdict.narrative, verdict: verdict.verdict }
          : undefined),
        verdict: verdict?.verdict ?? null,
        hisReason: verdict?.reason || "",
        hisWords: verdict?.words || "",
        narrative: verdict?.narrative || "",
        state: stateOf(), verbs: verbsOf(),
      });
    }

    // ── 解除一段关系（血亲断不了） ───────────────────────────────────────
    //
    // 「断」和「求」是两件事：求要经过对方回应，断只需要你下决心——
    // 但血缘不是决心能改的，所以血亲在这里一票否决。
    if (action === "unbind") {
      if (!target) return NextResponse.json({ ok: false, error: "要指定是谁" }, { status: 400 });
      const cur = bondOf(links, me, target);
      if (cur === "kin") {
        return NextResponse.json({
          ok: false,
          error: "血缘断不了——改宗改姓也改不掉。你能断的是后来的关系。",
        }, { status: 400 });
      }
      if (!isDissolvable(cur)) {
        return NextResponse.json({ ok: false, error: "你们之间没有可断的关系" }, { status: 400 });
      }
      const label = BOND_LABEL[cur] || cur;
      links = setBond(links, { a: me, b: target, bond: "acquaintance" });
      log = [...log, {
        id: `soc-unbind-${me}-${target}-${round}`,
        round, actor: me, target, verb: "sever" as SocialVerbId,
        text: `${me}解除了与${target}的${label}关系`,
        outcome: "ok" as const,
        knownBy: [me, target],
      }].slice(-80);
      await persist();
      return NextResponse.json({
        ok: true,
        note: `你把与${target}的${label}关系断了。断了不会因为往后处得好就自动复原——要不要再结，得重新求一次。`,
        state: stateOf(),
        verbs: verbsOf(),
      });
    }

    // ── 玩家亲自认定关系 ─────────────────────────────────────────────────
    if (action === "bond") {
      if (!target) return NextResponse.json({ ok: false, error: "要指定是谁" }, { status: 400 });
      const bond = body.bond || detectBond(body.reason) || "acquaintance";
      if (!BOND_LABEL[bond]) return NextResponse.json({ ok: false, error: "没有这种关系" }, { status: 400 });
      const r = ensureBondLink(links, { a: me, b: target, bond, round, ticket: ticketFor() });
      links = r.links;
      log = [...log, {
        id: `soc-bond-${me}-${target}-${round}`,
        round, actor: me, target, verb: "befriend" as SocialVerbId,
        text: `你认定${target}是你的${BOND_LABEL[bond]}`,
        outcome: "ok" as const,
        knownBy: [me],
      }].slice(-80);
      await persist();
      return NextResponse.json({
        ok: true,
        note: bond === "acquaintance"
          ? `记下了：只是相识。`
          : `记下了：${target}是你的${BOND_LABEL[bond]}${r.created ? "，往后你们本来就通着传音" : ""}。`,
        state: stateOf(),
        verbs: verbsOf(),
      });
    }

    // ── 让 NPC 自己走一步（同一批函数） ─────────────────────────────────
    if (action === "step") {
      /** P2：这一拍里"他不在跟前也在过日子"留下的可复述的事（进经历流） */
      const liveFacts: Array<Parameters<typeof appendEvent>[1]> = [];
      // 卡上打开了「自己过日子」的人，这一拍交给模型决定。
      // 不能让他再走一遍确定性议程——否则只要他身上有个动机（towardPlayer 几乎每轮都命中），
      // 模型永远轮不到他，"自由行动"就成了摆设（真机踩到过：asks 一直是空数组）。
      const liveActors = listLiveActors(C.sheets as Record<string, SheetLike>, { playerName: me });
      const liveNames = new Set(liveActors.map((a) => a.name));
      const people = C.known.filter((n) => n !== me && !liveNames.has(n));
      const bonds = C.links
        .filter((l) => !!l.bond)
        .map((l) => ({ a: l.a, b: l.b, bond: l.bond as BondKind }))
        .concat(C.bonds);
      const result = runSocialRound({
        round,
        seed: C.seed,
        playerName: me,
        here: C.places.current || "",
        people: [...people, ...C.present.filter((n) => !liveNames.has(n))],
        placeOf: (name) => (name === me || C.present.includes(name) ? (C.places.current || "") : ""),
        bonds,
        links,
        threads,
        actions,
        relations,
        playerRelations: Object.fromEntries(
          Object.entries(C.relMap).map(([k, v]) => [k, Number(v?.level ?? 0)])
        ),
        events: events.slice(-8).map((e) => ({ text: e.text, place: e.place, round: e.round })),
        budget: normalizeBudget(C.ext.agentBudget),
        hasItem: C.hasItem,
        npcEvents: C.ext.npcEvents,
        grudges: (C.ext.moods || [])
          .map((m) => ({ npc: m.name, heat: activeHeat(C.ext.moods, m.name, round + 1), round: m.round }))
          .filter((g) => g.heat >= 6),
      });

      links = result.links;
      threads = result.threads;
      actions = result.actions;
      log = [...log, ...result.log].slice(-80);
      relations = result.relations;
      drives = result.drives;

      // P0-b：NPC ↔ NPC 传音的台词由模型现写一次，不再落「老朋友了，该说句话」这种动机模板。
      // 一次批量调用（不是每人一次），失败就原样留模板——宁可干，不可空、不可编。
      let speechRewrites = 0;
      const spoken = collectNpcSpeech(threads, round + 1, me);
      if (spoken.length) {
        try {
          const setting = C.skin?.privateLabel || "传音";
          const personas = spoken.map((t) => {
            const sheet = (C.sheets || {})[t.from] as Record<string, unknown> | undefined;
            return {
              name: t.from,
              role: typeof sheet?.role === "string" ? sheet.role : undefined,
              personality: typeof sheet?.personality === "string" ? sheet.personality : undefined,
              speech: typeof sheet?.speech === "string" ? sheet.speech : undefined,
            };
          });
          const raw = await completeText(
            "你是台词润色师。只输出改写后的台词，一行一句，别的一律不写。",
            speechPrompt(spoken, setting, personas, C.ext.voicePrompt),
            { temperature: 0.9, maxTokens: 240 }
          );
          const rewrites = parseSpeechLines(raw, spoken);
          if (rewrites.length) {
            threads = applySpeechRewrites(threads, rewrites);
            speechRewrites = rewrites.length;
          }
        } catch {
          // 模型不可用：保留动机模板（台词干巴但不丢），这与"必须有回复"的聊天不同——
          // 社交轮次本来就不是实时对话，不值得为润色失败卡住整轮结算。
        }
      }

      // ── P2：被授权的活人各自想一件事（默认关：卡上没打开的人一次都不调） ──
      //
      // 三道闸门，缺一不可：
      //   ① 名单闸：只有人物卡 live === true 的人进来，最多 6 个；
      //   ② 次数闸：**一次批量调用**（不是每人一次），且只在玩家点「推进一拍」时跑——
      //      引擎每轮的正文明细仍然零模型，成本永远落在玩家主动的那一下；
      //   ③ 后果闸：提案必须带能落地的 effect，散步/吃饭/望天在 gateLivePlans 就被丢，
      //      丢的原因一并回给面板（不许黑箱说"这轮没人动"）。
      const liveActs: Array<{ npc: string; line: string; why: string }> = [];
      const liveFresh: string[] = [];
      /** 模型想做的动作被降级成别的（"人不在跟前，先递帖"这种），要说给玩家听 */
      const liveNotes: string[] = [];
      let liveDropped: Array<{ npc: string; why: string }> = [];

      if (liveActors.length) {
        try {
          const raw = await completeText(
            "你是这个世界本身。只输出一个 JSON 数组，不写任何解释。",
            buildLivePrompt(liveActors, {
              round: round + 1,
              playerName: me,
              here: C.places.current || "",
              places: C.places.known,
              relations,
              recent: result.fresh.slice(-6),
              known: C.known,
            }),
            { temperature: 0.7, maxTokens: 360 }
          );
          const gated = gateLivePlans(parseLivePlans(raw), {
            actors: liveActors,
            playerName: me,
            places: C.places.known,
            round: round + 1,
            placeOf: (n) => String((C.sheets[n] as SheetLike | undefined)?.status?.location || ""),
          });
          liveDropped = gated.dropped;

          const sheetPatch: Record<string, Record<string, unknown>> = {};
          const relBumps: Array<{ npc: string; level: number }> = [];

          for (const p of gated.take) {
            // 先过一个降级判据（与确定性议程同源）：不熟的人传不了音，就改成先递帖，
            // 而不是被门挡下、玩家看到"他什么也没做"（真机就是这么空过一拍）。
            const co = C.present.includes(p.npc) && C.present.includes(p.target);
            const resolved = resolveVerb({
              want: p.verb,
              motive: motiveForVerb(p.verb),
              actor: p.npc,
              target: p.target,
              why: p.why,
              links,
              round: round + 1,
              coLocated: co,
            });
            const act: LivePlan = resolved.verb === p.verb ? p : { ...p, verb: resolved.verb };
            if (act !== p) {
              liveNotes.push(`${p.npc}本来要${verbLabel(p.verb)}，${resolved.reason}`);
            }
            // 落地走同一批函数：玩家用哪 13 个动词，他自己也用哪 13 个（不另写一套 NPC 行为）
            const res = runSocialCall({
              verb: act.verb,
              actor: act.npc,
              target: act.target,
              round: round + 1,
              seed: C.seed,
              reason: resolved.reason,
              // 他要递的话：模型给的台词优先，没有就用理由——talk/ally/warn 这三类没内容递不出去
              subject: act.line || act.why,
              state: {
                links,
                threads,
                coLocated: co,
                known: true,
                relation: act.target === me ? Number(C.relMap[act.npc]?.level ?? 0) : undefined,
                hasItem: C.hasItem,
                byPlayer: false,
                sheets: C.sheets as Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>,
                place: String((C.sheets[act.npc] as SheetLike | undefined)?.status?.location || C.places.current || ""),
              },
            });
            if (!res.ok) {
              liveDropped = [...liveDropped, { npc: act.npc, why: res.reason }];
              continue;
            }
            keep(res);
            const ev = eventFor(res, act.npc, act.target, round + 1, C.places.current || "",
              C.present.includes(act.npc) && C.present.includes(act.target));
            if (ev) events = [...events, ev].slice(-120);

            // effect 落地：只碰主观态与位置（这张表里没有修为、身份、生死）
            if (p.effect.kind === "relation") {
              const delta = Number(p.effect.level) || 0;
              relations = bumpPair(relations, act.npc, act.target, delta);
              if (act.target === me) relBumps.push({ npc: act.npc, level: delta });
            } else if (p.effect.kind === "place" && p.effect.to) {
              sheetPatch[act.npc] = { ...(sheetPatch[act.npc] || {}), status: { location: p.effect.to } };
            } else if (p.effect.kind === "fact" && p.effect.text) {
              // 他在你不在场时做了什么：只有在场的人知道（信息差靠 knownBy，不靠正文猜）
              const witnesses = Array.from(new Set([
                act.npc, ...(act.target ? [act.target] : []), ...C.present.filter(Boolean),
              ]));
              const heap = kindOfSocialVerb(act.verb);
              liveFacts.push({
                line: p.effect.text,
                kind: heap.kind,
                who: witnesses,
                knownBy: witnesses,
                round: round + 1,
                weight: "notable",
                seed: C.seed,
              });
            }
            // 卡上那一行「他最近在做什么」
            sheetPatch[act.npc] = { ...(sheetPatch[act.npc] || {}), lastAct: lastActOf(act, round + 1) };
            liveActs.push({ npc: act.npc, line: describeLivePlan(act), why: p.why });
            if (act.target === me) liveFresh.push(describeLivePlan(act));
          }

          if (C.session.sagaId) {
            await applyLiveToSheets(C.session.sagaId, sheetPatch, relBumps);
          }
        } catch {
          // 模型不可用：世界照旧往前走（确定性议程已经跑完了），不编一个"他做了什么"
        }
      }

      // ── P3-3：据点到点出东西（零模型，每 6 轮一次） ──────────────────────
      // 与 live / 记忆总结并列，但完全不花模型：产出是"到了一定时候自己会出来的东西"。
      placeAssets = normalizeAssets(C.ext.placeAssets);
      const prod = settleProduction(placeAssets, { round: round + 1, seed: C.seed });
      if (prod.produced.length) {
        placeAssets = prod.assets;
        for (const p of prod.produced) {
          liveFacts.push({
            line: p.line,
            kind: "witness",
            who: [p.owner],
            knownBy: [p.owner],
            round: round + 1,
            weight: "minor",
            seed: C.seed,
          });
          if (p.owner === me) liveFresh.push(p.line);
        }
      }

      // 第 3/4 期：若存在待传话/裂变种子，走至多 1 次轻量打包调用
      if (result.relaySeeds?.length) {
        try {
          const pr = buildRelayBatchPrompt(result.relaySeeds);
          const rawRelay = await completeText(pr.system, pr.user, { temperature: 0.7, maxTokens: 320 }).catch(() => "");
          const relayedMsgs = parseRelayBatchAnswer(rawRelay, round + 1);
          if (relayedMsgs.length) {
            const applied = applyNpcMessages({
              messages: relayedMsgs,
              heard: C.ext.heard,
              events: C.ext.npcEvents,
              round: round + 1,
              seed: C.seed,
            });
            for (const ev of applied.events.slice(-(applied.applied.length))) {
              liveFacts.push({
                line: ev.line,
                kind: ev.kind,
                who: ev.who,
                knownBy: ev.knownBy,
                round: ev.round,
                weight: ev.weight,
                seed: C.seed,
              });
            }
          }
        } catch { /* 轻调用失败静默降级 */ }
      }

      // ── P3-4：长期记忆惰性总结（攒够 3 条 notable 才写一次） ─────────────
      // 与 live 二选一：一次「推进一拍」总共 ≤2 次模型调用，这是硬闸门。
      // 玩家打开了 live，就让他那边的世界先动；没开，才轮到记忆维护。
      let memoryWritten: { npc: string; chars: number } | null = null;
      if (!liveActs.length) {
        const events = C.ext.npcEvents || [];
        const target = Object.entries(C.sheets || {})
          .map(([n, v]) => ({ n, v: v as SheetLike & { memory?: string; memoryRound?: number } }))
          .find(({ n, v }) => {
            if (n === me || v?.isPlayer || v?.dead) return false;
            return shouldSummarize({
              events, name: n, lastSummarizedAt: Number(v?.memoryRound) || 0,
            }).yes;
          });
        if (target) {
          try {
            const raw = await completeText(
              "你在替一个人整理她自己的记忆。只输出那段记忆，不写解释。",
              buildMemorySummaryPrompt({
                name: target.n,
                events,
                previous: typeof target.v.memory === "string" ? target.v.memory : undefined,
              }),
              { temperature: 0.3, maxTokens: 220 }
            );
            const text = cleanMemoryText(raw);
            if (text.length >= 12 && C.session.sagaId) {
              const notable = shouldSummarize({ events, name: target.n }).notable;
              await applyLiveToSheets(C.session.sagaId, { [target.n]: { memory: text, memoryRound: notable } }, []);
              memoryWritten = { npc: target.n, chars: text.length };
            }
          } catch {
            // 模型不可用：记忆停在原样，下一拍再试——不写一个假记忆
          }
        }
      }

      await persist(liveFacts.length ? { appendEv: liveFacts } : undefined);
      return NextResponse.json({
        ok: true,
        round,
        note: [
          summarizeRound(result),
          liveActs.length ? `另外 ${liveActs.length} 件是他自己拿的主意` : "",
        ].filter(Boolean).join("；") || "这一拍没人动——想不出会留下什么后果，就不动。",
        speechRewrites,
        live: {
          asks: liveActors.map((a) => a.name),
          acts: liveActs,
          dropped: liveDropped.slice(0, 6),
          notes: liveNotes.slice(0, 4),
        },
        /** 这一拍有没有给谁写长期记忆（没有就是没攒够） */
        memory: memoryWritten,
        fresh: [...result.fresh, ...liveFresh],
        towardPlayer: result.towardPlayer.map((t) => ({ ...t, line: explainTowardPlayer(t) })),
        responded: result.responded,
        severed: result.severed,
        notes: result.notes,
        drives: result.drives.filter((d) => d.actor === target || d.target === target),
        state: stateOf(),
        verbs: verbsOf(),
        friends: friendList(links, me).map((f) => ({ ...f, bondLabel: BOND_LABEL[f.bond] })),
        incoming: links
          .filter((l) => l.status === "pending" && l.requestedBy !== me && (l.a === me || l.b === me))
          .map((l) => ({ from: otherSide(l, me), round: l.round, ticket: l.ticket })),
      });
    }

    // ── LLM 推演互动：多轮对手戏 + 三轨收口落账 ──────────────────────────
    const applyInteractVerdict = async (scene: InteractScene, verdict: InteractVerdict) => {
      if (verdict.relationDelta !== 0 && C.session.sagaId) {
        await applyLiveToSheets(C.session.sagaId, {}, [{ npc: target, level: verdict.relationDelta }]);
      }
      if (verdict.bondChange) {
        if (verdict.bondChange.action === "set") {
          const r = ensureBondLink(links, {
            a: me,
            b: target,
            bond: verdict.bondChange.kind,
            round,
            ticket: ticketFor(),
          });
          links = r.links;
        } else if (verdict.bondChange.action === "dissolve") {
          links = setBond(links, { a: me, b: target, bond: "acquaintance" });
        }
      }
      if (verdict.linkAction === "accept") {
        const resL = respondLink(links, { by: me, other: target, accept: true, round });
        links = resL.links;
      } else if (verdict.linkAction === "sever") {
        const resL = severLink(links, { by: me, other: target, round, reason: verdict.summary });
        links = resL.links;
      }

      log = [
        ...log,
        {
          id: `soc-int-${scene.id}-${round}`,
          round,
          actor: me,
          target,
          verb: "talk" as SocialVerbId,
          text: `${me}与${target}互动（${scene.topic}）：${verdict.summary}`,
          outcome: verdict.outcome === "refused" ? ("blocked" as const) : ("ok" as const),
          knownBy: [me, target],
        },
      ].slice(-80);

      const memoSummary = verdict.handoffToStory
        ? `${verdict.summary}（未了伏笔：${verdict.handoffToStory}）`
        : verdict.summary;
      const newMemos: ChatMemo[] = [
        {
          id: `memo-int-${scene.id}`,
          npc: target,
          threadId: `interact:${scene.id}`,
          round,
          fact: memoSummary.slice(0, 140),
          weight: verdict.bondChange || verdict.handoffToStory ? "notable" : "minor",
        },
      ];

      const evText = `${me}与${target}就「${scene.topic}」交涉：${verdict.summary}`.slice(0, 120);
      const fresh = await prisma.gameSession.findUnique({
        where: { id: sessionId },
        select: { extensions: true },
      });
      const latest = fresh?.extensions ?? C.ext;
      const latestParsed = parseExtensions(latest);

      const evs = appendEvent(latestParsed.npcEvents, {
        round,
        line: evText,
        kind: "talk",
        who: [me, target],
        weight: verdict.bondChange || verdict.outcome === "escalated" ? "notable" : "minor",
        knownBy: [me, target],
      });

      let nextPromises: ChatPromise[] = normalizePromises(latestParsed.promises);
      if (verdict.promiseText) {
        nextPromises = [
          ...nextPromises,
          {
            id: `prm-int-${scene.id}`,
            by: verdict.outcome === "accepted" ? target : me,
            to: verdict.outcome === "accepted" ? me : target,
            what: verdict.promiseText.slice(0, 40),
            madeRound: round,
            dueRound: round + 6,
            assumedDue: true,
            condition: { social: "talk" },
            status: "open" as const,
            knownBy: [me, target],
          },
        ].slice(-40);
      }

      let nextOffers = latestParsed.offers || [];
      if (verdict.offerItem) {
        const mk = makeOffer({
          npc: target,
          dir: "give",
          item: verdict.offerItem,
          note: verdict.summary,
          round,
          seed: C.seed,
          items: C.rawItems,
          playerName: me,
        });
        if (mk.offer) nextOffers = [...nextOffers, mk.offer].slice(-12);
      }

      const settledScene: InteractScene = { ...scene, status: "settled", verdict };
      const existingScenes = normalizeInteractScenes(latestParsed.interactScenes);
      const mergedScenes = [
        ...existingScenes.filter((s) => s.id !== settledScene.id),
        settledScene,
      ].slice(-16);

      const nextExt = mergeExtensions(latest, {
        links,
        socialLog: log,
        chatMemos: [...(latestParsed.chatMemos || []), ...newMemos].slice(-60),
        npcEvents: evs,
        promises: nextPromises,
        ...(nextOffers.length ? { offers: nextOffers } : {}),
        interactScenes: mergedScenes,
      });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: nextExt as any } });
      return { settledScene, mergedScenes };
    };

    const buildCtxForTarget = () => {
      const sheet = (C.sheets[target] || {}) as Record<string, unknown>;
      const rel = describeRelation(links, me, target);
      const temperRaw = sheet.personality || sheet.temper || sheet.character || sheet.traits;
      const personality =
        typeof temperRaw === "string"
          ? temperRaw
          : Array.isArray(temperRaw)
          ? temperRaw.map((x) => String(x)).join("、")
          : "";
      const realm = typeof sheet.realm === "string" ? sheet.realm : typeof sheet.level === "string" ? sheet.level : "";
      const role = typeof sheet.role === "string" ? sheet.role : "";
      const memoryBrief = typeof sheet.memory === "string" ? sheet.memory.slice(-240) : "";
      return {
        playerName: me,
        targetName: target,
        coLocated: C.present.includes(target),
        place: C.places.current || "",
        relationLevel: Number(C.relMap[target]?.level ?? 0),
        bondLabel: rel.bondLabel,
        linkStateLabel: rel.label,
        personality,
        role,
        realm,
        memoryBrief,
        round,
      };
    };

    if (action === "interact_turn") {
      if (!target) return NextResponse.json({ ok: false, error: "要指定互动对象" }, { status: 400 });
      const playerText = String(body.text || body.subject || "").trim();
      if (!playerText) return NextResponse.json({ ok: false, error: "先说一句或写明来意" }, { status: 400 });

      const allScenes = normalizeInteractScenes(C.ext.interactScenes);
      let scene =
        (body.sceneId ? allScenes.find((s) => s.id === body.sceneId && s.with === target) : undefined) ||
        allScenes.find((s) => s.with === target && s.status === "active");

      if (!scene || scene.status === "settled") {
        scene = {
          id: `int_${target}_${Date.now().toString(36)}`,
          with: target,
          topic: String(body.topic || "交谈").trim().slice(0, 30) || "交谈",
          startedRound: round,
          turns: [],
          status: "active",
        };
      }

      const playerTurn = {
        id: `it_p_${Date.now().toString(36)}`,
        by: "player" as const,
        text: playerText.slice(0, 600),
        round,
      };
      const baseCtx = buildCtxForTarget();
      const prompt = buildInteractTurnPrompt({
        ...baseCtx,
        topic: scene.topic,
        turns: scene.turns,
        playerInput: playerTurn.text,
      });

      const rawAns = await completeText(prompt.system, prompt.user, { temperature: 0.72, maxTokens: 420 }).catch(() => "");
      const parsed = parseInteractTurnAnswer(rawAns, round);
      const npcTurn = {
        id: `it_n_${(Date.now() + 1).toString(36)}`,
        by: "npc" as const,
        text: parsed.reply,
        round,
      };
      const updatedScene: InteractScene = {
        ...scene,
        turns: [...scene.turns, playerTurn, npcTurn].slice(-16),
      };

      if (parsed.readyToSettle && parsed.verdict) {
        const { settledScene, mergedScenes } = await applyInteractVerdict(updatedScene, parsed.verdict);
        const refreshed = await loadSocialContext(sessionId);
        return NextResponse.json({
          ok: true,
          scene: settledScene,
          interactScenes: mergedScenes.filter((s) => s.with === target),
          target: refreshed ? targetFor({
            links, drives, me, target, present: refreshed.present, relationLevel: Number(refreshed.relMap[target]?.level ?? 0),
          }) : stateOf(),
          log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
        });
      }

      const fresh = await prisma.gameSession.findUnique({ where: { id: sessionId }, select: { extensions: true } });
      const latest = fresh?.extensions ?? C.ext;
      const latestParsed = parseExtensions(latest);
      const mergedScenes = [
        ...normalizeInteractScenes(latestParsed.interactScenes).filter((s) => s.id !== updatedScene.id),
        updatedScene,
      ].slice(-16);
      const nextExt = mergeExtensions(latest, { interactScenes: mergedScenes });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: nextExt as any } });

      return NextResponse.json({
        ok: true,
        scene: updatedScene,
        interactScenes: mergedScenes.filter((s) => s.with === target),
        target: stateOf(),
        log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
      });
    }

    if (action === "interact_settle") {
      if (!target) return NextResponse.json({ ok: false, error: "要指定互动对象" }, { status: 400 });
      const allScenes = normalizeInteractScenes(C.ext.interactScenes);
      const scene =
        (body.sceneId ? allScenes.find((s) => s.id === body.sceneId && s.with === target) : undefined) ||
        allScenes.find((s) => s.with === target && s.status === "active");

      if (!scene || scene.status === "settled" || scene.turns.length === 0) {
        return NextResponse.json({
          ok: true,
          scene: scene || null,
          interactScenes: allScenes.filter((s) => s.with === target),
          target: stateOf(),
          log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
        });
      }

      const settledBy = body.settleReason === "auto_exit" ? "auto_exit" : "player_confirm";
      const baseCtx = buildCtxForTarget();
      const prompt = buildInteractSettlePrompt({
        ...baseCtx,
        topic: scene.topic,
        turns: scene.turns,
        settledBy,
      });
      const rawVerdict = await completeText(prompt.system, prompt.user, { temperature: 0.55, maxTokens: 420 }).catch(() => "");
      const verdict = parseInteractSettleAnswer(rawVerdict, round, settledBy);

      const withClosing: InteractScene = verdict.npcClosing
        ? {
            ...scene,
            turns: [
              ...scene.turns,
              { id: `it_c_${Date.now().toString(36)}`, by: "npc" as const, text: verdict.npcClosing, round },
            ].slice(-16),
          }
        : scene;

      const { settledScene, mergedScenes } = await applyInteractVerdict(withClosing, verdict);
      const refreshed = await loadSocialContext(sessionId);
      return NextResponse.json({
        ok: true,
        scene: settledScene,
        interactScenes: mergedScenes.filter((s) => s.with === target),
        target: refreshed ? targetFor({
          links, drives, me, target, present: refreshed.present, relationLevel: Number(refreshed.relMap[target]?.level ?? 0),
        }) : stateOf(),
        log: log.slice(-24).map((e) => ({ ...e, line: describeSocialLog(e) })),
      });
    }

    return NextResponse.json({ ok: false, error: "没有这个动作" }, { status: 400 });
  } catch (e) {
    const { error, status } = classifyError(e);
    return NextResponse.json({ ok: false, error }, { status });
  }
}

/** 回给前端的极简结果（别把整份账本吐出去） */
function brief(res: SocialCallResult) {
  return {
    verb: res.verb,
    note: res.note,
    reason: res.reason,
    relationDelta: res.relationDelta || 0,
    ...(res.link ? { link: { state: res.link.status, bond: bondOf([res.link], res.log.actor, res.log.target) } } : {}),
    ...(res.thread ? { thread: { id: res.thread.id, with: res.thread.with, kind: res.thread.kind } } : {}),
    ...(res.action ? { action: { id: res.action.id, note: res.action.note, dueRound: res.action.dueRound } } : {}),
  };
}

/**
 * 哪几种交互够格成为「世界事实」。
 *
 * 判据沿用事件簿那套：**动了有名有姓的人的关系或生死**才记 notable；
 * 递帖、闲话、送礼不记（记了世界大事簿就会被日常刷满，等于没有大事）。
 */
function eventFor(
  res: SocialCallResult,
  actor: string,
  target: string,
  round: number,
  place: string,
  coLocated: boolean
) {
  if (!res.ok) return null;
  if (res.verb === "sever") {
    return socialEvent({
      round, actor, target, place,
      text: `${actor}与${target}断绝了传音往来`,
      importance: "notable", scope: "local",
      knownBy: [actor, target],
    });
  }
  if (res.verb === "fight" || res.verb === "spar") {
    if (!coLocated) return null;
    return socialEvent({
      round, actor, target, place,
      text: res.verb === "fight" ? `${actor}与${target}动了手` : `${actor}与${target}当众切磋了一场`,
      importance: res.verb === "fight" ? "notable" : "minor",
      scope: "local",
      knownBy: [actor, target],
    });
  }
  return null;
}

// ── 面板重算（纯函数，放外层：闭包里不该再判一遍现场） ──────────────────────

interface SocialLedger {
  links: ContactLink[];
  threads: RemoteThread[];
  actions: PendingAction[];
  events: WorldEvent[];
  log: SocialLogEntry[];
  relations: Array<{ a: string; b: string; level: number }>;
}

/** 把一次交互的结果落回账本（与引擎用的 applySocialCall 是同一个，不另写一套） */
function applyResultTo(ledger: SocialLedger, res: SocialCallResult): SocialLedger {
  const patch = applySocialCall({ ...ledger }, res);
  return {
    links: patch.links || ledger.links,
    threads: patch.threads || ledger.threads,
    actions: patch.actions || ledger.actions,
    events: patch.events || ledger.events,
    log: patch.log || ledger.log,
    relations: patch.relations || ledger.relations,
  };
}

function verbsFor(input: {
  me: string;
  target: string;
  round: number;
  links: ContactLink[];
  coLocated: boolean;
  known: boolean;
  relation: number;
  hasItem: boolean;
  friends: string[];
  sheets?: Record<string, unknown>;
}) {
  return listVerbs({
    me: input.me, target: input.target, round: input.round, links: input.links,
    coLocated: input.coLocated, known: input.known,
    relation: input.relation, hasItem: input.hasItem, byPlayer: true,
    friends: input.friends,
    sheets: input.sheets as Record<string, { age?: string | number; gender?: string; sex?: string } | undefined>,
  }).map((v) => ({
    id: v.verb.id, label: v.verb.label, group: v.verb.group, where: v.verb.where,
    hint: v.verb.hint, allowed: v.allowed, reason: v.reason,
    playerOnly: !!v.verb.playerOnly,
  }));
}

function targetFor(input: {
  links: ContactLink[];
  drives: SocialDrive[];
  me: string;
  target: string;
  present: string[];
  relationLevel: number;
}) {
  if (!input.target) return null;
  const rel = describeRelation(input.links, input.me, input.target);
  const mine = input.drives.filter((d) => d.actor === input.target && (d.target === input.me || !d.target));
  const link = findLink(input.links, input.me, input.target);
  return {
    name: input.target,
    coLocated: input.present.includes(input.target),
    relation: input.relationLevel,
    state: rel.state,
    stateLabel: rel.label,
    bond: rel.bond,
    bondLabel: rel.bondLabel,
    since: link?.round || 0,
    hisMotive: mine[0] ? { verb: mine[0].verb, reason: mine[0].reason } : null,
  };
}
