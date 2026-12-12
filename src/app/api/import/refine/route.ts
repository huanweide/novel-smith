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
 *   - CharacterCard：role 改为固定 8 类枚举；保留导入来源标签，
 *     background / storyLine / relationships / personality 补齐。
 *     精修成功即 approved——没有人工审稿人，未通过/未执行的仍保持原状态。
 *   - Storyline：剧情脉络写为主线（type=main），七要素只填 overview 类字段，
 *     结局不预填。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest } from "@/lib/validators";
import { getSettings, recordLlmCall } from "@/lib/llm";
import { parseAIJson } from "@/lib/json-parser";
import {
  callStableJson,
  checkCharacterDossier,
  checkCharacterGlean,
  checkPlot,
  checkWorldEntries,
  type PlotDossier,
} from "@/lib/import/stable-json";
import {
  gatherCharacterEvidence,
  gatherPlotEvidence,
  gatherWorldEvidence,
  isNameAsSubject,
  mentionCountFromBackground,
  sectionTitlesOf,
} from "@/lib/import/evidence";
import { isPlausibleName } from "@/lib/import/extract-assets";
import { buildGleanPrompt, mergeGlean, shouldGlean, buildCharacterGleanPrompt, mergeCharacterGlean, shouldGleanCharacter, CHAR_GLEAN_MAX } from "@/lib/import/glean";
import { buildGroundIndex, groundEntries, judgeEntry, buildShrinkPrompt, mergeShrunk, stripMetaTalk } from "@/lib/import/grounding";
import { unanchoredTimes, TIME_ANCHOR_RULE } from "@/lib/import/time-anchor";
import { decorateContent, revealKeys } from "@/core/parsing/reveal";

export const maxDuration = 300;

/**
 * 精修覆盖多少人（2026-12-12 用户令「让 LLM 去解析清楚、把置信度提高」）。
 *
 * 从 8 提到 14：8 个之外的角色只能留着规则草稿（「证据=对话标签，出现约 N 次」），
 * 那不是人物说明，用户看到的「解释很怪」大半来自这些卡。准入没有放宽——
 * 下面仍然是「证据不足不精修、宁缺勿编」，只是把够格的更多人轮到。
 */
