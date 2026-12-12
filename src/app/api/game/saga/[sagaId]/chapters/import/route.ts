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
import { extractAssets, shouldKeepCharacter } from "@/lib/import/extract-assets";
import { minCharacterMentionsFor } from "@/lib/import/seed-run";
import { cardsFromMaterials, mergeMaterials } from "@/core/game/materials";
import { envelopeSeeds, readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import { isGenericName } from "@/core/game/sheet-autofill";
import { resolveEntityCategory } from "@/lib/entity-auto-creator";
import type { SheetLike } from "@/core/game/sheet-autofill";
import {
  buildWorldAnchors,
  groundFillSheets,
  isWorldFragmentName,
} from "@/core/game/world-grounded-fill";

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
    /** 补人报数：先世界立起多少条（分四类），再据此为几人补了几项 */
    const groundStats = { places: 0, factions: 0, techniques: 0, items: 0, people: 0, fields: 0 };
    try {
      // 短篇要放宽门槛：默认 5 次提及，三章的样章里名字只出现 2-3 次就被全滤掉了。
      const minMentions = minCharacterMentionsFor(novel.chapters.length);
      const assets = extractAssets(novel.chapters, { maxCharacters: 30, maxLore: 40, minCharacterMentions: minMentions });
      const sagaRow = await prisma.gameSaga.findUnique({
        where: { id: sagaId },
        select: { characterSheets: true, causality: true },
      });
      const sheets: Record<string, any> =
        sagaRow?.characterSheets && typeof sagaRow.characterSheets === "object"
          ? { ...(sagaRow.characterSheets as Record<string, any>) }
          : {};

      // 世界卡直接沿用提炼结果：`extractLore` 已经把「原文出处」挂在 content 上了
      // （一处生成、两处消费；这里不再自己找一遍句子，免得两个口径）。
      const loreItems = assets.lore.map((l) => {
        const title = String(l.name || "").trim();
        return {
          title,
          content: String(l.content || ""),
          // 规则提炼的 type → 世界卡 15 类（与小说侧共用同一份判定，不各写一套）
          category: resolveEntityCategory(l.type, title),
          keys: [title].filter(Boolean),
          insertionOrder: 50,
        } as const;
      }).map((x) => ({ ...x }));
      // ── ② 世界先立 ─────────────────────────────────────────────
      //
      // 摘出来的设定先成池子。这一池就是后面补人的**唯一依据**：
      // 池子里没有的名字，人物卡上就不许出现。顺序颠倒（先补人再立世界）
      // 只能得到一堆猜出来的门派——那正是上一版角色卡全错的原因。
      const built = loreItems.filter((x) => x.title && x.content).length
        ? cardsFromMaterials({ lore: loreItems.filter((x) => x.title && x.content) }).cards
        : [];

      const ledger = readNarrative(sagaRow?.causality);
      const merged = built.length > 0 ? mergeMaterials(ledger.worldCards, built) : null;
      autoLore = merged?.added ?? 0;
      const worldCards = (merged?.cards ?? ledger.worldCards) as any[];

      //
      // 只补「世界属性挂在他身上」的那几个字段：门派、功法、兵器、境界、出身。
      // 年龄/性别/外貌/性格/口吻一律不碰——规则法分不清那句话写的是他还是旁人。
      // 每条都留原句（basis），界面上要能点开看凭什么。
      const anchors = buildWorldAnchors(worldCards);

      // ── ③ 再建人卡（此时世界已经在手上，可以拿它剔碎片）──────────────
      //
      // 顺序的第二个收益：『青云门的长老说他不该走』会被称谓模式切成「云门」+「长老」，
      // 于是「云门」成了一个人，还被补上一把兵器。世界先立起来，凡是**真名的子串**
      // 就不是独立名字——「云门」是「青云门」的子串，「沈砚」不是任何专名的子串。
      for (const c of assets.characters) {
        const name = String(c.name || "").trim();
        // 泛称不建卡：标注的是一个类型的人，不是某个具体的人（词表与引擎共用 isGenericName）
        if (!name || sheets[name] || isGenericName(name)) continue;
        // 置信度闸：宁可少几个人，也不要一册没有内容的空卡
        if (!shouldKeepCharacter(c)) continue;
        // 世界专名的碎片不建卡（云门 / 门主 / 云宗）
        if (isWorldFragmentName(name, anchors)) continue;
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

      // ── ④ 按世界补人 ─────────────────────────────────────────
      const grounded = worldCards.length
        ? groundFillSheets({
            anchors,
            chapters: novel.chapters,
            sheets: sheets as Record<string, SheetLike>,
            // 短篇正文证据本来就少：同一条锚点只出现一次也算（长书仍要两处）
            minSupport: novel.chapters.length < 20 ? 1 : 2,
          })
        : { order: ["world"], sheets: sheets as Record<string, SheetLike>, filled: {}, skippedByEmptyWorld: Object.keys(sheets) };

      groundStats.places = anchors.places.length;
      groundStats.factions = anchors.factions.length;
      groundStats.techniques = anchors.techniques.length;
      groundStats.items = anchors.items.length;
      groundStats.people = Object.keys(grounded.filled).length;
      groundStats.fields = Object.values(grounded.filled).reduce((n, list) => n + list.length, 0);

      for (const [name, list] of Object.entries(grounded.filled)) {
        const cur = String(grounded.sheets[name]?.notes || "").trim();
        const tag = `按世界卡补：${list.map((f) => f.field).join("/")}`;
        grounded.sheets[name] = { ...grounded.sheets[name], notes: cur ? `${cur} · ${tag}` : tag };
      }

      if (built.length > 0 || autoChars > 0 || groundStats.fields > 0) {
        await prisma.gameSaga.update({
          where: { id: sagaId },
          data: {
            characterSheets: grounded.sheets as any,
            causality: writeEnvelope(
              sagaRow?.causality,
              envelopeSeeds(sagaRow?.causality),
              { ...ledger, worldCards },
            ) as any,
          },
        });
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
            (autoChars ? `，摘出 ${autoChars} 人` : "") +
            (autoLore || groundStats.fields
              ? `。先立世界 ${autoLore} 条（地 ${groundStats.places} / 势 ${groundStats.factions} / 功法 ${groundStats.techniques} / 物 ${groundStats.items}）` +
                (groundStats.fields
                  ? `，再据此为 ${groundStats.people} 人补 ${groundStats.fields} 项（门派/功法/兵器/境界/出身）`
                  : "")
              : "")
          : `这 ${skipped} 章此前都已导入过，未重复创建`,
      /** 结构化报数：前端按阶段显示「先世界，后人」，不是一句散文 */
      stages: [
        { key: "chapters", label: "章节入册", value: rows.length },
        { key: "world", label: "立起世界", value: autoLore },
        { key: "people", label: "按世界补人", value: groundStats.fields },
      ],
      grounded: groundStats,
    });
  } catch (e) {
    return jsonError(e);
  }
}
