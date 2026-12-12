import { jsonError } from "@/lib/api-error";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { babyloreFill, revertBabyloreFill } from "@/core/babylore/fill";

export const maxDuration = 120;

// POST /api/babylore/fill
//   旧用法：{ projectId, chapterText, tableKeys? }
//   新用法（2026-12-05 重新填表）：{ projectId, nodeId, revert? }
//     - nodeId：直接从库里读该章当前正文，重写后用它覆盖旧填表
//     - revert=true：先撤销该章上一次的填表批次，再按当前正文重填，避免旧逻辑残留
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as any;
    const { projectId, tableKeys, revert } = body;
    if (!projectId) {
      return NextResponse.json({ error: "缺少 projectId" }, { status: 400 });
    }

    let chapterText: string = typeof body.chapterText === "string" ? body.chapterText : "";
    const nodeId: string = typeof body.nodeId === "string" ? body.nodeId : "";
    let chapterOrder: number | undefined;
    let source: string | undefined;

    if (nodeId) {
      const node = await prisma.storyNode.findFirst({
        where: { id: nodeId, deletedAt: null },
        select: { id: true, type: true, content: true, order: true },
      });
      if (!node) {
        return NextResponse.json({ error: "章节不存在或已在回收站" }, { status: 404 });
      }
      if (node.type !== "chapter") {
        return NextResponse.json({ error: "只能对章节重新填表" }, { status: 400 });
      }
      if (!(node.content || "").trim()) {
        return NextResponse.json({ error: "该章还没有正文，无需填表" }, { status: 400 });
      }
      chapterText = node.content || "";
      chapterOrder = node.order;
      source = "refill";
      // 重写后重填：先撤销该章上一轮填表（精确还原新增/被改的旧行），再按新正文填
      if (revert === true) {
        await revertBabyloreFill(projectId, nodeId).catch(() => null);
      }
    } else if (!chapterText) {
      return NextResponse.json({ error: "缺少 projectId 或 chapterText" }, { status: 400 });
    }

    const res = await babyloreFill(projectId, chapterText, {
      tableKeys,
      nodeId: nodeId || undefined,
      chapterOrder,
      source,
    });
    return NextResponse.json(res);
  } catch (e) {
    return jsonError(e);
  }
}
