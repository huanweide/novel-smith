/**
 * POST /api/dissect/[id]/to-saga —— 拆书结果一键变成**游戏本**（2026-12-12 用户令）。
 *
 * 原来拆书只有「转为项目」一个出口，于是想把拆出来的世界拿去玩，得先转项目、
 * 再回游戏页派生一本——三步，而且没人知道第二步在哪。
 *
 * 做法上刻意**不重写一遍**：先调 `convertToProject`（角色卡/世界书/风格卡那套已经
 * 在用的落库逻辑），再按游戏本的形状补两样——整库素材池（causality）与首章。
 * 两份逻辑一旦分开写，迟早长成两个不一样的世界。
 *
 * body: { modifications?: string, title?: string }
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { convertToProject } from "@/core/dissect/engine";
import { loadProjectMaterials } from "@/lib/materials";
import { cardsFromMaterials } from "@/core/game/materials";
import { seedLedgerFromCards } from "@/core/game/narrative/ledger";

type Params = { params: Promise<{ id: string }> };

export const maxDuration = 300;

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const modifications = typeof body.modifications === "string" ? body.modifications : undefined;
    const titleHint = typeof body.title === "string" ? body.title.trim() : "";

    const task = await prisma.dissectionTask.findUnique({
      where: { id },
      select: { id: true, status: true, bookName: true, taskName: true },
    });
    if (!task) return NextResponse.json({ ok: false, error: "拆书任务不存在" }, { status: 404 });
    if (task.status !== "completed") {
      return NextResponse.json({ ok: false, error: "拆解尚未完成，无法转为游戏本" }, { status: 400 });
    }
    // ① 先落成项目：角色卡、世界书、风格卡、总纲都在这条现成链路里
    const projectId = await convertToProject(id, modifications);

    // ② 再按游戏本形状补：整库素材池 + 首章
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, synopsis: true },
    });
    if (!project) return NextResponse.json({ ok: false, error: "项目已建但读取失败" }, { status: 500 });

    const materials = await loadProjectMaterials(projectId);
    const seeded = cardsFromMaterials(materials).cards;

    const saga = await prisma.gameSaga.create({
      data: {
        projectId,
        title: titleHint || `游戏本 · ${project.name}`,
        sourceSnapshot: JSON.stringify({
          bookName: project.name,
          synopsis: project.synopsis || "",
          chapters: [],
          derivedFrom: "dissect",
          derivedAt: new Date().toISOString(),
        }),
        // 建本那一刻，拆出来的整库设定就是这一本的世界卡池
        causality: seedLedgerFromCards(seeded) as any,
      },
      select: { id: true, title: true },
    });
    await prisma.gameSagaChapter.create({
      data: { sagaId: saga.id, index: 1, title: "第一章" },
    });

    return NextResponse.json({
      ok: true,
      sagaId: saga.id,
      projectId,
      title: saga.title,
      message: `已建游戏本《${saga.title}》：世界卡池 ${seeded.length} 张，首章已备好`,
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "转为游戏本失败" },
      { status: 500 },
    );
  }
}
