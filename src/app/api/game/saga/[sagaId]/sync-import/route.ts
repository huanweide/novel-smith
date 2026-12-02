/**
 * POST /api/game/saga/[sagaId]/sync-import
 *
 * 把关联小说项目里新导入/新补的角色卡与世界书，同步进已有游戏本。
 *
 * 为什么需要：建本时 derive 只搬一次（快照冻结），之后在小说侧「中途加角色 / 加设定 /
 * 补充设定」游戏本永远看不见。这里把那条路补上——与导入弹窗共用同一套检测逻辑，
 * 合并策略走 golden-flow.mergeAssets：已有内容不覆盖，只新增缺失项。
 *
 * 与 derive 的字段口径保持一致：快照的 characters/lore 必须带 role/category/keys，
 * 否则游戏页认不出主角、地点兜底永远建立不起来（真机踩过）。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getApprovedCharacters, getApprovedLore } from "@/lib/approved-cards";
import { loadProjectMaterials } from "@/lib/materials";
import { cardsFromMaterials } from "@/core/game/materials";
import { readNarrative, writeEnvelope } from "@/core/game/narrative/ledger";
import { mergeAssets } from "@/lib/import/golden-flow";

type Params = { params: Promise<{ sagaId: string }> };

function asArr(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

export async function POST(_req: Request, { params }: Params) {
  try {
    const { sagaId } = await params;
    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
    if (!saga.projectId) {
      return NextResponse.json(
        { error: "该游戏本未关联小说项目", hint: "请从小说项目派生游戏本后再使用导入同步。" },
        { status: 409 },
      );
    }

    const projectId = saga.projectId;
    const [characters, lore, materials] = await Promise.all([
      getApprovedCharacters(prisma, projectId, { take: 50 }),
      getApprovedLore(prisma, projectId, { take: 50 }),
      loadProjectMaterials(projectId),
    ]);

    let snapshot: Record<string, unknown> = {};
    try {
      snapshot = JSON.parse(saga.sourceSnapshot || "{}") as Record<string, unknown>;
    } catch {
      snapshot = {};
    }
    const oldChars = asArr(snapshot.characters) as Array<{ name: string }>;
    const oldLore = asArr(snapshot.lore) as Array<{ title: string }>;

    const incomingChars = characters.map((c: any) => ({
      name: String(c.name || ""),
      role: c.role || "配角",
      currentStatus: c.currentStatus || "alive",
      background: c.background || "",
      ...(Array.isArray(c.relations) && c.relations.length ? { relations: c.relations } : {}),
    })).filter((c) => !!c.name);
    const incomingLore = lore.map((l: any) => ({
      title: String(l.title || ""),
      content: l.content || "",
      ...(l.category ? { category: l.category } : {}),
      ...(Array.isArray(l.keys) && l.keys.length ? { keys: l.keys } : {}),
    })).filter((l) => !!l.title);

    const charMerge = mergeAssets(oldChars, incomingChars);
    const loreMerge = mergeAssets(
      oldLore.map((l) => ({ ...l, name: l.title })),
      incomingLore.map((l) => ({ ...l, name: l.title })),
    );
    const addedLore = loreMerge.added.map(({ name: _name, ...rest }) => rest);

    // 世界卡池（causality）同样只追加新的，不动玩家在游戏中已经改过的卡。
    const seeded = cardsFromMaterials(materials).cards as any[];
    const ledger = readNarrative(saga.causality);
    const cardMerge = mergeAssets(
      (ledger.worldCards as any[]).map((c: any) => ({ ...c, name: String(c?.name || c?.title || "") })),
      seeded.map((c: any) => ({ ...c, name: String(c?.name || c?.title || "") })),
    );
    const addedCards = cardMerge.added.map(({ name: _name, ...rest }) => rest);
    const causality = writeEnvelope(null, [], {
      ...ledger,
      worldCards: [...(ledger.worldCards as any[]), ...addedCards],
    });

    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: {
        sourceSnapshot: JSON.stringify({
          ...snapshot,
          characters: [...oldChars, ...charMerge.added],
          lore: [...oldLore, ...addedLore],
          derivedAt: new Date().toISOString(),
        }),
        // 与 derive 写入口径一致：信封对象存进 Json 列（Prisma 推断为数组，故同 derive 用 any 落库）。
        causality: causality as any,
      },
    });

    return NextResponse.json({
      ok: true,
      addedCharacters: charMerge.added.length,
      addedLore: addedLore.length,
      addedWorldCards: addedCards.length,
      skippedCharacters: charMerge.skipped.length,
      skippedLore: loreMerge.skipped.length,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "同步失败" },
      { status: 500 },
    );
  }
}
