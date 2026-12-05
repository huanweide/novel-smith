/**
 * 游戏本 · 墨灵管家（2026-12-05）
 *
 * 用户原话：「在游戏角色游戏模式里增加 Agent……它能够直接掌控这些，
 * 比如给角色改名、修改东西（当然我得有一个确定）……权限很高，梳理出来他改的东西，
 * 然后逐次按采纳。」
 *
 * 职责：只读全部数据 + 产出「操作提案」，不直接改库。
 * 每条提案由前端逐条确认后调 /assistant/apply 执行——确定态在后端也再校验一次。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getEffectiveConfig, createLLMClient } from "@/core/llm/client";
import { readNarrative } from "@/core/game/narrative/ledger";
import { ALL_WORLD_CATEGORIES, WORLD_CATEGORY_LABELS } from "@/lib/world-category-classifier";
import { extractJson } from "@/core/explore/utils";

type Params = { params: Promise<{ sagaId: string }> };

export const OP_TYPES = [
  "rename_character",
  "delete_character",
  "update_character",
  "add_character",
  "rename_saga",
  "add_world_card",
  "update_world_card",
  "delete_world_card",
  "add_item",
  "add_story",
] as const;
export type AssistantOpType = (typeof OP_TYPES)[number];

const OP_SET = new Set<string>(OP_TYPES);

function str(v: unknown, max = 400): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export async function POST(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();
    const message = str(body.message, 2000);
    if (!message) return NextResponse.json({ error: "说点什么吧" }, { status: 400 });
    const history = Array.isArray(body.history)
      ? body.history
        .filter((h: any) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
        .slice(-12)
        .map((h: any) => ({ role: h.role, content: h.content.slice(0, 2000) }))
      : [];

    const saga = await prisma.gameSaga.findUnique({ where: { id: sagaId } });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    let snapshot: any = {};
    try { snapshot = JSON.parse(saga.sourceSnapshot || "{}"); } catch { /* ignore */ }
    const sheets: Record<string, any> =
      saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets)
        ? (saga.characterSheets as Record<string, any>)
        : {};
    const ledger = readNarrative(saga.causality);

    // 角色：档案 + 快照，按名字去重；只给模型看名字/身份/一句描述
    const charRows: string[] = [];
    const seen = new Set<string>();
    for (const [name, sh] of Object.entries(sheets)) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      charRows.push(`- ${name}${sh?.role ? `（${sh.role}）` : ""}${sh?.isPlayer ? " · 当前扮演" : ""}：${clip(String(sh?.background || sh?.personality || ""), 70)}`);
    }
    for (const c of Array.isArray(snapshot.characters) ? snapshot.characters : []) {
      const name = str(c?.name, 30);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      charRows.push(`- ${name}${c?.role ? `（${c.role}）` : ""}：${clip(String(c?.background || ""), 70)}`);
    }

    const cardRows = ledger.worldCards.map((c) => {
      const label = WORLD_CATEGORY_LABELS[c.category] || c.category;
      return `- [${label}] ${c.title}${c.reviewStatus === "pending" ? "（待确认）" : ""}：${clip(c.content || "", 60)}`;
    });
    const storyRows = ledger.storylines.map((s) => `- ${s.title}（${s.type === "main" ? "主线" : "支线"}）：${clip(s.description || "", 60)}`);
    const itemRows = ledger.worldCards.filter((c) => c.category === "item").map((c) => `- ${c.title}：${clip(c.content || "", 50)}`);

    const system = [
      "你是「墨灵」，这本游戏本的管家。你读得到它的全部数据，也能提出修改方案；玩家逐条确认后才会真正执行。",
      `【世界】${saga.title}${saga.playAsName ? ` · 当前扮演：${saga.playAsName}` : ""}`,
      "",
      "【角色卡】",
      charRows.length ? charRows.join("\n") : "（还没有角色卡）",
      "",
      "【世界卡】",
      cardRows.length ? cardRows.join("\n") : "（还没有世界卡）",
      "",
      "【故事线】",
      storyRows.length ? storyRows.join("\n") : "（还没有故事线）",
      "",
      "【物品】",
      itemRows.length ? itemRows.join("\n") : "（物品列表为空）",
      "",
      "你要做的事：",
      "1. 听懂玩家要什么，先指路：哪张卡/哪个角色有问题，为什么。",
      "2. 发现数据明显不对（例如把「规矩」「明白了」「武力阶梯」这类规则/概念建成了人物），直接给出删除或改名提案。",
      "3. 每条提案只做一件事；一次最多 8 条，按重要性排序。绝不直接改数据。",
      "4. 人物卡的名字和称号分开：name 是名字，role 是称号/身份，不要把称号塞进 name。",
      "5. 世界卡只能归入这 15 类之一：" + ALL_WORLD_CATEGORIES.map((k) => `${k}=${WORLD_CATEGORY_LABELS[k]}`).join("、") + "。",
      "6. 允许的操作：",
      "   - rename_character  {name, newName, reason}",
      "   - delete_character  {name, reason}",
      "   - update_character  {name, patch:{role?,title?,background?,personality?,appearance?,faction?,realm?}, reason}",
      "   - add_character     {name, role?, background?, reason}",
      "   - rename_saga       {newName, reason}",
      "   - add_world_card    {title, category, content, reason}",
      "   - update_world_card {title, content?, category?, reason}",
      "   - delete_world_card {title, reason}",
      "   - add_item          {name, desc?, owner?, reason}",
      "   - add_story         {title, content, reason}",
      "7. 只输出 JSON，不要 Markdown：",
      '{"reply":"给玩家看的两三句话","ops":[{"op":"rename_character","name":"规矩","newName":"...","reason":"..."}]}',
      "reply 要短：先说结论，再说你准备改什么；不要复述整张卡。没有要改的就给空数组，并说明原因。",
    ].join("\n");

    const llmConfig = await getEffectiveConfig();
    const client = createLLMClient(llmConfig);
    const res = await client.chat({
      model: llmConfig.writerModel,
      messages: [
        { role: "system", content: system },
        ...history,
        { role: "user", content: message },
      ] as any,
      temperature: 0.35,
      maxTokens: 3000,
      json: true,
      role: "explore",
    });

    const parsed = extractJson(res.content) || {};
    const reply = str((parsed as any).reply, 1200) || "我看了一遍，暂时没有要改的。你想先动哪一块？";
    const rawOps = Array.isArray((parsed as any).ops) ? (parsed as any).ops : [];
    const ops = rawOps
      .filter((o: any) => o && OP_SET.has(String(o.op)))
      .slice(0, 10)
      .map((o: any) => ({ ...o, reason: str(o.reason, 300) }));

    return NextResponse.json({
      ok: true,
      reply,
      ops,
      usage: res.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    });
  } catch (e: any) {
    console.error("[game/assistant] 失败:", e);
    return NextResponse.json({ error: e?.message || "墨灵暂时没接上话" }, { status: 500 });
  }
}
