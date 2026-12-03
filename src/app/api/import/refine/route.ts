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
import { callStableJson, checkCharacterDossier, checkPlot, checkWorldEntries, type PlotDossier } from "@/lib/import/stable-json";
import {
  gatherCharacterEvidence,
  gatherPlotEvidence,
  gatherWorldEvidence,
  isNameAsSubject,
} from "@/lib/import/evidence";
import { decorateContent, revealKeys } from "@/core/parsing/reveal";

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

        const callLLM = async (prompt: string, role: string, temperature = 0.2): Promise<unknown> => {
          const t0 = Date.now();
          const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify({
              model: cfg.model,
              temperature,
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

        // ── 2. 剧情脉络（1 次调用，失败重试 ≤2 次） ──
        send({ type: "progress", stage: "plot", message: `分析剧情脉络（${chapters.length} 章采样）…`, pct: 8 });
        const plotEvidence = gatherPlotEvidence(chapters);
        const plotPrompt = (reject?: string) =>
          `以下是一部 ${chapters.length} 章长篇小说的章节采样（开头/间隔/结尾）。提炼：\n` +
          `1) mainline：主线一句话（≤60字）\n` +
          `2) volumes：剧情分卷 [{title, summary≤80字}]，2-4 卷\n` +
          `3) hooks：当前悬而未决的钩子（≤3 条，每条 ≤30 字）\n` +
          `4) protagonist：主角名字\n` +
          `不臆造采样里没有的设定。\n` +
          (reject ? `${reject}\n` : "") +
          `\n${plotEvidence}`;

        const plotRun = await callStableJson({
          call: ({ temperature, reject }) => callLLM(plotPrompt(reject), "import_refine_plot", temperature),
          validate: checkPlot,
        });
        const plot: PlotDossier = plotRun.ok ? plotRun.value : { mainline: "", volumes: [], hooks: [], protagonist: "" };
        if (!plotRun.ok) {
          send({
            type: "progress",
            stage: "plot",
            message: `剧情脉络未成（不影响导入）：试了 ${plotRun.tries} 次，${plotRun.reasons.at(-1) ?? "原因未知"}`,
            pct: 30,
          });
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

        // ── 4. 角色精修（≤8 个角色，各自失败重试 ≤2 次，两路并发） ──
        send({ type: "progress", stage: "refine", message: "精修主要角色…", pct: 40 });
        const cards = await prisma.characterCard.findMany({ where: { projectId } });
        // 排序：主角优先（LLM 点名）→ 其余按名字稳定排序
        const proto = plot.protagonist ?? "";
        const ordered = [...cards].sort((a, b) => {
          const pa = a.name === proto ? -1 : 0;
          const pb = b.name === proto ? -1 : 0;
          return pa - pb || a.name.localeCompare(b.name);
        });

        // 全文只拼一次：旧实现在循环里对每张卡 join 全本，几百万字时白拼 8 次。
        const fullText = chapters.map((c) => c.content).join("\n");
        const skipped: { name: string; why: string }[] = [];
        const targets = ordered
          // 先多取一倍候选：8 个名额不该按名字字母序发，要按戏份发（下面按证据量排序）。
          .slice(0, REFINE_MAX * 2)
          .map((card) => ({ card, ctx: gatherCharacterEvidence(chapters, card.name) }))
          // 证据不足的不精修（宁缺勿编）；垃圾卡（原文里从未以专名当主语）直接跳过，
          // 不浪费调用、不把「终前」「从那封信」扶正成角色。
          // 跳过的要记下来：静默从分母里消失，玩家会以为「识别不出角色」。
          .filter((x) => {
            if (x.ctx.length < 100) {
              skipped.push({ name: x.card.name, why: "原文里关于他的段落太少" });
              return false;
            }
            if (!isNameAsSubject(fullText, x.card.name)) {
              skipped.push({ name: x.card.name, why: "原文里没以他本人作主语出现过（像误识别的词）" });
              return false;
            }
            return true;
          })
          // 主角永远第一，其余按证据量（≈戏份）从多到少。旧实现按名字排序，
          // 三十个角色的书里可能把真正的主要配角排到 8 名之外，永远拿不到精修。
          .sort((a, b) => {
            const pa = a.card.name === proto ? 1 : 0;
            const pb = b.card.name === proto ? 1 : 0;
            return pb - pa || b.ctx.length - a.ctx.length;
          })
          .slice(0, REFINE_MAX);
        if (skipped.length) {
          send({
            type: "progress",
            stage: "refine",
            message: `跳过 ${skipped.length} 张卡：${skipped.map((s) => `${s.name}（${s.why}）`).join("；")}`,
            pct: 41,
          });
        }

        const refined: string[] = [];
        const failed: { name: string; why: string }[] = [];
        const total = Math.max(1, targets.length);
        let finished = 0;
        const tick = (message: string) =>
          send({ type: "progress", stage: "refine", message, pct: 40 + Math.round((finished / total) * 55) });

        const runOne = async ({ card, ctx }: (typeof targets)[number]) => {
          const run = await callStableJson({
            call: ({ temperature, reject }) =>
              callLLM(
                `你是小说人物分析师。只根据原文证据写角色档案——每一条都必须能在片段里找到依据。\n` +
                  `为「${card.name}」补齐档案，只输出 JSON：\n` +
                  `{"role":"protagonist|antagonist|supporting|mentor|love_interest|catalyst|comic_relief|background 之一",` +
                  `"background":"80-150字身世（只写原文坐实的）","storyLine":"60-100字剧情起落弧（按原文先后顺序）",` +
                  `"personality":{"dominant":"主导性格+原文行为例证","drive":"真正想要什么+原文依据","contradiction":"性格矛盾/口是心非+原文依据"},` +
                  `"dialogueStyle":{"description":"说话方式（用词/句式/语气）","examples":["原文里他/她的1-2句原话"]},` +
                  `"relationships":[{"name":"…","relation":"…","note":"原文里两人互动的具体事件"}]}\n` +
                  `铁律：①心理性格必须从行为/对话/他人评价推断，不许贴「善良勇敢」这类空标签；\n` +
                  `②每条都带原文具体事件，没证据的字段给空字符串；③注意「他/她」代称指的可能是本角色。\n` +
                  (reject ? `${reject}\n` : "") +
                  `\n${ctx}`,
                "import_refine_char",
                temperature,
              ),
            validate: checkCharacterDossier,
          });

          if (!run.ok) {
            failed.push({ name: card.name, why: run.reasons.at(-1) ?? "原因未知" });
            finished += 1;
            tick(`角色 ${card.name} 未成（已试 ${run.tries} 次），保留规则草稿`);
            return;
          }

          const r = run.value;
          const newRel = r.relationships
            .filter((x) => x.name && x.name !== card.name)
            .map((x) => ({ target: x.name, relation: x.relation, note: x.note ?? "", source: "import-refine" }));
          const prevRel = Array.isArray(card.relationships) ? (card.relationships as Record<string, unknown>[]) : [];
          const mergedRel = [...prevRel.filter((x) => x?.source !== "import-refine"), ...newRel];

          // 幂等：作者已写内容不覆盖，但「导入原文自动识别」是规则草稿占位，允许精修替换。
          const isDraft = (s: string) => s.includes("导入原文自动识别");
          await prisma.characterCard.update({
            where: { id: card.id },
            data: {
              role: r.role,
              background: !card.background || isDraft(card.background) ? r.background : card.background,
              storyLine: !card.storyLine || isDraft(card.storyLine) ? r.storyLine : card.storyLine,
              dialogueStyle: r.dialogueStyle.description
                ? { description: r.dialogueStyle.description, examples: r.dialogueStyle.examples }
                : (card.dialogueStyle as never),
              personality: (() => {
                const prev = card.personality as Record<string, unknown> | null;
                if (prev && (prev.dominant || prev.drive || prev.contradiction)) return prev as never;
                return r.personality.dominant
                  ? { ...r.personality, habits: [], socialMask: "" } as never
                  : (card.personality as never);
              })(),
              relationships: mergedRel as never,
              tags: [r.role] as string[], // 标签收敛：固定枚举派生，不再自由生成
            },
          });
          refined.push(card.name);
          finished += 1;
          tick(`角色 ${finished}/${targets.length} 完成：${card.name}`);
        };

        // 并发 2：角色之间互不依赖，串行 8 个要等 8 轮；并发后总时长接近一半。
        // 保守上限——本地网关扛不住高并发，429 反而更慢。
        const CONCURRENCY = 2;
        let cursor = 0;
        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
            while (cursor < targets.length) {
              const item = targets[cursor];
              cursor += 1;
              await runOne(item);
            }
          }),
        );

        // ── 5. 世界卡精修（1 次调用，失败重试 ≤2 次）：规则草稿 → 原文坐实的具体设定 ──
        send({ type: "progress", stage: "world", message: "精修世界卡设定…", pct: 94 });
        const worldEvidence = gatherWorldEvidence(chapters);
        let worldRefined = 0;
        // 兜底：设定词典一段都没命中时，用剧情采样顶上——同一批章节，零额外调用。
        // 静默跳过是旧账（真机：市井题材「铁砧巷/灰江/镇水司」全不在词典里，
        // 采样 0 段，世界卡 0 条，界面还什么都不说）。
        const worldInput =
          worldEvidence.length > 50
            ? worldEvidence
            : `（设定线索稀疏，以下为剧情采样。只从中提炼明确存在的场所/机构/规矩/名物，没有就返回空数组）\n${plotEvidence.slice(0, 4000)}`;
        if (worldEvidence.length <= 50) {
          send({ type: "progress", stage: "world", message: "设定词典未命中段落，改用剧情采样提炼世界卡…", pct: 93 });
        }
        {
          const worldRun = await callStableJson({
            call: ({ temperature, reject }) =>
              callLLM(
                `你是小说世界观分析师。只从原文片段提炼真实设定，每条必须能在片段里找到依据。\n` +
                  `输出 JSON：{"entries":[{"title":"设定名","category":"geography|faction|power|organization|culture|item","keys":["触发词1","触发词2"],` +
                  `"content":"60-140字具体内容：这个设定是什么、怎么运转、原文里的具体表现",` +
                  `"knownAtStart":true/false,"firstChapter":最早出现的章号或null,"isSpoiler":true/false}]}\n` +
                  `【时序铁律——同人开局按这个判定，不得偷懒】\n` +
                  `证据段带【第N章】。只有开局章节就存在、且当时的人能知道的设定才标 knownAtStart=true；\n` +
                  `后期才出现的组织、能力、人物、身份升级、终局形态与反转，一律 knownAtStart=false。\n` +
                  `isSpoiler=true 只给「结局才揭晓的真相/终局形态」；单纯后期登场的人物给 false。\n` +
                  `firstChapter 取证据里最早出现这个设定的章号，找不到给 null。\n` +
                  `最多 8 条，只写原文明确存在的设定；不写空泛的「这个世界很神奇」；没有就给空数组。\n` +
                  (reject ? `${reject}\n` : "") +
                  `\n${worldInput}`,
                "import_refine_world",
                temperature,
              ),
            validate: checkWorldEntries,
          });

          if (!worldRun.ok) {
            send({
              type: "progress",
              stage: "world",
              message: `世界卡未成（规则草稿保留）：试了 ${worldRun.tries} 次，${worldRun.reasons.at(-1) ?? "原因未知"}${
                worldRun.lastSample ? `；上轮输出：${worldRun.lastSample.slice(0, 80)}` : ""
              }`,
              pct: 96,
            });
          } else if (worldRun.value.length === 0) {
            send({ type: "progress", stage: "world", message: "世界卡：原文采样里没提炼出可坐实的具体设定（规则草稿保留）", pct: 96 });
          } else {
            const drafts = await prisma.lorebookEntry.findMany({
              where: { projectId, content: { contains: "导入原文自动识别" } },
              select: { id: true, title: true, keys: true },
            });
            // 人已有归宿（角色卡），不许再以设置条目进世界书——真机里 LLM 会把
            // 「阿箬」「赵屠」当 culture 写一遍，于是同一个名字在两处各有一份，
            // 注入时角色栏与世界书栏互相打架。
            const nameSet = new Set(cards.map((c) => c.name));
            let nameDropped = 0;
            for (const e of worldRun.value) {
              if (nameSet.has(e.title)) {
                nameDropped += 1;
                continue;
              }
              // 匹配已有草稿（同名/同触发词）→ 就地补内容；没有才新建
              const draft = drafts.find(
                (d) => d.title === e.title || (Array.isArray(d.keys) && (d.keys as string[]).some((k) => e.keys.includes(k))),
              );
              // 时序标记随 content 前缀 + keys 落库（不新增 Prisma 列）：
              // 正文注入只看「开局可知」的卡，后期卡留在作者窗与全量资料里。
              const content = decorateContent(e.content, e.reveal);
              const keys = [...e.keys, ...revealKeys(e.reveal)];
              if (draft) {
                await prisma.lorebookEntry.update({
                  where: { id: draft.id },
                  data: { content, category: e.category, keys },
                });
              } else {
                await prisma.lorebookEntry.create({
                  data: { projectId, title: e.title, category: e.category, keys, content },
                });
              }
              worldRefined += 1;
            }
            if (nameDropped) {
              send({
                type: "progress",
                stage: "world",
                message: `${nameDropped} 条是人物，已归到角色卡（不重复进世界书）`,
                pct: 97,
              });
            }
          }
        }

        send({
          type: "done",
          ok: true,
          chapters: chapters.length,
          plotOk: Boolean(plot.mainline),
          refined,
          failed,
          skipped,
          worldRefined,
          message:
            `精修完成：剧情线 ${plot.mainline ? "1" : "0"} 条，角色 ${refined.length}/${targets.length}` +
            (failed.length ? `（${failed.length} 个未成，保留规则草稿）` : "") +
            (skipped.length ? `，跳过 ${skipped.length} 张卡` : "") +
            `，世界卡 ${worldRefined} 条`,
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
