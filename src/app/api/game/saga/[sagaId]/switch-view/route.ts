/**
 * 换视角（2026-11-26）—— 服务端权威闸门
 *
 * POST /api/game/saga/[sagaId]/switch-view
 * body: { mode: "accept-death" | "take-over", target?: string }
 *
 * 铁律（服务端重跑，前端绕过也没用）：
 *   - 主角没死 → 400，拒绝换人
 *   - 接受死亡 → narrativeMode=third、playAsName=null
 *   - 换人 → playAsName=target，关系账从 target 自己的档案派生
 *   - 旧视角好感账归档到旧主角卡 viewRelations，不丢历史
 *   - 换人后必须切下一章才继续叙事（前端负责建章/进入）
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  resolveViewerSwitch, type RelationMap, type SheetWithViewerRelations,
} from "@/core/game/play-switch";

type Params = { params: Promise<{ sagaId: string }> };

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();
    const mode = body?.mode;
    if (mode !== "accept-death" && mode !== "take-over") {
      return NextResponse.json({ error: "mode 必须是 accept-death 或 take-over" }, { status: 400 });
    }
    const target = typeof body?.target === "string" ? body.target.trim() : "";

    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const sheets = (saga.characterSheets && typeof saga.characterSheets === "object"
      ? saga.characterSheets : {}) as Record<string, SheetWithViewerRelations>;
    const viewer = saga.playAsName || "";

    // 死亡判定：主角卡上 dead===true（引擎只在正文明写 RESULT|丧命 且 kill 时才写这个标记）
    const protagonistDead = !!viewer && !!sheets[viewer]?.dead;
    const currentViewer = viewer || "主角";

    const result = resolveViewerSwitch({
      protagonistDead,
      currentViewer,
      currentRelations: (saga.relations || {}) as RelationMap,
      sheets,
    }, mode, target || undefined);

    if (!result.ok) {
      return NextResponse.json({ error: result.reason || "换人未满足前提" }, { status: 400 });
    }

    // 合并写回各卡（viewRelations 深合并，别冲掉已有存档）
    const nextSheets: Record<string, any> = { ...sheets };
    for (const [name, patch] of Object.entries(result.sheetPatches)) {
      const prev = nextSheets[name] || { name };
      nextSheets[name] = {
        ...prev,
        viewRelations: { ...(prev.viewRelations || {}), ...(patch.viewRelations || {}) },
      };
    }

    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: {
        narrativeMode: result.narrativeMode,
        playAsName: result.playAsName,
        relations: result.relations as any,
        characterSheets: nextSheets as any,
      },
    });

    return NextResponse.json({
      ok: true,
      narrativeMode: result.narrativeMode,
      playAsName: result.playAsName,
      relations: result.relations,
      mustAdvanceChapter: result.mustAdvanceChapter,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "换人失败" }, { status: 500 });
  }
}