const REFINE_MAX = 14;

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
        // 同一项目重复精修/增量导入时按「导入主线」与卷标题复用，不能每次新建一套，
        // 否则下一章规划会把同一份总纲当成多条活跃主线重复注入。
        if (plot.mainline) {
          const mainTitle = `导入主线 · ${new Date().toLocaleDateString("zh-CN")}`;
          const existingMain = await prisma.storyline.findFirst({
            where: { projectId, type: "main", title: { startsWith: "导入主线 ·" } },
            orderBy: { order: "asc" },
          });
          if (existingMain) {
            await prisma.storyline.update({
              where: { id: existingMain.id },
              data: { description: plot.mainline, status: "active" },
            });
          } else {
            await prisma.storyline.create({
              data: {
                projectId,
                type: "main",
                title: mainTitle,
                description: plot.mainline,
                status: "active",
                order: -100,
              },
            });
          }
          for (const [i, v] of (plot.volumes ?? []).entries()) {
            const existingVolume = await prisma.storyline.findFirst({
              where: { projectId, type: "side", title: v.title },
            });
            if (existingVolume) {
              await prisma.storyline.update({
                where: { id: existingVolume.id },
                data: { description: v.summary, status: "active", order: -90 + i },
              });
            } else {
              await prisma.storyline.create({
                data: { projectId, type: "side", title: v.title, description: v.summary, status: "active", order: -90 + i },
              });
            }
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
          // 先按导入时统计的提及量预筛，再计算证据量。旧实现先按名字字母序截 16 张，
          // 40 个角色里排在后面的真主角会在第一步就失去资格，「按戏份排序」形同虚设。
          .filter((card) => isPlausibleName(card.name))
          .sort((a, b) => {
            const pa = a.name === proto ? 1 : 0;
            const pb = b.name === proto ? 1 : 0;
            return pb - pa || mentionCountFromBackground(b.background) - mentionCountFromBackground(a.background);
          })
          .slice(0, REFINE_MAX * 2)
          .map((card) => ({ card, ctx: gatherCharacterEvidence(chapters, card.name) }))
          .filter(({ card, ctx }) => {
            // 纯规则背景 + 没有正文证据：不该让模型根据名字编一份档案。
            // 已有作者内容的卡仍可精修，因此只拦「导入自动识别」占位卡。
            const bg = String(card.background || "");
            const onlyDraft = !bg || bg.includes("导入原文自动识别");
            if (onlyDraft && ctx.length < 40) {
              skipped.push({ name: card.name, why: "没有取到该角色的正文证据，保留原卡" });
              return false;
            }
            return true;
          })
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
        // 角色补漏：只追「结构缺角」的卡（关系<2 或 台词 0 句），全局上限 2 次——
        // 8 张卡各追一次等于调用翻倍，而缺角是少数（真机 4 张里 1–2 张）。
        let charGleanUsed = 0;
        const charGleanFixed: string[] = [];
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

          let r = run.value;
          let gleanNote = "";

          // ── 角色补漏：档案结构性缺角才追一次（关系 <2 条 或 台词 0 句）──
          // 与世界卡的 gleaning 语义不同：那里补「少了一条设定」，这里补「这个人的
          // 关系网与说话方式没写全」。第二轮只许补这两样，主体（身世/性格/弧线）
          // 一个字都不许改——模型第二轮最爱把它们改写成更漂亮的空话。
          if (shouldGleanCharacter(r) && charGleanUsed < CHAR_GLEAN_MAX) {
            charGleanUsed += 1;
            const glean = await callStableJson({
              call: ({ temperature }) =>
                callLLM(
                  buildCharacterGleanPrompt({
                    name: card.name,
                    existingRelations: r.relationships.map((x) => x.name),
                    existingExamples: r.dialogueStyle.examples.length,
                    evidence: ctx,
                  }),
                  "import_refine_char_glean",
                  temperature,
                ),
              validate: checkCharacterGlean,
              // 补漏一次不成就收手——空数组本就是合法答案，重试只会逼它硬编
              attempts: 1,
            });
            if (glean.ok) {
              const m = mergeCharacterGlean(r, glean.value);
              if (m.addedRel || m.addedExample) {
                r = { ...r, relationships: m.merged.relationships, dialogueStyle: m.merged.dialogueStyle };
                charGleanFixed.push(`${card.name}（+${m.addedRel} 关系 / +${m.addedExample} 台词）`);
                gleanNote = `，补漏 +${m.addedRel} 关系 / +${m.addedExample} 台词`;
              }
            }
          }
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
              // 没有人工审稿人：精修成功且证据来自原文的卡直接可用。
              // 失败/跳过的卡不会走到这里，仍保持原状态，避免把规则空草稿放进正文。
              reviewStatus: "approved",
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
              // 只追加角色定位，不能用 [r.role] 覆盖「导入提炼/证据/已合并」等来源标记；
              // 否则下一轮无法识别导入卡，自动填卡也会误走原创创作模式。
              tags: [...new Set([
                ...(Array.isArray(card.tags) ? card.tags.map(String) : []),
                r.role,
              ])] as never,
            },
          });
          refined.push(card.name);
          finished += 1;
          tick(`角色 ${finished}/${targets.length} 完成：${card.name}${gleanNote}`);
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

        // ── 5. 世界卡精修：规则草稿 → 抽取 → 补漏 → 回核 → 落库 ──
        send({ type: "progress", stage: "world", message: "精修世界卡设定…", pct: 94 });
        const worldEvidence = gatherWorldEvidence(chapters);
        // 全文核验索引（不是拿证据核）：证据只是喂给模型的采样，判定要对着整本书。
        // 一次 O(字数) 建索，之后每条 O(内容长)——几百万字也就多几百毫秒。
        const groundIdx = buildGroundIndex(fullText);
        // 节标题集合来自本书自己的章节名（数据驱动，不是黑名单）
        const sectionTitles = sectionTitlesOf(chapters);
        const WORLD_LIMIT = 8;
        let worldRefined = 0;
        /** 弱依据被自审写短的条数（不是「标出来给人看」，是已经改过了） */
        let worldShrunk = 0;
        let worldShrinkRejected = 0;
        let worldGleaned = 0;
        const worldDropped: string[] = [];
        // 声明必须在外层：done 事件在块外读它（「声明位置决定功能是否存在」的老坑）
        let worldFloating: string[] = [];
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
          // 提示词三处借鉴（都在 PROCESS/research-LLM解析/maxlearn 笔记里有原文行号）：
          // ① 节标题只作背景——LightRAG `prompt.py:105` 明写不得从标题抽实体；
          // ② 不要凑满——LightRAG `prompt.py:95-99` "Do not try to fill the limit"；
          // ③ 写状态迁移而不是终态——mem0 v3 `prompts.py:612-619`
          //    "Bad: 'prefers oat milk' / Good: 'switched from almond to oat after an allergy'"。
          const worldRules =
            `【时序铁律——同人开局按这个判定，不得偷懒】\n` +
            `证据段带【第N章·节名】。方括号里的节名**只用于定位，不是设定本身**——\n` +
            `绝不从节标题（「负面效果」「第一部结局」「创作背景」「角色介绍」这类）提炼条目。\n` +
            `只有开局章节就存在、且当时的人能知道的设定才标 knownAtStart=true；\n` +
            `后期才出现的组织、能力、人物、身份升级、终局形态与反转，一律 knownAtStart=false。\n` +
            `isSpoiler=true 只给「结局才揭晓的真相/终局形态」；单纯后期登场的人物给 false。\n` +
            `「三年前发过大水」这类**往事**若开局时人们就知道，仍算 knownAtStart=true——\n` +
            `knownAtStart=false 只给「开局时还没发生 / 还没被人知道」的东西。\n` +
            `firstChapter 取证据里最早出现这个设定的章号，找不到给 null。\n` +
            `【写法铁律】content 写「现在是什么样」，**若它和早先不一样，写明从什么变成什么**\n` +
            `（换了首领、迁了地盘、废了旧规矩都要写出来——只写终态，后续注入会把十几章前的旧状态当现在）。\n` +
            `最多 ${WORLD_LIMIT} 条，只写原文明确存在的设定；不写空泛的「这个世界很神奇」；\n` +
            `**没有那么多就少给，不要为了凑满上限硬编**；一条都没有就给空数组。\n` +
            TIME_ANCHOR_RULE;

          const worldPrompt = (reject?: string, evidence = worldInput) =>
            `你是小说世界观分析师。只从原文片段提炼真实设定，每条必须能在片段里找到依据。\n` +
            `输出 JSON：{"entries":[{"title":"设定名","category":"geography|faction|power|organization|culture|item","keys":["触发词1","触发词2"],` +
            `"content":"60-140字具体内容：这个设定是什么、怎么运转、原文里的具体表现",` +
            `"knownAtStart":true/false,"firstChapter":最早出现的章号或null,"isSpoiler":true/false}]}\n` +
            worldRules +
            (reject ? `\n${reject}\n` : "") +
            `\n${evidence}`;

          const worldRun = await callStableJson({
            call: ({ temperature, reject }) => callLLM(worldPrompt(reject), "import_refine_world", temperature),
            validate: checkWorldEntries,
          });

          let entries = worldRun.ok ? worldRun.value : [];

          if (!worldRun.ok) {
            send({
              type: "progress",
              stage: "world",
              message: `世界卡未成（规则草稿保留）：试了 ${worldRun.tries} 次，${worldRun.reasons.at(-1) ?? "原因未知"}${
                worldRun.lastSample ? `；上轮输出：${worldRun.lastSample.slice(0, 80)}` : ""
              }`,
              pct: 96,
            });
          } else if (shouldGlean(entries.length, WORLD_LIMIT)) {
            // ── 补漏：首轮没抽满才追一次（graphrag 默认 max_gleanings=1）──
            send({
              type: "progress",
              stage: "world",
              message: `世界卡首轮 ${entries.length} 条，追问一次漏掉的设定…`,
              pct: 95,
            });
            const gleanRun = await callStableJson({
              call: ({ temperature, reject }) =>
                callLLM(
                  buildGleanPrompt({
                    existing: entries.map((e) => e.title),
                    evidence: worldInput,
                    limit: WORLD_LIMIT - entries.length,
                    extra: `字段与上一轮完全一致（title/category/keys/content/knownAtStart/firstChapter/isSpoiler）。\n${worldRules}`,
                  }) + (reject ? `\n${reject}` : ""),
                  "import_refine_world_glean",
                  // 追问不需要多轮试错：一次不成就收手，首轮结果照用
                  0.25,
                ),
              validate: checkWorldEntries,
              attempts: 1,
            });
            if (gleanRun.ok && gleanRun.value.length) {
              const m = mergeGlean(entries, gleanRun.value, WORLD_LIMIT);
              entries = m.merged;
              worldGleaned = m.added.length;
              send({
                type: "progress",
                stage: "world",
                message:
                  `补漏 +${m.added.length} 条` +
                  (m.duplicates ? `（去重 ${m.duplicates} 条）` : "") +
                  (m.improved ? `（补齐 ${m.improved} 条）` : "") +
                  `，现 ${entries.length} 条`,
                pct: 96,
              });
            }
          }

          if (entries.length === 0) {
            if (worldRun.ok) {
              send({ type: "progress", stage: "world", message: "世界卡：原文采样里没提炼出可坐实的具体设定（规则草稿保留）", pct: 96 });
            }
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
            let headingDropped = 0;
            const survivors = entries.filter((e) => {
              if (nameSet.has(e.title)) {
                nameDropped += 1;
                return false;
              }
              // 节标题不是设定（数据驱动：本书自己的章名集合）
              if (sectionTitles.has(e.title)) {
                headingDropped += 1;
                worldDropped.push(`${e.title}（这是节标题，不是设定）`);
                return false;
              }
              return true;
            });

            // ── 接地回核：把每条对回全文，抓「原文没有的设定」──
            const report = groundEntries(survivors, groundIdx);
            for (const d of report.dropped) worldDropped.push(`${d.entry.title}（${d.why}）`);
            let finalEntries = [...report.kept, ...report.weak].map((e) => ({
              ...e,
              // 普通精修结果也可能带「原文没有更多记载」这类汇报；所有落库条目统一清洗，
              // 不能只清自审重写的那部分——它会跟着 content 进提示词、进读者眼前。
              content: stripMetaTalk(e.content),
            })).filter((e) => {
              // 整条都只是模型汇报时，清洗会把内容掏空；不能留一张只有标题的空卡。
              if (e.content.trim().length >= 20) return true;
              worldDropped.push(`${e.title}（清洗后没有有效设定内容）`);
              return false;
            });

            /**
             * ── 弱依据自审收窄：AI 改 AI，不交给人 ──
             *
             * 产品前提是「没有人工审核，用户只当读者」。所以「把弱依据标出来给作者窗看」
             * 这条路是死的——读者不会去作者窗，标了等于没标，weak 落库就是直接进读者眼前。
             * 唯一站得住的做法：把判据的诊断（哪儿站不住）连同原文证据一起给模型，
             * 要求它做减法，只留原文撑得住的部分。批量一次调用，与书大小无关。
             */
            if (report.weak.length > 0) {
              send({
                type: "progress",
                stage: "world",
                message: `自审收窄 ${report.weak.length} 条弱依据（原文只支撑得住一部分）…`,
                pct: 96,
              });
              const shrinkRun = await callStableJson({
                call: ({ temperature }) =>
                  callLLM(
                    buildShrinkPrompt({
                      weak: report.weak.map((e) => ({
                        title: e.title,
                        content: e.content,
                        why: judgeEntry(e, groundIdx).why,
                      })),
                      evidence: worldInput,
                    }),
                    "import_refine_world_shrink",
                    temperature,
                  ),
                validate: checkWorldEntries,
                attempts: 1,
              });
              if (shrinkRun.ok && shrinkRun.value.length > 0) {
                const m = mergeShrunk(
                  finalEntries,
                  shrinkRun.value.map((e) => ({ title: e.title, content: e.content })),
                );
                finalEntries = m.merged;
                worldShrunk = m.shrunk;
                worldShrinkRejected = m.rejected;
                // 收窄后仍站不住的（说明它连减法都做不成）才剔除——这是最后一道
                const weakTitles = new Set(report.weak.map((e) => e.title));
                finalEntries = finalEntries.filter((e) => {
                  if (!weakTitles.has(e.title)) return true;
                  if (judgeEntry(e, groundIdx).verdict === "fabricated") {
                    worldDropped.push(`${e.title}（收窄后仍无依据）`);
                    return false;
                  }
                  return true;
                });
                send({
                  type: "progress",
                  stage: "world",
                  message:
                    `收窄完成：${m.shrunk} 条写短了` +
                    (m.rewritten - m.shrunk > 0 ? `、${m.rewritten - m.shrunk} 条等长修正` : "") +
                    (m.rejected ? `、${m.rejected} 条被拒（想扩写或无对应条目）` : ""),
                  pct: 97,
                });
              }
            }

            // ── 时间锚点：相对时间得有参照事件，否则后续注入会把它当「当下的三年前」──
            worldFloating = finalEntries.flatMap((e) =>
              unanchoredTimes(e.content).map((t) => `${e.title}·${t.phrase}`),
            );

            for (const e of finalEntries) {
              // 匹配已有草稿（同名/同触发词）→ 就地补内容；没有才新建
              const draft = drafts.find(
                (d) => d.title === e.title || (Array.isArray(d.keys) && (d.keys as string[]).some((k) => e.keys.includes(k))),
              );
              // 时序同时写进可查询列与 content/keys：列供后续按章渐进解锁，
              // 前缀/keys 兼容旧的关键词注入路径，两者不能互相替代。
              const content = decorateContent(e.content, e.reveal);
              const keys = [...e.keys, ...revealKeys(e.reveal)];
              if (draft) {
                await prisma.lorebookEntry.update({
                  where: { id: draft.id },
                  data: {
                    content, category: e.category, keys,
                    reviewStatus: "approved",
                    revealKnownAtStart: e.reveal.knownAtStart,
                    revealFirstChapter: e.reveal.firstChapter,
                    revealIsSpoiler: e.reveal.isSpoiler,
                  },
                });
              } else {
                await prisma.lorebookEntry.create({
                  data: {
                    projectId, title: e.title, category: e.category, keys, content,
                    reviewStatus: "approved",
                    revealKnownAtStart: e.reveal.knownAtStart,
                    revealFirstChapter: e.reveal.firstChapter,
                    revealIsSpoiler: e.reveal.isSpoiler,
                  },
                });
              }
              worldRefined += 1;
            }

            const notes: string[] = [];
            if (nameDropped) notes.push(`${nameDropped} 条是人物，已归到角色卡`);
            if (headingDropped) notes.push(`${headingDropped} 条是节标题`);
            if (report.dropped.length) notes.push(`${report.dropped.length} 条原文里查不到依据`);
            if (worldShrunk) notes.push(`${worldShrunk} 条弱依据已自审写短`);
            if (worldShrinkRejected) notes.push(`${worldShrinkRejected} 条收窄被拒（试图扩写）`);
            if (report.keyFixed) notes.push(`${report.keyFixed} 条触发词改成设定名`);
            if (worldFloating.length) notes.push(`${worldFloating.length} 处时间漂浮（如 ${worldFloating.slice(0, 2).join("、")}）`);
            if (notes.length) {
              send({
                type: "progress",
                stage: "world",
                message: `世界卡落库 ${worldRefined} 条：${notes.join("；")}`,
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
          worldGleaned,
          worldShrunk,
          worldShrinkRejected,
          worldDropped,
          worldFloating,
          charGleaned: charGleanFixed,
          message:
            `精修完成：剧情线 ${plot.mainline ? "1" : "0"} 条，角色 ${refined.length}/${targets.length}` +
            (failed.length ? `（${failed.length} 个未成，保留规则草稿）` : "") +
            (charGleanFixed.length ? `（补漏 ${charGleanFixed.length} 张）` : "") +
            (skipped.length ? `，跳过 ${skipped.length} 张卡` : "") +
            `，世界卡 ${worldRefined} 条` +
            (worldGleaned ? `（补漏 +${worldGleaned}）` : "") +
            (worldShrunk ? `，${worldShrunk} 条弱依据已写短` : "") +
            (worldDropped.length ? `，核掉 ${worldDropped.length} 条无依据` : ""),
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
