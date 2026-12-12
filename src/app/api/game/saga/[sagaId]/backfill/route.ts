/**
 * POST /api/game/saga/[sagaId]/backfill —— 追加填表（2026-12-12 用户令
 * 「打开游戏模式也有追加填表的功能，目前没有」）。
 *
 * 补的是**已经写进这一本的正文**：把它当成史料再读一遍，
 *   · 人物：正文里出现过、名册里还没有的人，建一张只有出处的空卡；
 *   · 世界：地名/门派/功法/器物，补进世界卡池（只增不改）；
 *   · 然后按世界观给名册里的人补门派 / 功法 / 兵器（同一份 groundFillSheets）。
 *
 * 三条口径：
 *   ① 零 LLM：全是规则提炼，几秒出结果，不烧模型、不阻塞游玩；
 *   ② 只增不改：已有的卡一个字段都不动——玩家自己写过的东西比提炼权威；
 *   ③ 不编造：没写到的字段留空，每条带原句出处。
 *
 * 与 `characters/autofill-all` 的分工：那条用模型补「卡里缺的字段」，
 * 这条用规则补「卡池缺的人与设定」。两条都能从面板点，互不覆盖。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api-error";
import { extractAssets } from "@/lib/import/extract-assets";
import { minCharacterMentionsFor } from "@/lib/import/seed-run";
import { resolveEntityCategory } from "@/lib/entity-auto-creator";
import { cardsFromMaterials, mergeMaterials } from "@/core/game/materials";
import { envelopeSeeds, readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import { isGenericName, type SheetLike } from "@/core/game/sheet-autofill";
import {
  buildWorldAnchors,
  groundFillSheets,
  isWorldFragmentName,
} from "@/core/game/world-grounded-fill";

type Params = { params: Promise<{ sagaId: string }> };

export async function POST(req: Request, { params }: Params) {
  try {
    const { sagaId } = await params;
    const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean };
    const dryRun = Boolean(body?.dryRun);

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { id: true, title: true, characterSheets: true, causality: true },
    });
    if (!saga) return NextResponse.json({ ok: false, error: "游戏本不存在" }, { status: 404 });

    const chapters = await prisma.gameSagaChapter.findMany({
      where: { sagaId },
      orderBy: { index: "asc" },
      select: { index: true, title: true, content: true },
    });
    const usable = chapters.filter((c) => String(c.content || "").trim().length >= 50);
    if (usable.length === 0) {
      return NextResponse.json({
        ok: true,
        characters: 0,
        lore: 0,
        filled: 0,
        message: "这一本还没有正文可抽（章节是空的）",
      });
    }

    const sheets: Record<string, SheetLike> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, SheetLike>) }
        : {};

    // 短篇门槛放宽：千来字的样章里名字只出现两三次，用长书门槛会一个人都抽不到
    const minMentions = minCharacterMentionsFor(usable.length);
    const assets = extractAssets(
      usable.map((c) => ({
        index: c.index,
        title: c.title,
        content: String(c.content || ""),
        wordCount: String(c.content || "").length,
      })),
      { minCharacterMentions: minMentions, maxCharacters: 40, maxLore: 60 },
    );

    // ── 世界先立（顺序与导入一致：锚点从世界卡池来，人才按它补）──
    const loreItems = assets.lore
      .map((l) => {
        const title = String(l.name || "").trim();
        return {
          title,
          content: String(l.content || ""),
          category: resolveEntityCategory(l.type, title),
          keys: [title].filter(Boolean),
          insertionOrder: 50,
        };
      })
      .filter((x) => x.title && x.content);

    const ledger = readNarrative(saga.causality);
    const built = loreItems.length ? cardsFromMaterials({ lore: loreItems }).cards : [];
    const merged = built.length ? mergeMaterials(ledger.worldCards, built) : null;
    const worldCards = (merged?.cards ?? ledger.worldCards) as any[];
    const anchors = buildWorldAnchors(worldCards);

    // ── 人：名册里没有的才建，且剔掉泛称与专名碎片 ──
    const addedNames: string[] = [];
    for (const c of assets.characters) {
      const name = String(c.name || "").trim();
      if (!name || sheets[name]) continue;
      if (isGenericName(name) || isWorldFragmentName(name, anchors)) continue;
      sheets[name] = {
        name,
        role: "",
        title: "",
        background: "",
        notes: `来自第 ${c.firstChapter} 章 · 正文提及 ${c.mentions} 次`,
      };
      addedNames.push(name);
    }

    // ── 再按世界补人（门派/功法/兵器，只补空字段）──
    const grounded = groundFillSheets({
      anchors,
      chapters: usable.map((c) => ({
        index: c.index,
        title: c.title,
        content: String(c.content || ""),
      })),
      sheets,
      minSupport: usable.length < 20 ? 1 : 2,
    });
    for (const [name, list] of Object.entries(grounded.filled)) {
      const cur = String(grounded.sheets[name]?.notes || "").trim();
      const tag = `追加填表：${list.map((f) => f.field).join("/")}`;
      grounded.sheets[name] = { ...grounded.sheets[name], notes: cur ? `${cur} · ${tag}` : tag };
    }

    const filledFields = Object.values(grounded.filled).reduce((n, list) => n + list.length, 0);

    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        characters: addedNames.length,
        lore: merged?.added ?? 0,
        fields: filledFields,
        names: addedNames.slice(0, 12),
        message: `预览：可补 ${addedNames.length} 人 · ${merged?.added ?? 0} 条世界设定 · ${filledFields} 个字段`,
      });
    }

    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: {
        characterSheets: grounded.sheets as never,
        causality: writeEnvelope(
          saga.causality,
          envelopeSeeds(saga.causality),
          { ...ledger, worldCards },
        ) as never,
      },
    });

    return NextResponse.json({
      ok: true,
      characters: addedNames.length,
      lore: merged?.added ?? 0,
      fields: filledFields,
      names: addedNames.slice(0, 12),
      message:
        addedNames.length || merged?.added || filledFields
          ? `追加完成：新人 ${addedNames.length} 名 · 世界 ${merged?.added ?? 0} 条 · 补齐 ${filledFields} 个字段`
          : "正文里没有新的人或设定可补（名册已经是全的）",
    });
  } catch (e) {
    return jsonError(e);
  }
}
