/**
 * 游戏本 · 导出设定（2026-12-05）
 *
 * 用户令：「在我的界面应该有一个导出设定……支持两种：
 *   ① 只导出探讨的初始设定；② 导出目前的所有设定。」
 *
 * 两种范围都从同一份真相读：
 *   - initial：建本时冻结的 sourceSnapshot（探讨聊出来的世界/角色/世界书）；
 *   - current：在它之上叠当前角色卡、世界卡、故事线与因果种子。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { envelopeSeeds, readNarrative } from "@/core/game/narrative/ledger";

type Params = { params: Promise<{ sagaId: string }> };

export async function GET(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const scope = new URL(req.url).searchParams.get("scope") === "initial" ? "initial" : "current";
    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: {
        title: true,
        sourceSnapshot: true,
        characterSheets: true,
        playAsName: true,
        causality: true,
      },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    let snapshot: any = {};
    try { snapshot = JSON.parse(saga.sourceSnapshot || "{}"); } catch { /* ignore */ }
    const sheets: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? (saga.characterSheets as Record<string, any>)
        : {};
    const ledger = readNarrative((saga as any).causality);

    const setup = {
      bookName: snapshot.bookName || saga.title,
      synopsis: snapshot.synopsis || "",
      characters: Array.isArray(snapshot.characters) ? snapshot.characters : [],
      lore: Array.isArray(snapshot.lore) ? snapshot.lore : [],
    };

    const payload = scope === "initial"
      ? {
          kind: "novel-smith-world-setup",
          version: 1,
          scope,
          exportedAt: new Date().toISOString(),
          title: saga.title,
          setup,
        }
      : {
          kind: "novel-smith-world-setup",
          version: 1,
          scope,
          exportedAt: new Date().toISOString(),
          title: saga.title,
          playAsName: saga.playAsName,
          setup,
          /** 当前角色卡（含改名、档案、背包等玩家侧改动） */
          characters: Object.values(sheets),
          /** 当前世界卡（15 类，含未确认的） */
          worldCards: ledger.worldCards,
          /** 故事线 / 伏笔 / 因果种子 */
          storylines: ledger.storylines,
          causality: envelopeSeeds((saga as any).causality),
        };

    const filename = `${saga.title || "未命名世界"}-${scope === "initial" ? "初始探讨设定" : "当前全部设定"}.json`;
    return new NextResponse(JSON.stringify(payload, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "导出失败" }, { status: 500 });
  }
}
