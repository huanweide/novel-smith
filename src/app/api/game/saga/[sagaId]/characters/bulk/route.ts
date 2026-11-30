/**
 * 角色卡批量导入 / 导出（2026-11-27 用户定）
 *
 * 用户原话：
 *   「玩家可以自己批量导入角色导出角色卡——也可以新建角色卡，新建的，
 *     玩家可以给提示词让 LLM 补充写设定，之后根据填表更新覆盖角色卡等。」
 *
 * GET  /api/game/saga/[sagaId]/characters/bulk          导出（JSON 数组）
 * POST /api/game/saga/[sagaId]/characters/bulk          导入（body: { sheets: [...] , overwrite?: boolean })
 *
 * 三条口径：
 *   ① 导出只带**人能看懂**的字段（`exportableSheet`）——引擎内部字段不带走；
 *   ② 导入按名字合并：同名的默认**不覆盖**（玩家手里的卡更可信），`overwrite: true` 才覆盖；
 *   ③ 名字不合法 / 没有名字的条目跳过，并在返回里点名，不静默吞。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { exportableSheet, normalizeImportedSheet } from "@/core/game/sheet-autofill";

type Params = { params: Promise<{ sagaId: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { title: true, characterSheets: true },
  });
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

  const sheets: Record<string, any> =
    saga.characterSheets && typeof saga.characterSheets === "object"
      ? (saga.characterSheets as Record<string, any>)
      : {};
  const list = Object.values(sheets)
    .filter((s) => s && typeof s === "object" && (s as any).name)
    .map((s) => exportableSheet(s as any));

  return NextResponse.json({
    ok: true,
    sagaTitle: saga.title,
    count: list.length,
    sheets: list,
  });
}

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const raw = Array.isArray(body?.sheets) ? body.sheets : [];
    const overwrite = body?.overwrite === true;
    if (!raw.length) return NextResponse.json({ error: "没有可导入的角色卡" }, { status: 400 });

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true, playAsName: true },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const all: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, any>) }
        : {};

    const created: string[] = [];
    const merged: string[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    for (const item of raw.slice(0, 100)) {
      const sheet = normalizeImportedSheet(item);
      if (!sheet) {
        skipped.push({ name: String((item as any)?.name || "(无名)"), reason: "缺名字或格式不对" });
        continue;
      }
      const prev = all[sheet.name];
      if (prev && !overwrite) {
        skipped.push({ name: sheet.name, reason: "已经有这张卡（勾选覆盖才会替换）" });
        continue;
      }
      // 覆盖时也保留引擎写的内部字段（dead / revealed / chapters / deeds / pursuit …）
      const keepInternal = prev
        ? Object.fromEntries(
            Object.entries(prev).filter(([k]) =>
              ["dead", "exitRound", "revealed", "chapters", "deeds", "pursuit", "lastAct", "live", "memory", "memoryRound", "viewRelations", "marked", "aliases"].includes(k)
            )
          )
        : {};
      all[sheet.name] = { ...keepInternal, ...sheet, updatedAt: new Date().toISOString() };
      if (prev) merged.push(sheet.name);
      else created.push(sheet.name);
    }

    await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: all } });

    return NextResponse.json({
      ok: true,
      created, merged, skipped,
      message: `新建 ${created.length} 张，更新 ${merged.length} 张${skipped.length ? `，跳过 ${skipped.length} 张` : ""}`,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "导入失败" }, { status: 500 });
  }
}
