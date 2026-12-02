/**
 * POST /api/import/refine —— 导入后 AI 精修（SSE 流式进度）
 *
 * 批 ②④：规则提炼（extract-assets，秒级）已出候选卡；本管线在**后台**做少量
 * LLM 精修，LLM 调用次数固定（1 次剧情脉络 + ≤8 次主角精修），**与章节数无关**
 * —— 几百万字的书也只花这几次调用，采样窗口大小恒定。
 *
 * 进度：SSE `progress` 事件（stage/pct/message），完成后 `done` 事件。
 * 前端导入完成后立即跳角色卡界面挂进度条，不等本管线。
 *
 * 落库：
 *   - CharacterCard：role 改为固定 8 类枚举（标签收敛：不再自由发挥生成 tags），
 *     background / storyLine / relationships / personality 补齐，reviewStatus 保持
 *     pending（审核权在作者）。
 *   - Storyline：剧情脉络写为主线（type=main），七要素只填 overview 类字段，
 *     结局不预填。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest } from "@/lib/validators";
import { getSettings, recordLlmCall } from "@/lib/llm";
import { parseAIJson } from "@/lib/json-parser";
import {
  gatherCharacterEvidence,
  gatherPlotEvidence,
  gatherWorldEvidence,
} from "@/lib/import/evidence";

export const maxDuration = 300;

const REFINE_MAX = 8;

/** 章节正文裁剪 */
function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

/** 剧情脉络采样：开头 3 章前 600 字 + 每 10 章首尾 200 字 + 末 3 章后 800 字 */
function plotSample(chapters: { title: string; content: string }[]): string {
  const parts: string[] = [];
  const n = chapters.length;
  chapters.forEach((c, i) => {
    const head = i < 3;
    const tail = i >= n - 3;
    const stride = n > 12 && i % 10 === 0;
    if (!head && !tail && !stride) return;
    const piece =
      (head ? clip(c.content, 600) : tail && i >= n - 3 ? (i === n - 1 ? clip(c.content.slice(-800), 800) : clip(c.content, 400)) : clip(c.content, 200)) || "";
    if (!piece) return;
    parts.push(`【第${i + 1}章 ${c.title}】\n${piece}`);
  });
  return parts.join("\n\n");
}

/** 抓主角上下文：含名字的段落，限量 2000 字 */
function gatherContext(chapters: { content: string }[], name: string, budget = 2000): string {
  const out: string[] = [];
  let total = 0;
  for (const ch of chapters) {
    for (const para of ch.content.split(/(?:\n|[。！？])/)) {
      const p = para.trim();
      if (p.length < 8 || !p.includes(name)) continue;
      if (total + p.length > budget) return out.join("\n");
      out.push(p);
      total += p.length;
    }
  }
  return out.join("\n");
}

