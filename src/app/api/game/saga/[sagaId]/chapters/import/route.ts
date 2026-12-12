/**
 * POST /api/game/saga/[sagaId]/chapters/import
 *
 * 游戏本·**直接把整本书按章导入**（2026-12-12 用户令）。
 *
 * 为什么要有这条而没有复用小说侧 `/api/import/novel`：
 *   · 小说侧的落点是 `StoryNode`，游戏本可能根本没有关联项目（从零开的局），
 *     硬要它先建一个项目再导入，是把两套东西绑死；
 *   · 游戏本的章节表是 `GameSagaChapter`（index/title/outline/content），
 *     表结构现成，一条一章就是它的原生形状。
 *
 * 三条口径：
 *   ① 切章走同一套正则切章器（`splitChapters`），不另写识别逻辑；
 *   ② 导入的是**前史**：status 一律 `archived`，不挤占正在进行的那一章，
 *      也不伪造 `digest`（没有发生过的总结，编出来就是假记忆）；
 *   ③ 同名章节跳过，重复导入不产生第二份。
 *
 * body: { text, mode: "preview" | "commit", chapters?: number[] }
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api-error";
import { splitChapters } from "@/lib/import/splitter";
import { normalizeProse } from "@/lib/import/normalize-prose";

type Params = { params: Promise<{ sagaId: string }> };

export const maxDuration = 120;

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = (await req.json().catch(() => ({}))) as {
      text?: string;
      mode?: string;
      chapters?: number[];
      title?: string;
    };
    const text = String(body.text || "").replace(/\r\n?/g, "\n");
    const mode = body.mode === "commit" ? "commit" : "preview";
    if (text.trim().length < 30) {
      return NextResponse.json({ ok: false, error: "文本太短（最少 30 字）" }, { status: 400 });
    }

    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { id: true, title: true } });
    if (!saga) return NextResponse.json({ ok: false, error: "游戏本不存在" }, { status: 404 });

    const novel = splitChapters(text);
    if (novel.chapters.length === 0) {
      return NextResponse.json(
        { ok: false, error: "没能识别出任何章节", hint: "确认章节标题行（如「第一章」「第1章」）是否成行" },
        { status: 422 },
      );
    }

    // 与小说侧同一套排版规范化：硬换行重接、段首缩进统一、空白折叠
    for (const ch of novel.chapters) {
      if (!ch.content) continue;
      const r = normalizeProse(ch.content);
      ch.content = r.text;
      ch.wordCount = r.text.length;
    }

    const wanted = Array.isArray(body.chapters) && body.chapters.length
      ? novel.chapters.filter((c) => body.chapters!.includes(c.index))
      : novel.chapters;

    if (mode === "preview") {
      return NextResponse.json({
        ok: true,
        mode: "preview",
        title: body.title || novel.title || saga.title,
        totalChapters: novel.chapters.length,
        chapters: wanted.slice(0, 100).map((c) => ({
          index: c.index,
          title: c.title,
          wordCount: c.wordCount,
          preview: c.content.slice(0, 200),
        })),
        truncated: wanted.length > 100,
        warnings: novel.warnings,
      });
    }

    // ─── commit：接在现有章节之后，同名跳过 ───
    const existing = await prisma.gameSagaChapter.findMany({
      where: { sagaId },
      select: { index: true, title: true },
      orderBy: { index: "desc" },
    });
    const seen = new Set(existing.map((e) => e.title));
    let nextIndex = (existing[0]?.index ?? 0) + 1;

    const rows: Array<{ sagaId: string; index: number; title: string; outline: string | null; content: string; status: string }> = [];
    let skipped = 0;
    for (const ch of wanted) {
      if (seen.has(ch.title)) { skipped++; continue; }
      seen.add(ch.title);
      rows.push({
        sagaId,
        index: nextIndex++,
        title: ch.title.slice(0, 200),
        outline: ch.content.slice(0, 200) || null,
        content: ch.content,
        // 前史章节：可回看，不挤占进行中的那一章
        status: "archived",
      });
    }

    if (rows.length > 0) {
      await prisma.$transaction(async (tx) => {
        await tx.gameSagaChapter.createMany({ data: rows });
      });
    }

    return NextResponse.json({
      ok: true,
      mode: "commit",
      created: rows.length,
      skipped,
      totalChapters: novel.chapters.length,
      message:
        rows.length > 0
          ? `已把 ${rows.length} 章放进这一本${skipped ? `（${skipped} 章同名跳过）` : ""}`
          : `这 ${skipped} 章此前都已导入过，未重复创建`,
    });
  } catch (e) {
    return jsonError(e);
  }
}
