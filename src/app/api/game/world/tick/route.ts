/**
 * POST /api/game/world/tick —— 世界推演的唯一入口（面板用的那条）
 *
 * 为什么必须有这个接口：
 *   上一轮面板的「让世界走一步」只算在 React 的 useState 里，刷新即逝；
 *   而引擎的自动推演写在 extensions 里。两条链各算一套，
 *   结果就是「面板里世界被灭了，正文里那地方还香火鼎盛」——用户原话是"完全不知道"。
 *
 * 现在只有一条链：面板与自动推演都走 planWorldTick，写同一栏 extensions，
 * 下一轮提示词读同一栏。面板不是"预览器"，它就是世界本身在动。
 *
 * 四个动作，全部零模型调用：
 *   tick       立即走一拍（不受节奏限制，玩家手动"看世界动一下"）
 *   seed       种一条意图 / 一条后果（世界的自生长原料，落库）
 *   setEvery   改自动推演节奏（每 N 轮；0 = 关）
 *   reset      清空推演拍面（事件簿不动——发生过的事不能抹）
 *
 * 硬约束：
 *   ① 推演是**确定性**的：同存档同拍 → 同结果，可回放核对；
 *   ② 事件按重要性分级落库：村口老人死了不记，势力/地点 + 终结义才记 major；
 *   ③ 玩家不知道的事**不返回给前端**——信息差不能靠 UI 自觉。
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyError } from "@/lib/api-error";
import { parseExtensions, serializeExtensions, mergeExtensions } from "@/core/game/session-extensions";
import {
  appendEvents, buildAssetIndex, normalizeWorldEvents, placeStatusFrom, planWorldTick,
  renderWorldFacts, selectKnownEvents, toWorldEvent, type AssetIndex, type WorldEvent,
} from "@/core/game/world-events";
import { EMPTY_SIM, seedConsequence, seedIntent, type FactionIntent, type WorldSimState } from "@/core/game/world-sim";
import { normalizePlaces } from "@/core/game/place-ledger";

/** 与 game-engine 的 stableSeed 同算法：同一个存档在两个入口派生出同一个世界。 */
function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

