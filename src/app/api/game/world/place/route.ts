/**
 * /api/game/world/place —— 地点资产（P3，2026-11-23）
 *
 * GET  ?sessionId=            → 这一局有哪些地方"有内容"，此刻脚下那处是什么
 * POST {sessionId, action}    → discover（生成一个有名字的秘境）/ explore（推一段）/ claim（占下来）
 *
 * 三条硬规矩（与 world-places.ts 同源）：
 *   ① **必须是有名字的地方**：泛称建不了资产（名字都没有的地方，玩家第二天不认）；
 *   ② **探索不新增模型调用**：这里只改状态 + 给一句"发生了什么"，正文怎么写是正文的事；
 *   ③ **必须在场**：不在那儿就不能探、不能占（否则地图上随手点一下就能通关）。
 *
 * 写库一律 `mergeExtensions`（写前重读）：探索期间玩家可能在聊天，整份写回会把聊天吞掉。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { mergeExtensions, parseExtensions } from "@/core/game/session-extensions";
import { normalizePlaces, registerPlace } from "@/core/game/place-ledger";
import { appendEvent } from "@/core/game/world-memory";
import {
  EXPLORE_STAGES, claimPlace, describeAsset, exploreStep, findAsset, isAt,
  makeSecretPlace, normalizeAssets, upsertAsset,
  type PlaceAsset,
} from "@/core/game/world-places";

function stableSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

async function load(sessionId: string) {
  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true, sagaId: true, currentRound: true, extensions: true,
      saga: { select: { playAsName: true } },
    },
  });
  if (!session) return null;
  const ext = parseExtensions(session.extensions);
  const places = normalizePlaces(ext.places);
  return {
    session,
    ext,
    places,
    assets: normalizeAssets(ext.placeAssets),
    round: session.currentRound || 0,
    me: (session.saga?.playAsName || "").trim() || "你",
    seed: stableSeed(session.id),
  };
}

type Body = {
  sessionId?: string;
  action?: "discover" | "explore" | "claim";
  /** 要探/要占的地方（空＝脚下那处） */
  name?: string;
  /** discover 用的提示：想生成秘境还是废墟 */
  kind?: "secret" | "ruin";
};

