/**
 * POST /api/game/saga/[sagaId]/characters/autofill-all
 *
 * 游戏本·**批量**补全人物卡（2026-12-12 用户令「游戏模式也要一键补充填表」）。
 *
 * 与单卡接口（../autofill）的分工：
 *   · 单卡：玩家手动点某一张卡，可带方向提示与自定义要求，一次一个人；
 *   · 本接口：一键扫全本，把「档案结构缺角」的卡按每批 5 人补一遍。
 *     缺角判据与引擎建卡同源（`emptyFields`），不另写一套——两套规则必然漂移。
 *
 * 三条铁律（照抄 sheet-autofill 的既有约束，不许另立）：
 *   ① 只补空白，玩家写过的字段一个字不动（mergeFilled 兜底）；
 *   ② 不动玩家自己（playAs）；
 *   ③ 补不出来就跳过，不编造：模型返回的名字不在本批名单里一律丢。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getEffectiveConfig, createLLMClient } from "@/core/llm/client";
import {
  buildBatchPrompt,
  emptyFields,
  indexBatch,
  mergeFilled,
  pickDeficient,
  type SheetLike,
} from "@/core/game/sheet-autofill";

type Params = { params: Promise<{ sagaId: string }> };

export const maxDuration = 300;

/** 每批人数：与 buildBatchPrompt 的硬上限一致（它只认前 5 个） */
const BATCH = 5;

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    const playAs = typeof body.playAs === "string" ? body.playAs.trim() : "";
    const limit = Number.isFinite(body.limit) ? Math.max(1, Math.min(60, Number(body.limit))) : 30;
    const hint = typeof body.hint === "string" ? body.hint.trim().slice(0, 120) : "";

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { characterSheets: true, projectId: true },
    });
    if (!saga) return NextResponse.json({ ok: false, error: "游戏本不存在" }, { status: 404 });

    const sheets: Record<string, SheetLike> =
      saga.characterSheets && typeof saga.characterSheets === "object"
        ? { ...(saga.characterSheets as Record<string, SheetLike>) }
        : {};

    // 谁缺角：判据在 sheet-autofill.pickDeficient（与引擎建卡同源，别在这里另写一套）
    const deficient = pickDeficient(sheets, { playAs, limit });
    const targets = deficient.map((d) => [d.name, d.sheet] as [string, SheetLike]);

    if (targets.length === 0) {
      return NextResponse.json({
        ok: true,
        batches: 0,
        filled: [],
        message: `已检查 ${Object.keys(sheets).length} 张卡，没有需要补全的`,
      });
    }

    // 世界上下文：让补出来的东西贴这个世界，而不是凭空编
    let synopsis = "";
    let globalPrompt = "";
    if (saga.projectId) {
      try {
        const proj = await prisma.project.findUnique({
          where: { id: saga.projectId },
          select: { synopsis: true, globalPrompt: true },
        });
        synopsis = (proj?.synopsis || "").slice(0, 600);
        globalPrompt = (proj?.globalPrompt || "").slice(0, 1200);
      } catch {
        /* 上下文拿不到不影响补全 */
      }
    }

    const config = await getEffectiveConfig();
    const model = (config as any)?.writerModel || (config as any)?.model;
    if (!model) return NextResponse.json({ ok: false, error: "未配置写作模型" }, { status: 500 });
    const client = createLLMClient(config);

    const filledOut: Array<{ name: string; fields: string[] }> = [];
    const failures: string[] = [];
    let batches = 0;

    for (let i = 0; i < targets.length; i += BATCH) {
      const group = targets.slice(i, i + BATCH);
      const names = group.map(([name]) => name);
      const emptyMap = new Map(deficient.map((d) => [d.name, d.empty]));
      batches++;

      try {
        const res = await client.chat({
          model,
          messages: [
            {
              role: "system",
              content:
                "你是专业小说角色设计师。为给定角色写大致档案，只返回 JSON 数组，不要任何解释。内容原创、贴合给定世界观。",
            },
            {
              role: "user",
              content: buildBatchPrompt({
                people: group.map(([name, sheet]) => ({ name, hint: String(sheet.title || sheet.role || "") || undefined })),
                synopsis,
                globalPrompt,
              }) + (hint ? `\n【玩家方向（优先照做，不翻转）】${hint}` : ""),
            },
          ],
          temperature: 0.7,
          maxTokens: 2600,
        });

        const indexed = indexBatch(res.content || "", names);
        let touched = 0;
        for (const [name, sheet] of group) {
          const raw = indexed[name];
          if (!raw) continue;
          const empty = emptyMap.get(name) || [];
          const merged = mergeFilled(sheet, raw);
          // 记录真正被写进去的字段（已填的没变，不算）
          const changed = empty.filter((f) => {
            const before = (sheet as any)[f];
            const after = (merged as any)[f];
            return JSON.stringify(before) !== JSON.stringify(after);
          });
          if (changed.length === 0) continue;
          (merged as any).name = name;
          (merged as any).updatedAt = new Date().toISOString();
          sheets[name] = merged;
          filledOut.push({ name, fields: changed });
          touched++;
        }
        if (touched === 0) failures.push(`第 ${batches} 批：模型没返回可用内容`);
      } catch (e) {
        failures.push(`第 ${batches} 批失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (filledOut.length > 0) {
      // 写回前重读一次，只贴自己动过的名字（后台写卡会覆盖主流程的其他字段）
      const latest = await prisma.gameSaga.findUnique({
        where: { id: sagaId },
        select: { characterSheets: true },
      });
      const current: Record<string, any> =
        latest?.characterSheets && typeof latest.characterSheets === "object"
          ? { ...(latest.characterSheets as Record<string, any>) }
          : {};
      for (const { name } of filledOut) current[name] = sheets[name];
      await prisma.gameSaga.update({ where: { id: sagaId }, data: { characterSheets: current } });
    }

    const totalFields = filledOut.reduce((n, f) => n + f.fields.length, 0);
    return NextResponse.json({
      ok: true,
      batches,
      filled: filledOut,
      checked: targets.length,
      failures,
      message:
        filledOut.length > 0
          ? `补全 ${filledOut.length} 人，共 ${totalFields} 项`
          : "模型没有补出可用内容，可稍后重试",
    });
  } catch (e) {
    console.error("[game autofill-all]", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "批量补全失败" },
      { status: 500 },
    );
  }
}