type Body = {
  sessionId?: string;
  action?: "tick" | "seed" | "setEvery" | "reset";
  /** seed 用：意图 / 后果 */
  mode?: "intent" | "consequence";
  /** 意图：势力｜地点｜想做什么；后果：会发生什么｜几拍后 */
  text?: string;
  every?: number;
};

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Body;
    const sessionId = (body.sessionId || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const action = body.action || "tick";

    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: { id: true, sagaId: true, currentRound: true, extensions: true, states: { orderBy: { round: "desc" }, take: 1, select: { entities: true } } },
    });
    if (!session) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    const ext = parseExtensions(session.extensions);
    const places = normalizePlaces(ext.places);
    const round = session.currentRound || 0;

    // 资产索引：分级与派生的唯一原料。没有实体名，一切按 minor 处理（不记）。
    const entities = ((session.states[0]?.entities as unknown as Array<{ name: string; type: string }>) || []);
    // 主角不进"世界意图池"——面板里冒出「我闭门不出」是荒谬的
    const playAs = session.sagaId
      ? ((await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { playAsName: true } }))?.playAsName || "").trim()
      : "";
    const peopleNames = entities
      .filter((e) => e.type === "character" && e.name && e.name !== playAs)
      .map((e) => e.name);
    const assets: AssetIndex = buildAssetIndex({
      entities,
      people: peopleNames,
      places: [...places.known, places.current].filter(Boolean),
    });

    let sim: WorldSimState = ext.sim || EMPTY_SIM;
    let events: WorldEvent[] = ext.worldEvents ? normalizeWorldEvents(ext.worldEvents) : [];
    let every = typeof ext.tickEveryRounds === "number" ? ext.tickEveryRounds : 3;
    let fresh: WorldEvent[] = [];
    let ticked = false;
    let notice = "";

    if (action === "tick") {
      // 手动走一拍：不卡节奏，但**必须**走同一个 planWorldTick 并落库。
      // 用 round = tick 的方式借道会破坏节奏语义，所以这里直接用 every=1 单跑一拍。
      const plan = planWorldTick({
        prevSim: sim,
        prevEvents: events,
        assets,
        round: 1,
        seed: stableSeed(session.id),
        every: 1,
        people: peopleNames,
      });
      sim = plan.sim;
      events = plan.events;
      // 只把**真进簿**的算「这一拍成真」。同存档同拍是确定性的，连点三次会算出同一件事，
      // appendEvents 按 id 去重后簿子只有一条——此时还说「1 件事成真」就是假回执。
      const storedIds = new Set(plan.events.map((e) => e.id));
      fresh = plan.fresh.filter((e) => storedIds.has(e.id));
      ticked = true;
      notice = fresh.length
        ? `世界动了：${fresh.length} 件事成真`
        : "这一拍世界没有长出新事——意图不够强，或者拍面上没有可动的势力与地点。种一条因，世界才有得长。";
    } else if (action === "seed") {
      const raw = (body.text || "").trim();
      if (!raw) return NextResponse.json({ ok: false, error: "写点东西再种" }, { status: 400 });
      const parts = raw.split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
      if (body.mode === "intent") {
        const [faction, place, want] = parts;
        if (!faction || !want) {
          return NextResponse.json({ ok: false, error: "意图要写：势力｜地点｜想做什么" }, { status: 400 });
        }
        const intent: FactionIntent = {
          faction: faction.slice(0, 60),
          place: (place || places.current || "").slice(0, 60),
          want: want.slice(0, 120),
          intensity: 100,
          sinceTick: sim.tick,
        };
        sim = seedIntent(sim, intent);
        notice = `种下意图：${intent.faction} 要在 ${intent.place || "某处"} ${intent.want}。走一拍才可能兑现。`;
      } else {
        const [text, nRaw, placeRaw] = parts;
        if (!text) return NextResponse.json({ ok: false, error: "后果要写一句会发生什么" }, { status: 400 });
        const n = Number(nRaw);
        const after = Number.isFinite(n) && n > 0 ? Math.floor(n) : 2;
        // 地点是「到了那儿就知道」的唯一钩子：没地点的事，玩家走遍天下也匹配不上。
        // 因此支持第三段显式指定；不指定就挂在当前所在地。
        const place = (placeRaw || places.current || "").trim().slice(0, 60);
        const candidate = {
          tick: sim.tick + after,
          place,
          text: text.slice(0, 200),
          source: `seed:t${sim.tick}-${sim.consequences.length + 1}`,
        };
        sim = seedConsequence(sim, {
          id: `seed-${sim.tick}-${sim.consequences.length + 1}`,
          dueTick: candidate.tick,
          text: candidate.text,
          place: candidate.place,
          audience: [],
          // 玩家亲手种的因：分级只看语义（他自己的世界里可以有一个不存在的宗门）
          authored: true,
        });
        notice = place
          ? `种下后果：${after} 拍后「${candidate.text}」会在「${place}」成真——玩家走到那儿就会看见。`
          : `种下后果：${after} 拍后「${candidate.text}」会成真。没挂地点，玩家走到哪儿都不会自动撞上它（想挂就补第三段写地名）。`;
      }
    } else if (action === "setEvery") {
      const n = Number(body.every);
      every = Number.isFinite(n) ? Math.max(0, Math.min(60, Math.trunc(n))) : 3;
      notice = every === 0 ? "自动推演已关闭：世界不再自己走。" : `自动推演：每 ${every} 轮走一拍。`;
    } else if (action === "reset") {
      sim = { ...EMPTY_SIM };
      notice = "推演拍面已清空（已经发生过的事不会抹掉）。";
    }

    // 写前重读：面板推演与正文/聊天可能同时落库，只覆盖本次推演的三个键。
    const freshExt = await prisma.gameSession.findUnique({
      where: { id: sessionId }, select: { extensions: true },
    });
    const next = mergeExtensions(freshExt?.extensions ?? ext, { sim, worldEvents: events, tickEveryRounds: every });
    await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });

    // 返回给前端的，只有**这个人该知道的**。不知道的事连字段都不给——
    // 否则前端只要渲染出来，就变成全世界共有信息了。
    // 2026-12-12：这里原本写死 `viewerName = ""`，与 GET 是同一个错——
    // 没有名字，玩家亲手做的事也会被判「尚不知情」。playAs 上面已查到，别再吞掉。
    const viewerName = playAs;
    const viewerPlace = places.current || "";
    const known = selectKnownEvents(events, { name: viewerName, place: viewerPlace, acquaintances: peopleNames }, {
      atRound: round,
      maxItems: 20,
      budgetChars: 3200,
      witnessPlaces: events.map((e) => e.place).filter(Boolean),
      // 面板是作者的窗：自己种下的事必须看得见。角色视角另算（正文注入不带这个开关）。
      includeAuthored: true,
      // 作者窗（2026-12-01）：主角不知道的事也推演出来给作者看，标「尚不知情」。
      // 这正是这扇窗存在的意义——正文注入不带这个开关，信息差只在正文层生效。
      includeUnknown: true,
    });

    return NextResponse.json({
      ok: true,
      notice,
      ticked,
      tick: sim.tick,
      every,
      fresh,
      /** 玩家可见的事件（已按知情过滤） */
      events: known.map((k) => ({ ...k.event, awareness: k.awareness })),
      /** 面板里"全景"用的计数：只给数字，不给不知道的内容 */
      totals: { all: events.length, major: events.filter((e) => e.importance === "major").length },
      /** 此刻所在地的既成状态（到了这儿，这里已经被什么改变过） */
      here: placeStatusFrom(events, viewerPlace),
      /** 与提示词同源的渲染结果：面板看到的就是模型看到的，不搞两套口径 */
      facts: renderWorldFacts(known),
      pending: { intents: sim.factions.length, consequences: sim.consequences.length },
    });
  } catch (err) {
    const { error, status } = classifyError(err);
    return NextResponse.json({ ok: false, error }, { status });
  }
}