export async function GET(req: Request) {
  try {
    const sessionId = (new URL(req.url).searchParams.get("sessionId") || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const ctx = await load(sessionId);
    if (!ctx) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    const here = ctx.places.current;
    const atHere = here ? ctx.assets.filter((a) => isAt(a, here)) : [];
    // 优先显示还没探空的那处：同一片地方可能挂了两处，先说"还能做什么"
    const hereAsset = atHere.find((a) => !a.exhausted) || atHere[0];
    return NextResponse.json({
      ok: true,
      round: ctx.round,
      here,
      /** 脚下这处有没有内容 */
      hereAsset: hereAsset ? { ...hereAsset, line: describeAsset(hereAsset) } : null,
      /** 这局有内容的地方（面板列它，不列全部地名——没内容的地方没什么可说） */
      assets: ctx.assets.map((a) => ({ ...a, line: describeAsset(a) })),
      /** 已知地名（可以拿来"生成一个秘境"或"占下来"） */
      known: ctx.places.known,
      stages: EXPLORE_STAGES,
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "读地点失败" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Body;
    const sessionId = (body.sessionId || "").trim();
    if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    const ctx = await load(sessionId);
    if (!ctx) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

    const round = ctx.round;
    const action = body.action || "explore";
    let assets = ctx.assets;
    let places = ctx.places;
    const events: Array<Parameters<typeof appendEvent>[1]> = [];
    let note = "";
    let loot: PlaceAsset["yield"] | undefined;
    let hurt = 0;
    let asset: PlaceAsset | undefined;

    // ── 生成一个有名字的秘境（零模型：字库 + 哈希） ──────────────────────
    if (action === "discover") {
      const taken = [...places.known, ...assets.map((a) => a.name)];
      // 挂在脚下这处旁边：否则生成出来的秘境玩家永远走不到（正文不负责精确移动）
      const made = makeSecretPlace({
        seed: ctx.seed, round: round + 1, kind: body.kind, taken,
        near: places.current || undefined,
      });
      assets = upsertAsset(assets, made);
      places = registerPlace(places, made.name);
      asset = made;
      note = `听说${made.name}那边有东西——不过没人说清里头是什么。`;
      events.push({
        line: `${ctx.me}听说了${made.name}`,
        kind: "witness",
        who: [ctx.me],
        knownBy: [ctx.me],
        round: round + 1,
        weight: "minor",
        seed: ctx.seed,
      });
    }

    // ── 推一段 / 占下来：都必须在场 ──────────────────────────────────────
    if (action === "explore" || action === "claim") {
      const target = (body.name || "").trim();
      if (!places.current && !target) {
        return NextResponse.json({ ok: false, error: "你还不知道自己在哪，先走到一个地方" }, { status: 409 });
      }
      // 有名字就按名字找；没给就找脚下（优先还没探空的那处——不然点「占下来」会撞到一个
      // 已经被搬空的秘境上，玩家看到的是"占了也是空地"，而他其实想占旁边那个新地方）
      const atHere = assets.filter((a) => isAt(a, places.current));
      const found = target
        ? findAsset(assets, target)
        : (atHere.find((a) => !a.exhausted) || atHere[0]);
      if (!found) {
        return NextResponse.json({ ok: false, error: `${target || places.current}没什么可探的` }, { status: 409 });
      }
      if (!isAt(found, places.current)) {
        return NextResponse.json({ ok: false, error: `你不在${found.name}——先过去` }, { status: 409 });
      }

      if (action === "claim") {
        const r = claimPlace(found, { by: ctx.me, round: round + 1 });
        if (!r.ok) return NextResponse.json({ ok: false, error: r.reason }, { status: 409 });
        assets = upsertAsset(assets, r.asset);
        asset = r.asset;
        note = r.note;
        events.push({
          line: `${ctx.me}把${r.asset.name}占了下来`,
          kind: "witness",
          who: [ctx.me],
          knownBy: [ctx.me],
          round: round + 1,
          weight: "notable",
          seed: ctx.seed,
        });
      } else {
        const r = exploreStep(found, { seed: ctx.seed, round: round + 1, player: ctx.me });
        if (!r.ok) return NextResponse.json({ ok: false, error: r.reason }, { status: 409 });
        assets = upsertAsset(assets, r.asset);
        asset = r.asset;
        note = r.note;
        loot = r.loot;
        hurt = r.hurt || 0;
        events.push({
          line: r.note,
          kind: "witness",
          who: [ctx.me],
          knownBy: [ctx.me],
          round: round + 1,
          weight: r.outcome === "step" ? "minor" : "notable",
          seed: ctx.seed,
        });
      }
    }

    // 写库：写前重读，只覆盖这一层改的键
    const fresh = await prisma.gameSession.findUnique({ where: { id: sessionId }, select: { extensions: true } });
    const latest = fresh?.extensions ?? ctx.ext;
    const latestParsed = parseExtensions(latest);
    let evs = latestParsed.npcEvents;
    for (const e of events) evs = appendEvent(evs, e);
    const next = mergeExtensions(latest, {
      placeAssets: assets,
      places,
      ...(evs ? { npcEvents: evs } : {}),
    });
    await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });

    // 探到的东西真的到手：写进当前轮的背包（拿不到东西的探索等于没探索）
    let carried = false;
    if (loot?.kind === "item") {
      try {
        const st = await prisma.gameState.findFirst({
          where: { sessionId }, orderBy: { round: "desc" },
          select: { id: true, items: true },
        });
        if (st) {
          const items = Array.isArray(st.items) ? [...(st.items as any[])] : [];
          const name = String(loot.name || "").trim();
          if (name && !items.some((it) => it && it.name === name)) {
            items.push({ name, category: "quest", owner: ctx.me, desc: loot.desc || `${asset?.name || ""}里找到的` });
            await prisma.gameState.update({ where: { id: st.id }, data: { items: items as any } });
            carried = true;
          } else if (name) {
            carried = true; // 已经有了，不重复占包
          }
        }
      } catch {
        // 背包写失败不回滚探索（否则玩家白走三段）——但要在返回里说清"没入包"
      }
    }

    return NextResponse.json({
      ok: true,
      note,
      action,
      asset: asset ? { ...asset, line: describeAsset(asset) } : null,
      loot: loot ? { ...loot, carried } : null,
      hurt,
      assets: assets.map((a) => ({ ...a, line: describeAsset(a) })),
      known: places.known,
      here: places.current,
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "地点操作失败" }, { status: 500 });
  }
}
