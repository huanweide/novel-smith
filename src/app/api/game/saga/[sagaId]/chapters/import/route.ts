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
import { extractAssets } from "@/lib/import/extract-assets";
import { cardsFromMaterials, mergeMaterials } from "@/core/game/materials";
import { envelopeSeeds, readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import { isGenericName } from "@/core/game/sheet-autofill";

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

    /**
     * 顺带把「人」和「世界」也摘出来（2026-12-12 用户反馈「导进来只有章，角色卡还得另外解析一遍」）。
     *
     * 用**规则提炼**（extract-assets，零 LLM）：它只做两件有据可查的事——
     * ① 靠台词/称谓/姓氏证据判断「这个名字确实是个人」，并数出现次数；
     * ② 靠专名后缀摘出地点/门派/法宝这类设定句。
     * 不给年龄、不给外貌、不给性格——正文没写的，宁可空着等「一键补全」，也不编。
     */
    let autoChars = 0;
    let autoLore = 0;
    try {
      // 短篇要放宽门槛：默认 5 次提及，三章的样章里名字只出现 2-3 次就被全滤掉了。
      const minMentions = novel.chapters.length < 20 ? 2 : 5;
      const assets = extractAssets(novel.chapters, { maxCharacters: 30, maxLore: 40, minCharacterMentions: minMentions });
      const sagaRow = await prisma.gameSaga.findUnique({
        where: { id: sagaId },
        select: { characterSheets: true, causality: true },
      });
      const sheets: Record<string, any> =
        sagaRow?.characterSheets && typeof sagaRow.characterSheets === "object"
          ? { ...(sagaRow.characterSheets as Record<string, any>) }
          : {};
      for (const c of assets.characters) {
        const name = String(c.name || "").trim();
        // 泛称不建卡：标注的是一个类型的人，不是某个具体的人（词表与引擎共用 isGenericName）
        if (!name || sheets[name] || isGenericName(name)) continue;
        sheets[name] = {
          name,
          role: "",
          title: "",
          background: "",
          // 只写有据可查的两件事：第一次出现在哪章、正文提了多少次
          notes: `导入自第 ${c.firstChapter} 章 · 正文提及 ${c.mentions} 次`,
        };
        autoChars++;
      }

      const loreItems = assets.lore.map((l) => ({
        title: String(l.name || "").trim(),
        content: String(l.content || ""),
        // 规则提炼的 type → 世界卡 15 类（认不出的落 custom，不硬塞）
        category:
          l.type === "location" ? "geography"
          : l.type === "technique" ? "technique"
          : l.type === "pill" || l.type === "material" || l.type === "artifact" ? "item"
          : "custom",
        keys: [String(l.name || "").trim()].filter(Boolean),
        insertionOrder: 50,
      }));
      const built = loreItems.filter((x) => x.title && x.content).length
        ? cardsFromMaterials({ lore: loreItems.filter((x) => x.title && x.content) }).cards
        : [];

      if (built.length > 0) {
        const ledger = readNarrative(sagaRow?.causality);
        const merged = mergeMaterials(ledger.worldCards, built);
        autoLore = merged.added;
        await prisma.gameSaga.update({
          where: { id: sagaId },
          data: {
            characterSheets: sheets as any,
            causality: writeEnvelope(
              sagaRow?.causality,
              envelopeSeeds(sagaRow?.causality),
              { ...ledger, worldCards: merged.cards },
            ) as any,
          },
        });
      } else if (autoChars > 0) {
        await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: sheets as any } });
      }
    } catch (e) {
      // 提炼失败不阻断导入：章已经进库了，为几张草稿回滚整本不划算
      console.error("[chapters/import] 顺带提炼失败:", e);
    }

    return NextResponse.json({
      ok: true,
      mode: "commit",
      created: rows.length,
      skipped,
      totalChapters: novel.chapters.length,
      message:
        rows.length > 0
          ? `已把 ${rows.length} 章放进这一本${skipped ? `（${skipped} 章同名跳过）` : ""}` +
            (autoChars || autoLore ? `，并从正文摘出 ${autoChars} 人 / ${autoLore} 条世界设定` : "")
          : `这 ${skipped} 章此前都已导入过，未重复创建`,
    });
  } catch (e) {
    return jsonError(e);
  }
}