/** GET：只读当前推演状态（面板打开时拉一次，不推进世界）。 */
export async function GET(req: NextRequest) {
  try {
    const sessionId = (req.nextUrl.searchParams.get("sessionId") || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: { id: true, sagaId: true, currentRound: true, extensions: true, states: { orderBy: { round: "desc" }, take: 1, select: { entities: true } } },
    });
    if (!session) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });
    const ext = parseExtensions(session.extensions);
    const places = normalizePlaces(ext.places);
    const events = ext.worldEvents ? normalizeWorldEvents(ext.worldEvents) : [];
    // 只读也要带玩家身份：可见性判定靠名字，不靠猜（与 POST 同源）。
    const playAs = session.sagaId
      ? ((await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { playAsName: true } }))?.playAsName || "").trim()
      : "";
    const entities = ((session.states[0]?.entities as unknown as Array<{ name: string; type: string }>) || []);
    const peopleNames = entities
      .filter((e) => e.type === "character" && e.name && e.name !== playAs)
      .map((e) => e.name);
    /**
     * 面板的可见性判定必须带玩家名字（2026-12-12 真机打回）。
     *
     * 原来这里传的是 `name: ""`——等于告诉判定「这局没有玩家」：
     * `viewer.name && event.knownBy.includes(viewer.name)` 永假，
     * 「认识的人在事发地」那条也因为 acquaintances 传空而永假，
     * 于是**玩家自己刚在别处做完的事**（「你与林舟动了手」）在面板上被标成
     * 「不在某处 · 尚不知情 · 第 6 轮起」——开世看世界面板时满屏「尚不知情」。
     *
     * playAs 上面已经为「主角不进意图池」查过了，这里不该再吞掉它：
     * 数据有、消费端不读，就是静默失效。
     */
    const known = selectKnownEvents(events, {
      name: playAs,
      place: places.current || "",
      acquaintances: peopleNames,
    }, {
      atRound: session.currentRound || 0,
      maxItems: 20,
      budgetChars: 3200,
      witnessPlaces: events.map((e) => e.place).filter(Boolean),
      includeAuthored: true,
      includeUnknown: true,
    });
    return NextResponse.json({
      ok: true,
      tick: (ext.sim || EMPTY_SIM).tick,
      every: typeof ext.tickEveryRounds === "number" ? ext.tickEveryRounds : 3,
      events: known.map((k) => ({ ...k.event, awareness: k.awareness })),
      totals: { all: events.length, major: events.filter((e) => e.importance === "major").length },
      here: placeStatusFrom(events, places.current || ""),
      facts: renderWorldFacts(known),
      pending: { intents: (ext.sim || EMPTY_SIM).factions.length, consequences: (ext.sim || EMPTY_SIM).consequences.length },
    });
  } catch (err) {
    const { error, status } = classifyError(err);
    return NextResponse.json({ ok: false, error }, { status });
  }
}
