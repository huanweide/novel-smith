/**
 * 游戏本 · 墨灵操作执行（2026-12-05）
 *
 * 一条提案一次执行。前端必须逐条点「采纳」才会走到这里；
 * 服务端再校验一次字段与权限，拒绝非法改动。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  envelopeSeeds,
  normalizeWorldCard,
  readNarrative,
  writeEnvelope,
} from "@/core/game/narrative/ledger";
import { ALL_WORLD_CATEGORIES } from "@/lib/world-category-classifier";
import { looksLikePersonName } from "@/core/game/character-admission";

type Params = { params: Promise<{ sagaId: string }> };

const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();
    const op = body?.op;
    if (!op || typeof op !== "object") return bad("缺少操作");
    const type = str(op.op, 40);
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    let snapshot: any = {};
    try { snapshot = JSON.parse(saga.sourceSnapshot || "{}"); } catch { /* ignore */ }
    const sheets: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};

    // ── 角色：改名 / 删除 / 修改 / 新增 ───────────────────────
    if (type === "rename_character") {
      const name = str(op.name, 30);
      const newName = str(op.newName, 30);
      if (!name || !newName) return bad("改名需要旧名和新名");
      if (!looksLikePersonName(newName)) return bad("新名字不像人物名，换一个吧");
      const prev = sheets[name] || { name };
      delete sheets[name];
      sheets[newName] = { ...prev, name: newName, updatedAt: new Date().toISOString() };
      for (const s of Object.values(sheets)) {
        if (Array.isArray(s?.relations)) {
          s.relations = s.relations.map((r: any) => (r?.name === name ? { ...r, name: newName } : r));
        }
      }
      if (Array.isArray(snapshot.characters)) {
        snapshot.characters = snapshot.characters.map((c: any) => (c?.name === name ? { ...c, name: newName } : c));
      }
      const playAsName = saga.playAsName === name ? newName : saga.playAsName;
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { characterSheets: sheets, sourceSnapshot: JSON.stringify(snapshot), playAsName },
      });
      return NextResponse.json({ ok: true, result: { name: newName } });
    }

    if (type === "delete_character") {
      const name = str(op.name, 30);
      if (!name) return bad("缺少角色名");
      if (saga.playAsName === name) return bad("这是当前扮演的角色，先换人再删");
      delete sheets[name];
      if (Array.isArray(snapshot.characters)) {
        snapshot.characters = snapshot.characters.filter((c: any) => c?.name !== name);
      }
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { characterSheets: sheets, sourceSnapshot: JSON.stringify(snapshot) },
      });
      return NextResponse.json({ ok: true, result: { name } });
    }

    if (type === "update_character") {
      const name = str(op.name, 30);
      if (!name) return bad("缺少角色名");
      const patch = op.patch && typeof op.patch === "object" ? op.patch : {};
      const allowed = ["role", "title", "background", "personality", "appearance", "speech", "faction", "realm", "notes"];
      const next: any = { ...(sheets[name] || { name }), name, updatedAt: new Date().toISOString() };
      for (const k of allowed) if (typeof patch[k] === "string") next[k] = String(patch[k]).slice(0, 2000);
      sheets[name] = next;
      await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: sheets } });
      return NextResponse.json({ ok: true, result: { name } });
    }

    if (type === "add_character") {
      const name = str(op.name, 30);
      if (!name || !looksLikePersonName(name)) return bad("这个名字不像人物名");
      if (sheets[name]) return bad("这个角色已经存在");
      sheets[name] = {
        name,
        role: str(op.role, 60) || undefined,
        background: str(op.background, 2000) || undefined,
        updatedAt: new Date().toISOString(),
      };
      if (Array.isArray(snapshot.characters) && !snapshot.characters.some((c: any) => c?.name === name)) {
        snapshot.characters.push({ name, role: str(op.role, 60), background: str(op.background, 2000) });
      }
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { characterSheets: sheets, sourceSnapshot: JSON.stringify(snapshot) },
      });
      return NextResponse.json({ ok: true, result: { name } });
    }

    if (type === "rename_saga") {
      const newName = str(op.newName, 80);
      if (!newName) return bad("缺少新世界名");
      await prisma.gameSaga.update({ where: { id: sagaId }, data: { title: newName } });
      return NextResponse.json({ ok: true, result: { title: newName } });
    }

    // ── 世界卡 / 物品 / 故事：都落在叙事账本 ──────────────────
    const ledger = readNarrative(saga.causality);
    const seeds = envelopeSeeds(saga.causality);
    let next = ledger;
    const category = (raw: unknown): (typeof ALL_WORLD_CATEGORIES)[number] =>
      ALL_WORLD_CATEGORIES.includes(raw as any) ? (raw as any) : "custom";

    if (type === "add_world_card" || type === "add_item" || type === "add_story") {
      const isItem = type === "add_item";
      const isStory = type === "add_story";
      const title = str(isItem ? op.name : op.title, 80);
      const content = str(isItem ? (op.desc || op.content) : op.content, 900);
      if (!title || !content) return bad("这张卡还缺标题或内容");
      if (next.worldCards.some((c) => c.title === title)) return bad("同名卡片已经存在");
      const card = normalizeWorldCard({
        id: `w_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title,
        category: isItem ? "item" : isStory ? "history" : category(op.category),
        content,
        depth: isItem ? 1 : 2,
        enabled: true,
        reviewStatus: "approved",
        source: "player",
        createdRound: next.updatedRound,
        keys: [title],
        ...(isItem && str(op.owner, 30) ? { keys: [title, str(op.owner, 30)] } : {}),
      });
      if (!card) return bad("这张卡的内容不合法");
      next = { ...next, worldCards: [...next.worldCards, card] };
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { causality: writeEnvelope(saga.causality, seeds, next) as any },
      });

      // 物品同时进当前会话背包（最新一轮的 GameState.items）
      if (isItem) {
        const session = await prisma.gameSession.findFirst({
          where: { sagaId },
          orderBy: { updatedAt: "desc" },
          select: { id: true },
        });
        if (session) {
          const state = await prisma.gameState.findFirst({
            where: { sessionId: session.id },
            orderBy: { round: "desc" },
          });
          if (state) {
            const items = Array.isArray(state.items) ? (state.items as any[]) : [];
            if (!items.some((i) => i?.name === title)) {
              items.push({ name: title, qty: 1, source: "墨灵" });
              await prisma.gameState.update({ where: { id: state.id }, data: { items } });
            }
          }
        }
      }
      return NextResponse.json({ ok: true, result: { title, category: card.category } });
    }

    if (type === "update_world_card") {
      const title = str(op.title, 80);
      if (!title) return bad("缺少卡片标题");
      const idx = next.worldCards.findIndex((c) => c.title === title);
      if (idx < 0) return bad("没找到这张世界卡");
      const before = next.worldCards[idx];
      const patched = normalizeWorldCard({
        ...before,
        ...(str(op.content, 900) ? { content: str(op.content, 900) } : {}),
        ...(op.category ? { category: category(op.category) } : {}),
      });
      if (!patched) return bad("修改后的内容不合法");
      next = { ...next, worldCards: next.worldCards.map((c, i) => (i === idx ? patched : c)) };
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { causality: writeEnvelope(saga.causality, seeds, next) as any },
      });
      return NextResponse.json({ ok: true, result: { title: patched.title } });
    }

    if (type === "delete_world_card") {
      const title = str(op.title, 80);
      if (!title) return bad("缺少卡片标题");
      const hit = next.worldCards.find((c) => c.title === title);
      if (!hit) return bad("没找到这张世界卡");
      next = { ...next, worldCards: next.worldCards.filter((c) => c.title !== title) };
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { causality: writeEnvelope(saga.causality, seeds, next) as any },
      });
      return NextResponse.json({ ok: true, result: { title } });
    }

    return bad("这个操作暂时不支持");
  } catch (e: any) {
    console.error("[game/assistant/apply] 失败:", e);
    return NextResponse.json({ error: e?.message || "执行失败" }, { status: 500 });
  }
}
