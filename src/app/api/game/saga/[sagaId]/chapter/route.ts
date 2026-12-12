/**
 * 游戏本章节 —— 新建
 *
 * POST /api/game/saga/[sagaId]/chapter
 *  - { title?, outline? }：在游戏本末尾追加一章（index 自动递增）
 *    章号自动：既有最大 index + 1；标题缺省「第N章」
 *
 * PATCH /api/game/saga/[sagaId]/chapter
 *  - { chapterId, content }：把这一章正文换回某个版本
 *    只给一件事用：结束本章时游戏写的正文覆盖了原正文，玩家选「保留原正文」时恢复。
 *    白名单只有 content —— 别的字段一律不认（章纲/标题不走这里）。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ sagaId: string }> };

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { id: true } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const body = await req.json().catch(() => ({}));
    /**
     * 收尾后的“备好下一章”必须幂等（2026-12-06 QA）：
     * 引擎与前端都可能触发 ensure。调用方传 currentIndex/currentChapterId 时，
     * 目标固定为“当前章 + 1”；已存在就直接复用，不能再按 max+1 建出第 3、4 章。
     * 玩家手动“新章”不传这些字段，仍允许在末尾追加。
     */
    let fixedIndex: number | null = null;
    if (typeof body.currentChapterId === "string" && body.currentChapterId.trim()) {
      const current = await prisma.gameSagaChapter.findFirst({
        where: { id: body.currentChapterId, sagaId },
        select: { index: true },
      });
      if (!current) return NextResponse.json({ error: "当前章节不存在" }, { status: 404 });
      fixedIndex = current.index + 1;
    } else if (Number.isInteger(body.currentIndex) && body.currentIndex > 0) {
      const current = await prisma.gameSagaChapter.findFirst({
        where: { sagaId, index: body.currentIndex },
        select: { id: true },
      });
      if (!current) return NextResponse.json({ error: "当前章节不存在" }, { status: 404 });
      fixedIndex = body.currentIndex + 1;
    }

    if (fixedIndex != null) {
      const existing = await prisma.gameSagaChapter.findFirst({
        where: { sagaId, index: fixedIndex },
      });
      if (existing) return NextResponse.json({ ok: true, chapter: existing, reused: true });
    }

    const max = await prisma.gameSagaChapter.aggregate({
      where: { sagaId },
      _max: { index: true },
    });
    const index = fixedIndex ?? ((max._max.index ?? 0) + 1);
    try {
      const chapter = await prisma.gameSagaChapter.create({
        data: {
          sagaId,
          index,
          title: (body.title || "").trim() || `第${index}章`,
          outline: typeof body.outline === "string" && body.outline.trim() ? body.outline.trim() : null,
        },
      });
      return NextResponse.json({ ok: true, chapter, reused: false });
    } catch (e: any) {
      // 两个并发请求都查不到下一章时，(sagaId,index) 唯一约束只放一个进去。
      // 另一个回查并复用它；不能把唯一冲突直接抛给玩家，更不能改成 max+1 再建一章。
      if (e?.code === "P2002") {
        const existing = await prisma.gameSagaChapter.findFirst({ where: { sagaId, index } });
        if (existing) return NextResponse.json({ ok: true, chapter: existing, reused: true });
      }
      throw e;
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "新建章节失败" }, { status: 500 });
  }
}

/**
 * 把这一章正文换回某个版本（2026-11-27）。
 *
 * 为什么需要：结束本章时 `endGameAndExport` 会把游戏写的正文写进 `content`。
 * 那是破坏性动作——玩家原来写的东西被覆盖了。前端拿到 `originalContent`
 * 之后如果玩家选「保留原正文」，就走这里换回去。
 *
 * 白名单只有 content：章纲、标题、卷章头不经这条路。
 */
export async function PATCH(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const chapterId = typeof body?.chapterId === "string" ? body.chapterId.trim() : "";
    const content = typeof body?.content === "string" ? body.content : null;
    if (!chapterId || content === null) {
      return NextResponse.json({ error: "缺少 chapterId 或 content" }, { status: 400 });
    }
    // 章必须属于这个游戏本——不然这条接口就是"改任意章节正文"的后门
    const chapter = await prisma.gameSagaChapter.findFirst({
      where: { id: chapterId, sagaId },
      select: { id: true },
    });
    if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });

    const updated = await prisma.gameSagaChapter.update({
      where: { id: chapterId },
      data: { content },
      // 这里不能 select wordCount：GameSagaChapter 没有这一列，
      // tsc 抓不到（Prisma 的 Select 是条件类型），运行时才抛 Unknown field → 500。
      select: { id: true, content: true },
    });
    return NextResponse.json({
      ok: true,
      chapter: { id: updated.id, wordCount: (updated.content || "").length },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "换回正文失败" }, { status: 500 });
  }
}
