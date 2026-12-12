/**
 * 探针：拆书 → 游戏本（2026-12-12）。
 *
 * 打构建产物（3001）的 POST /api/dissect/[id]/to-saga。
 * 会真建一个项目 + 一个游戏本（拆书转项目本来就这么干），所以跑完**必须清理**：
 *   · 删新建的 saga 及其章节
 *   · 删新建的项目与它的角色卡/世界书/风格卡/节点
 *   · 把 dissectionTask.convertedToProjectId 恢复成跑之前的值
 *
 * 用法：node_modules/tsx/dist/cli.mjs scripts/probe-dissect-to-saga.ts <taskId>
 */

import { prisma } from "../src/lib/prisma";

const BASE = "http://127.0.0.1:3001";

(async () => {
  const taskId = process.argv[2];
  if (!taskId) {
    console.error("缺少 taskId");
    process.exit(1);
  }

  const before = await prisma.dissectionTask.findUnique({
    where: { id: taskId },
    select: { convertedToProjectId: true, bookName: true, status: true },
  });
  if (!before) {
    console.error("任务不存在");
    process.exit(1);
  }
  console.log(`任务：《${before.bookName}》 status=${before.status} 旧项目=${before.convertedToProjectId ?? "无"}`);

  let createdSagaId: string | null = null;
  let createdProjectId: string | null = null;
  let failed = 0;
  const check = (label: string, ok: boolean, detail: string) => {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${detail}`);
  };

  try {
    const res = await fetch(`${BASE}/api/dissect/${taskId}/to-saga`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    createdSagaId = data.sagaId ?? null;
    createdProjectId = data.projectId ?? null;
    check("接口返回成功", res.ok && data.ok === true, data.message || data.error || `HTTP ${res.status}`);

    if (!createdSagaId) throw new Error("没拿到 sagaId");

    const saga = await prisma.gameSaga.findUnique({
      where: { id: createdSagaId },
      select: { id: true, title: true, projectId: true, causality: true },
    });
    check("游戏本建出来了", !!saga, saga?.title || "无");
    check("关联到新建的项目", !!saga?.projectId && saga.projectId === createdProjectId,
      `saga.projectId=${saga?.projectId}`);

    // 素材池：建本那一刻世界卡就该进账本（拆出来的设定不是空表）
    const env = (saga?.causality ?? null) as any;
    const cards = env?.narrative?.worldCards ?? [];
    check("世界卡池有条目", Array.isArray(cards) && cards.length > 0, `${cards.length} 张`);

    const chapters = await prisma.gameSagaChapter.findMany({
      where: { sagaId: createdSagaId },
      select: { index: true, title: true },
    });
    check("首章已备好", chapters.length === 1 && chapters[0]!.index === 1, JSON.stringify(chapters));

    const charCount = createdProjectId
      ? await prisma.characterCard.count({ where: { projectId: createdProjectId } })
      : 0;
    const loreCount = createdProjectId
      ? await prisma.lorebookEntry.count({ where: { projectId: createdProjectId } })
      : 0;
    check("角色与世界书落进项目", charCount + loreCount > 0, `角色 ${charCount} / 世界书 ${loreCount}`);

    console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项未通过`);
  } finally {
    // ─── 清理：先删自己建的东西，再把任务指回原项目 ───
    if (createdSagaId) {
      await prisma.gameSagaChapter.deleteMany({ where: { sagaId: createdSagaId } });
      await prisma.gameSaga.delete({ where: { id: createdSagaId } }).catch(() => {});
    }
    if (createdProjectId) {
      await prisma.characterCard.deleteMany({ where: { projectId: createdProjectId } }).catch(() => {});
      await prisma.lorebookEntry.deleteMany({ where: { projectId: createdProjectId } }).catch(() => {});
      await prisma.styleCard.deleteMany({ where: { projectId: createdProjectId } }).catch(() => {});
      await prisma.storyNode.deleteMany({ where: { projectId: createdProjectId } }).catch(() => {});
      await prisma.project.delete({ where: { id: createdProjectId } }).catch(() => {});
    }
    await prisma.dissectionTask.update({
      where: { id: taskId },
      data: { convertedToProjectId: before.convertedToProjectId },
    }).catch(() => {});
    console.log("已清理（游戏本 / 项目 / 任务指向已还原）");
    await prisma.$disconnect();
  }
  process.exit(failed === 0 ? 0 : 1);
})();
