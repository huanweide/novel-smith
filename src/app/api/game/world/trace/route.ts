/**
 * GET /api/game/world/trace?sessionId=…&with=某人
 *
 * 人物卡「交往」页的只读数据源（2026-11-28）。
 *
 * 用户原话：「npc 面板可以打开其交往信息（可以不看，我们和他的聊天记录也在里头），
 *           查看工整的信息，例如他的头像和一个不认识的头像」
 *
 * 只做三件事：读账本 → 按人筛 → 交给界面。
 * **不调模型、不写库**：打开一张卡不该花钱（这条从人物卡「记忆」页沿用）。
 *
 * 一条信息差纪律：这里给的是「他档案上查得到的」——他和谁往来过（社交流水本来就带
 * knownBy，玩家看到的是概述，不是私聊全文）。NPC 之间的私聊**内容**不从这里出去，
 * 只出现在玩家自己在场的那几条会话里。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseExtensions } from "@/core/game/session-extensions";
import { pendingOf, traceOf } from "@/core/game/npc-trace";
import type { NpcEvent } from "@/core/game/world-memory";
import type { SocialLogEntry } from "@/core/game/world-social";
import type { GameItem } from "@/core/game/types";

export const dynamic = "force-dynamic";

interface SheetLike {
  deeds?: Array<{ round: number; text: string }>;
  chapters?: Array<{ title: string; round: number; text: string }>;
  pursuit?: { what: string; step: number; of: number; place?: string } | null;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const sessionId = (url.searchParams.get("sessionId") || "").trim();
  const name = (url.searchParams.get("with") || "").trim();
  if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
  if (!name) return NextResponse.json({ ok: false, error: "要看谁的往来" }, { status: 400 });

  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      extensions: true,
      saga: { select: { playAsName: true, characterSheets: true } },
    },
  });
  if (!session) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

  const ext = parseExtensions(session.extensions);
  const playerName = (session.saga?.playAsName || "").trim();
  const sheets = (session.saga?.characterSheets && typeof session.saga.characterSheets === "object")
    ? (session.saga.characterSheets as Record<string, SheetLike>)
    : {};
  const sheet = sheets[name] || {};

  // 物品只在每轮快照里（GameState.items）：最新那轮就是此刻他背包里的样子
  const last = await prisma.gameState.findFirst({
    where: { sessionId },
    orderBy: { round: "desc" },
    select: { items: true },
  });
  const items = Array.isArray(last?.items) ? (last.items as unknown as GameItem[]) : [];

  const entries = traceOf({
    name,
    playerName,
    events: (ext.npcEvents || []) as NpcEvent[],
    socialLog: (ext.socialLog || []) as SocialLogEntry[],
    deeds: sheet.deeds,
    chapters: sheet.chapters,
    items,
    /** 「他这一章里见了谁」靠名字：这一局认得的全部人（含他自己，函数里会排除） */
    knownNames: Object.keys(sheets),
  });

  const pending = pendingOf({
    name,
    pursuit: sheet.pursuit,
    promises: (ext.promises || []) as Array<{ by: string; what: string; dueRound?: number; status?: string }>,
  });

  /**
   * 「我们和他的聊天记录也在里头」——只给玩家在场的会话。
   *
   * 老存档的 members 里玩家可能写作「你」（早期写法），所以两种都认；
   * 认漏了不会显示别人的私聊，只会少一条入口，方向是安全的那边。
   */
  const me = new Set([playerName, "你"].filter(Boolean));
  const chats = (ext.threads || [])
    .filter((t) => {
      const members = (t.members || []) as string[];
      return members.includes(name) && members.some((m) => me.has(m));
    })
    .map((t) => {
      const msgs = (t.messages || []) as Array<{ text?: string; round?: number; by?: string }>;
      const lastMsg = msgs[msgs.length - 1];
      return {
        id: String(t.id || ""),
        kind: t.kind === "group" ? "group" : "dm",
        round: Number(t.lastRound || t.openedRound || lastMsg?.round || 0),
        count: msgs.length,
        lastText: String(lastMsg?.text || t.topic || "（还没有话）").slice(0, 80),
      };
    })
    .sort((a, b) => b.round - a.round);

  return NextResponse.json({
    ok: true,
    name,
    playerName,
    pending,
    entries,
    chats,
  });
}