function sse(stream: ReadableStreamDefaultController, encoder: TextEncoder, event: Record<string, unknown>) {
  stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { projectId?: string; sourceKey?: string };
  const projectId = String(body.projectId ?? "");
  if (!projectId) return badRequest("缺少 projectId", "projectId");

  const cfg = await getSettings();
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: Record<string, unknown>) => sse(controller, encoder, e);
      try {
        // ── 1. 拉该书章节 ──
        send({ type: "progress", stage: "load", message: "读取已导入章节…", pct: 2 });
        const where = body.sourceKey
          ? { projectId, deletedAt: null, source: "imported" as const, importSourceKey: body.sourceKey }
          : { projectId, deletedAt: null, source: "imported" as const };
        const nodes = await prisma.storyNode.findMany({
          where,
          select: { title: true, content: true, order: true, importKind: true },
          orderBy: { order: "asc" },
        });
        const chapters = nodes
          .filter((n) => (n.importKind ?? "chapter") !== "volume")
          .map((n) => ({ title: n.title, content: n.content ?? "" }));
        if (chapters.length === 0) {
          send({ type: "done", ok: false, message: "该项目没有已导入章节" });
          controller.close();
          return;
        }

        const callLLM = async (prompt: string, role: string): Promise<unknown> => {
          const t0 = Date.now();
          const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify({
              model: cfg.model,
              temperature: 0.2,
              messages: [
                { role: "system", content: "你是一部中文长篇小说的结构分析师。只输出 JSON，不输出多余文本。" },
                { role: "user", content: prompt },
              ],
            }),
          });
          if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 160)}`);
          const data = (await res.json()) as { choices: { message: { content: string } }[] };
          recordLlmCall({ model: cfg.model, role, promptTokens: 0, completionTokens: 0, totalTokens: 0, baseURL: cfg.baseUrl, durationMs: Date.now() - t0 });
          return parseAIJson(data.choices[0]?.message?.content ?? "{}");
        };

        // ── 2. 剧情脉络（1 次调用） ──
        send({ type: "progress", stage: "plot", message: `分析剧情脉络（${chapters.length} 章采样）…`, pct: 8 });
        let plot: {
          mainline?: string;
          volumes?: { title: string; summary: string }[];
          hooks?: string[];
          protagonist?: string;
        } = {};
        try {
          plot = (await callLLM(
            `以下是一部 ${chapters.length} 章长篇小说的章节采样（开头/间隔/结尾）。提炼：\n` +
              `1) mainline：主线一句话（≤60字）\n` +
              `2) volumes：剧情分卷 [{title, summary≤80字}]，2-4 卷\n` +
              `3) hooks：当前悬而未决的钩子（≤3 条，每条 ≤30 字）\n` +
              `4) protagonist：主角名字\n` +
              `不臆造采样里没有的设定。\n\n${gatherPlotEvidence(chapters)}`,
            "import_refine_plot",
          )) as typeof plot;
        } catch (err) {
          send({ type: "progress", stage: "plot", message: `剧情脉络失败（不影响导入）：${err instanceof Error ? err.message : String(err)}`, pct: 30 });
        }

        // ── 3. 剧情线落库（1 条主线 + 分卷为支线占位） ──
        if (plot.mainline) {
          await prisma.storyline.create({
            data: {
              projectId,
              type: "main",
              title: `导入主线 · ${new Date().toLocaleDateString("zh-CN")}`,
              description: plot.mainline,
              status: "active",
              order: -100,
            },
          });
          for (const [i, v] of (plot.volumes ?? []).entries()) {
            await prisma.storyline.create({
              data: { projectId, type: "side", title: v.title, description: v.summary, status: "active", order: -90 + i },
            });
          }
        }

        // ── 4. 主角精修（≤8 次调用） ──
        send({ type: "progress", stage: "refine", message: "精修主要角色…", pct: 40 });
        const cards = await prisma.characterCard.findMany({ where: { projectId } });
        // 排序：主角优先（LLM 点名）→ 卡片越完整优先级越低（缺信息的先补）
        const proto = plot.protagonist ?? "";
        const ordered = [...cards].sort((a, b) => {
          const pa = a.name === proto ? -1 : 0;
          const pb = b.name === proto ? -1 : 0;
          return pa - pb || a.name.localeCompare(b.name);
        });

        const ROLE_ENUM = ["protagonist", "antagonist", "supporting", "mentor", "love_interest", "catalyst", "comic_relief", "background"] as const;
        const refined: string[] = [];
        let done = 0;
        for (const card of ordered.slice(0, REFINE_MAX)) {
          done += 1;
          const pct = 40 + Math.round((done / Math.min(REFINE_MAX, ordered.length)) * 55);
          send({ type: "progress", stage: "refine", message: `精修角色 ${done}/${Math.min(REFINE_MAX, ordered.length)}：${card.name}`, pct });
          const ctx = gatherCharacterEvidence(chapters, card.name);
          if (ctx.length < 100) continue; // 证据不足的不精修（宁缺勿编）
          // 真机（2026-12-02）：旧导入的垃圾卡（「终前」「从那封信」）名字只是原文里的
          // 普通词组，在对话标签锚点前从未以专名出现过。判据：原文里「名字+说话动词」
          // 或「名字+动作动词」一次都没命中 → 跳过，不浪费 LLM 调用、不把垃圾扶正。
          const nameAsSubject = new RegExp(`${card.name}(?:说道|冷笑|沉声|开口|把|站|走|没有|将|抬|转)`);
          if (!nameAsSubject.test(chapters.map((c) => c.content).join("\n"))) continue;
          try {
            const r = (await callLLM(
              `你是小说人物分析师。只根据原文证据写角色档案——每一条都必须能在片段里找到依据。\n` +
                `为「${card.name}」补齐档案，只输出 JSON：\n` +
                `{"role":"protagonist|antagonist|supporting|mentor|love_interest|catalyst|comic_relief|background 之一",` +
                `"background":"80-150字身世（只写原文坐实的）","storyLine":"60-100字剧情起落弧（按原文先后顺序）",` +
                `"personality":{"dominant":"主导性格+原文行为例证","drive":"真正想要什么+原文依据","contradiction":"性格矛盾/口是心非+原文依据"},` +
                `"dialogueStyle":{"description":"说话方式（用词/句式/语气）","examples":["原文里他/她的1-2句原话"]},` +
                `"relationships":[{"name":"…","relation":"…","note":"原文里两人互动的具体事件"}]}\n` +
                `铁律：①心理性格必须从行为/对话/他人评价推断，不许贴「善良勇敢」这类空标签；\n` +
                `②每条都带原文具体事件，没证据的字段给空字符串；③注意「他/她」代称指的可能是本角色。\n\n${ctx}`,
              "import_refine_char",
            )) as {
              role?: string;
              background?: string;
              storyLine?: string;
              personality?: { dominant?: string; drive?: string; contradiction?: string };
              dialogueStyle?: { description?: string; examples?: string[] };
              relationships?: { name: string; relation: string; note?: string }[];
            };
            const role = ROLE_ENUM.includes((r.role ?? "") as (typeof ROLE_ENUM)[number]) ? r.role! : "supporting";
            const newRel = (r.relationships ?? [])
              .filter((x) => x?.name && x.name !== card.name)
              .slice(0, 6)
              .map((x) => ({ target: x.name, relation: x.relation, note: x.note ?? "", source: "import-refine" }));
            const prevRel = Array.isArray(card.relationships) ? (card.relationships as Record<string, unknown>[]) : [];
            const mergedRel = [...prevRel.filter((x) => x?.source !== "import-refine"), ...newRel];

            // 幂等：作者已写内容不覆盖，但「导入原文自动识别」是规则草稿占位，允许精修替换。
            const isDraft = (s: string) => s.includes("导入原文自动识别");
            await prisma.characterCard.update({
              where: { id: card.id },
              data: {
                role,
                background: !card.background || isDraft(card.background) ? r.background || "" : card.background,
                storyLine: !card.storyLine || isDraft(card.storyLine) ? r.storyLine || "" : card.storyLine,
                dialogueStyle: r.dialogueStyle?.description
                  ? {
                      description: r.dialogueStyle.description,
                      examples: (r.dialogueStyle.examples ?? []).slice(0, 3),
                    }
                  : (card.dialogueStyle as never),
                personality: (() => {
                  const prev = card.personality as Record<string, unknown> | null;
                  if (prev && (prev.dominant || prev.drive || prev.contradiction)) return prev as never;
                  return r.personality?.dominant
                    ? {
                        dominant: r.personality.dominant ?? "",
                        drive: r.personality.drive ?? "",
                        contradiction: r.personality.contradiction ?? "",
                        habits: [],
                        socialMask: "",
                      } as never
                    : (card.personality as never);
                })(),
                relationships: mergedRel as never,
                tags: [role] as string[], // 标签收敛：固定枚举派生，不再自由生成
              },
            });
            refined.push(card.name);
          } catch (err) {
            send({ type: "progress", stage: "refine", message: `${card.name} 精修失败跳过：${err instanceof Error ? err.message : String(err)}`, pct });
          }
        }

        // ── 5. 世界卡精修（1 次调用）：规则草稿 → 原文坐实的具体设定 ──
        send({ type: "progress", stage: "world", message: "精修世界卡设定…", pct: 94 });
        const worldEvidence = gatherWorldEvidence(chapters);
        let worldRefined = 0;
        // 阈值 50：真机测试小说去重后只有 84 字的明确设定段，200 会把整块跳过。
        // 短样本也值得精修——LLM 调用次数不变，成本恒定。
        if (worldEvidence.length > 50) {
          try {
            const w = (await callLLM(
              `你是小说世界观分析师。只从原文片段提炼真实设定，每条必须能在片段里找到依据。\n` +
                `输出 JSON：{"entries":[{"title":"设定名","category":"geography|faction|power|organization|culture|item","keys":["触发词1","触发词2"],` +
                `"content":"60-140字具体内容：这个设定是什么、怎么运转、原文里的具体表现"}]}\n` +
                `最多 8 条，只写原文明确存在的设定；不写空泛的「这个世界很神奇」；没有就给空数组。\n\n${worldEvidence}`,
              "import_refine_world",
            )) as {
              entries?: { title: string; category: string; keys?: string[]; content: string }[];
            };
            const drafts = await prisma.lorebookEntry.findMany({
              where: { projectId, content: { contains: "导入原文自动识别" } },
              select: { id: true, title: true, keys: true },
            });
            if (!w.entries || w.entries.length === 0) {
              send({ type: "progress", stage: "world", message: "世界卡：原文采样里没提炼出可坐实的具体设定（规则草稿保留）", pct: 96 });
            } else if (!(w.entries ?? []).some((e) => e && e.title && e.content)) {
              // 真机诊断：模型偶尔用 name/description 而不是 title/content——不猜，报出真实字段
              send({ type: "progress", stage: "world", message: `世界卡返回值结构异常（已跳过）：${JSON.stringify(w.entries[0]).slice(0, 200)}`, pct: 96 });
            }
            for (const e of (w.entries ?? []).slice(0, 8)) {
              if (!e.title || !e.content) continue;
              // 匹配已有草稿（同名/同触发词）→ 就地补内容；没有才新建
              const draft = drafts.find(
                (d) =>
                  d.title === e.title ||
                  (Array.isArray(d.keys) && (d.keys as string[]).some((k) => (e.keys ?? []).includes(k))),
              );
              if (draft) {
                await prisma.lorebookEntry.update({
                  where: { id: draft.id },
                  data: { content: e.content, category: e.category, keys: e.keys ?? [] },
                });
              } else {
                await prisma.lorebookEntry.create({
                  data: {
                    projectId,
                    title: e.title,
                    category: e.category,
                    keys: e.keys ?? [e.title],
                    content: e.content,
                  },
                });
              }
              worldRefined += 1;
            }
          } catch (err) {
            send({ type: "progress", stage: "world", message: `世界卡精修失败（规则草稿保留）：${err instanceof Error ? err.message : String(err)}`, pct: 96 });
          }
        }

        send({
          type: "done",
          ok: true,
          chapters: chapters.length,
          plotOk: Boolean(plot.mainline),
          refined,
          worldRefined,
          message: `精修完成：剧情线 ${plot.mainline ? "1" : "0"} 条，角色 ${refined.length}/${cards.length}，世界卡 ${worldRefined} 条`,
        });
        controller.close();
      } catch (err) {
        send({ type: "done", ok: false, message: err instanceof Error ? err.message : String(err) });
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
  });
}
