/**
 * POST /api/import/review-all —— 一键审核通过（批 ③）
 *
 * 把项目内所有「自动填表待审」（reviewStatus=pending）的角色卡与世界书词条
 * 全部置为 approved。逐条修改仍走各自面板；本接口只做批量放行。
 *
 * 返回放行数量，前端按钮显示「已通过 N 项」。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api-error";
import { badRequest } from "@/lib/validators";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { projectId?: string };
    const projectId = String(body.projectId ?? "");
    if (!projectId) return badRequest("缺少 projectId", "projectId");

    const [chars, entries] = await prisma.$transaction([
      prisma.characterCard.updateMany({ where: { projectId, reviewStatus: "pending" }, data: { reviewStatus: "approved" } }),
      prisma.lorebookEntry.updateMany({ where: { projectId, reviewStatus: "pending" }, data: { reviewStatus: "approved" } }),
    ]);

    return NextResponse.json({
      ok: true,
      approved: { characters: chars.count, lorebookEntries: entries.count },
      message: `已全部通过：角色卡 ${chars.count} 张、世界书词条 ${entries.count} 条`,
    });
  } catch (err) {
    return jsonError(err);
  }
}
