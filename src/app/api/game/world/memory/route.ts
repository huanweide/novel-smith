/**
 * GET /api/game/world/memory?sessionId=…&with=某人
 *
 * 人物卡「记忆」页签的只读数据源（2026-11-23 P0-4）。
 *
 * 只做三件事：读经历流 → 按人筛 → 交给界面。
 * 不调模型、不写库：看记忆不该花钱（用户定过的规矩：打开界面不许偷发请求）。
 *
 * 返回的 line 都是**客观第三人称的自然语言**（写入时就是），界面直接渲染。
 * 鬼谷踩过「记忆直接显示行为 JSON」，所以这里绝不回传结构化字段给界面拼。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseExtensions } from "@/core/game/session-extensions";
import {
  eventsOf,
  memoryTierOf,
  notableCountOf,
  type NpcEvent,
} from "@/core/game/world-memory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const sessionId = (url.searchParams.get("sessionId") || "").trim();
  const name = (url.searchParams.get("with") || "").trim();
  if (!sessionId) return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
  if (!name) return NextResponse.json({ ok: false, error: "要看谁的记忆" }, { status: 400 });

  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      extensions: true,
      saga: { select: { characterSheets: true } },
    },
  });
  if (!session) return NextResponse.json({ ok: false, error: "找不到这个会话" }, { status: 404 });

  const ext = parseExtensions(session.extensions);
  const all = (ext.npcEvents || []) as NpcEvent[];
  // 他知道的与关于他的，都算他的记忆（信息差在这里生效：不在 knownBy 的看不到）
  const mine = eventsOf(all, name, 60);

  const sheets = (session.saga?.characterSheets && typeof session.saga.characterSheets === "object")
    ? (session.saga.characterSheets as Record<string, { memory?: string }>)
    : {};

  return NextResponse.json({
    ok: true,
    name,
    /** 0=没记忆（杂鱼/无交集） 1=有经历无长期 2=值得记 */
    tier: memoryTierOf(all, name),
    notable: notableCountOf(all, name),
    /** 长期记忆（模型写的第一人称自述；2026-11-30 起不可手改，只读展示） */
    longTerm: sheets[name]?.memory || "",
    events: mine.map((e) => ({
      id: e.id,
      round: e.round,
      line: e.line,
      kind: e.kind,
      weight: e.weight,
    })),
  });
}
