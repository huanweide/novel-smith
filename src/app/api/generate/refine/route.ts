/**
 * POST /api/generate/refine
 *
 * 微调/续写 —— 基于已有内容按用户指令修改或补长。
 * 管线：数据加载 → 角色预处理 → 规则注入 → 上下文构建 → 流式生成 → 扫描+存储
 */
export const maxDuration = 300;
import { jsonError } from "@/lib/api-error";
import { sseError } from "@/lib/sse-error";
import { requireFields } from "@/lib/api-body";
import { rateLimit, clientIp, rateLimitResponse } from "@/lib/rate-limit";

import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { AgentOrchestrator } from "@/core/agents";
import { applyRegexRules } from "@/core/post-process/regex";
import { countTokens } from "@/core/assembly/tokenizer";
import { collectForbiddenPatterns } from "@/lib/forbidden-checker";
import { applyTargetedFixReplacement } from "@/lib/targeted-fix";
import { resolveRefineIntent, resolveRefineMode } from "@/lib/refine-intent";
import {
  loadGenerationContext,
  handleNewCharacters,
  filterByConfirmedCards,
  prepareAuthorNote,
  extractLLMConfig,
  buildGenerationContext,
  runPostGenerationPipeline,
  formatStorylines,
  loadStorylinesWithEvents,
  formatDigest,
  formatStage,
  injectContextBlocks,
} from "@/core/pipeline";
import { buildRecallBlock, safeFillAfterWriting } from "@/core/babylore/loop";
import { triggerForeshadowDetect } from "@/core/confirm-guard";

export async function POST(request: Request) {
  // L2-001：生成微调限流（1 分钟 10 次），业务 LLM 调用前拦截
  if (!rateLimit("generate/refine", clientIp(request), 10, 60000).ok) {
    return rateLimitResponse();
  }
  try {
    const {
      projectId, nodeId, instruction, targetWords = 500,
      confirmedCardIds, cardNotes, newCharacterRequests, authorNote,
      selectedText, storylineId, diffuseCompleted,
      mode, // 阶段3：mode==="roll" 整章重掷（按重写需求从头重写全章）
    } = await request.json();
    const reqCheck = requireFields({ projectId, nodeId }, ["projectId", "nodeId"]);
    if (!reqCheck.ok) return reqCheck.response;

    // ── 1. 加载上下文 ──
    const data = await loadGenerationContext(projectId, nodeId);
    if (!data.project || !data.currentNode) {
      return NextResponse.json({ error: "项目或节点不存在" }, { status: 404 });
    }

    // #123 软删防复活：已移入回收站的节点不允许精修，避免覆写已删正文导致「幽灵复活」
    if (data.currentNode.deletedAt) {
      return NextResponse.json({ error: "该节点已被删除（回收站），无法精修。如需操作请先从回收站恢复" }, { status: 410 });
    }

    // ── 2. 角色预处理 ──
    const allChars = await handleNewCharacters(data.characters as any, newCharacterRequests, projectId, "微调");
    const activeChars = filterByConfirmedCards(allChars as any, confirmedCardIds);

    // ── 3. 作者指令 ──
    const effectiveAuthorNote = authorNote || data.project.authorNote || "";
    const finalAuthorNote = await prepareAuthorNote(effectiveAuthorNote, cardNotes, allChars as any, projectId);

    // ── 4. LLM 配置 ──
    const { template, customForbidden, effectiveTemperature, effectiveTopP } = extractLLMConfig(data);

    // ── 5. 上下文窗口 ──
    const currentNodeIndex = data.allNodes.findIndex((n: any) => n.id === nodeId);
    const previousNodes = data.allNodes.slice(Math.max(0, currentNodeIndex - 4), currentNodeIndex);

    // ── 6. Prompt 上下文 ──
    const promptContext = await buildGenerationContext({
      data,
      activeCharacters: activeChars as any,
      authorNote: finalAuthorNote,
      previousNodes: previousNodes as any,
      pendingCommitments: data.pendingCommitments,
    });

    // ── 7. 微调指令（路由特有逻辑）──
    const existingContent = data.currentNode.content || "";
    const hasContent = existingContent.trim().length > 0;

    // 阶段3：整章重掷（roll）。显式 mode 判定，不靠关键词猜（「重写这段对话」是常见微调指令，猜错=不可逆正文损失）。
    const modeDecision = resolveRefineMode(mode);
    const isFullRewrite = modeDecision.isFullRewrite;

    // #124：输出预算上限（cap）。已有正文 + 目标续写字数 超过上限时，模型无法完整重输出前文，
    // 会触发 L5-06 静默丢内容或 L5-02 截断。此处显式检测，向前端发 notice + done 标记，杜绝「静默截断」。
    // roll 不重输出原文，故不套用该 cap（预算只给新正文）。
    const BUDGET_CEILING = 5000;
    const requestedBudget = existingContent.length + targetWords;
    const budgetCapped = !isFullRewrite && requestedBudget > BUDGET_CEILING;
    const refineInstruction = instruction && instruction.trim().length > 0
      ? instruction.trim()
      : isFullRewrite
        ? "重新写一版本章：保持人物设定与已定稿剧情走向一致，但在叙事节奏、场景调度与文字表达上给出全新版本。"
        : "请在现有正文基础上自然续写，保持文风一致，推进剧情。";
    // 意图判定抽到纯函数（refine-intent.ts），核心不变量：选中即改优先于增量续写。
    // 旧版把 isContinuationIntent 排在 hasSelectedText 之前，工具条「续写」预设指令含「续写」
    // → 增量追加把模型输出整段拼到章末；模型又在输出里复述了选中段 → 落库出现重复段。
    // v1.6.47 增量续写、v1.6.51 局部替换两种模式的原有行为在不选中时完全不变。
    const intent = resolveRefineIntent({
      hasContent,
      instruction: refineInstruction,
      selectedText: modeDecision.ignoreSelectedText ? undefined : selectedText,
    });
    // roll 覆盖：整章重掷忽略选区、不走增量续写（不是接着写，是重新写）。
    const isTargetedFix = !isFullRewrite && intent.isTargetedFix;
    const hasSelectedText = modeDecision.ignoreSelectedText ? false : intent.hasSelectedText;
    const isContinuationIntent = modeDecision.forceNotContinuation ? false : intent.isContinuationIntent;

    const cardNotesText = cardNotes
      ? Object.entries(cardNotes as Record<string, string>)
          .filter(([, n]) => n.trim())
          .map(([id, n]) => { const c = allChars.find((x: any) => x.id === id); return c ? `[${c.name}] ${n}` : ""; })
          .filter(Boolean).join("\n")
      : "";

    let writingInstruction: string;
    if (isFullRewrite) {
      // 阶段3 整章重掷：与「微调」最本质的区别是——微调铁律要求「输出必须完整包含已有正文」，
      // roll 则允许从头重写、推翻旧版。旧正文只作为「上一版参考」注入，让模型知道要避开什么，
      // 但不要求复述任何句子。目标字数即本章目标，预算不叠加旧正文长度。
      const oldVersion = existingContent.trim()
        ? `\n【上一版正文（仅供参考，可完全推翻，禁止复述）】\n---\n${existingContent.slice(-2500)}${existingContent.length > 2500 ? "\n…(前文省略)…" : ""}\n---\n`
        : "";
      writingInstruction = `${cardNotesText ? "\n【用户角色备注——最高优先级】\n" + cardNotesText : ""}【整章重掷——按重写需求从头重写本章，输出完整新正文】
${oldVersion}
【重写需求（最高优先级）】${refineInstruction}

【铁律】
1. 输出一版**全新的完整章节正文**，不要复述、续写或拼接上一版，不要输出任何说明性文字或「以下是重写」开场白。
2. 人物设定、已定稿的剧情走向、一致性事实基线必须遵守；叙事节奏、场景调度、文字表达按重写需求重新组织。
3. 篇幅严格贴近目标字数约 ${targetWords} 字，完整起承转合，章末留悬念。
4. 只输出正文本身。`;
    } else if (isContinuationIntent) {
      // 增量续写模式：只生成续写增量，不重输出已有正文（从根上消除「重输出全文撞 max_tokens 截断」）
      writingInstruction = `${cardNotesText ? "\n【用户角色备注——最高优先级】\n" + cardNotesText : ""}【续写任务——只生成续写增量，不要复述已有正文】
已有正文末尾（仅作衔接参考，严禁重复输出）：
---
${existingContent.slice(-600)}
---

用户指令：${refineInstruction}

请从正文断点处无缝衔接，自然续写约${targetWords}字。只输出新增的续写内容本身，不要复述、不要总结、不要加「以下是续写」等开场白。`;
    } else if (hasContent) {
      // 2026-12-05 用户令：微调是「基于本章当前全文，按指令重新打磨这一章」，
      // 不是只让模型小修或续写；允许按指令重写受影响段落，输出完整修改后的全章。
      writingInstruction = `${cardNotesText ? "\n【用户角色备注——最高优先级】\n" + cardNotesText : ""}【${isTargetedFix ? "精准修复" : "本章微调"}任务——${isTargetedFix ? "只定点修改指定片段" : "基于本章当前全文，按用户要求重新打磨这一章"}】

【本章当前正文（共${existingContent.length}字，这是要修改的原稿，不是待续写的片段）】
---
${existingContent.slice(-5000)}${existingContent.length > 5000 ? "\n\n…(前文省略)…" : ""}
---

【用户要求（最高优先级）】${refineInstruction}

${isTargetedFix ? `【精准修复铁律——违反即不合格】
1. 你是外科医生，不是重写作家。只动刀，不换人。
2. 找到问题位置的那几句话——只改那几句。其余文字、标点、换行、段落结构一个字都不许动。
3. 如果问题位置引用的原文和你的修改之间不矛盾——优先保留原文。
4. 输出的全文必须和原文99%相同——只有问题位置不同。
5. 禁止顺手润色、禁止调段落、禁止改标点风格。
6. 输出完整修改后全文——用原文+局部替换的方式，不要只输出修改片段。` : `【执行规则】
1. 你的输出是「修改后的完整本章正文」，不是续写片段、不是修改说明，也不要只输出局部。
2. 用户要求改的地方，按指令直接改到位；允许重写、扩写或压缩受影响的段落。
3. 用户没要求改的地方，保留原剧情、人物设定与既定事实，不要顺手删改。
4. 如果用户指出的是整章问题（节奏 / 逻辑 / 文风 / 视角），就按新方向把整章重新组织一遍，不要只做表面润色。
5. 与前后章保持连贯，章末衔接不要断裂。
6. 只输出正文本身，不要「以下是修改版」等开场白。`}`;
    } else {
      writingInstruction = `${cardNotesText ? "\n【用户角色备注——最高优先级】\n" + cardNotesText : ""}此章节暂无正文。请按以下指令从零撰写：${refineInstruction}\n\n目标字数：约${targetWords}字。`;
    }
    // v1.6.51（#124 长章修改类防截断真实修复）：当存在选中原文片段时，覆盖为「局部替换」prompt，
    // 只让模型生成该片段的改写版（路由层精确匹配替换回原正文），从根上消除长章全文重输出撞 max_tokens 截断。
    // 放在 if/else 链之后、以「最后赋值胜出」覆盖 hasContent 分支已生成的「全文重输出」prompt，不动原多行模板。
    if (hasContent && hasSelectedText && !isFullRewrite) {
      writingInstruction = `${cardNotesText ? "\n【用户角色备注——最高优先级】\n" + cardNotesText : ""}【局部精准修改任务——只输出「被选中片段」按指令改写后的完整片段，严禁重输出全文】
用户选中的原文片段（必须严格基于它改写，保持与前后文衔接）：
---
${selectedText.trim()}
---

用户指令：${refineInstruction}

【铁律】
1. 只输出改写后的「那一段」完整内容（即替换掉上面选中片段的新文本），不要复述前文后文、不要加「以下是修改」等开场白。
2. 文风、人称、视角必须与选中片段及前后文完全一致。
3. 长度应与选中片段大致相当，除非指令明确要求扩写或缩写。
4. 严禁输出说明性文字，只输出替换片段本身。`;
    }

    // ── 7.5 宝宝流记忆召回（与 write 路由共享闭环逻辑） ──
    const { block: refineRecallBlock, items: refineRecallItems } = await buildRecallBlock({
      projectId,
      recallText: [
        refineInstruction,
        (data.currentNode.content || "").slice(-1500),
        activeChars.map((c: any) => c.name).join("、"),
      ].join("\n"),
      loreEntries: data.loreEntries,
    });
    if (refineRecallBlock) writingInstruction += refineRecallBlock;

    // #204：故事线「据此续写」——把主线/支线上下文注入精修/续写指令
    const storylineCtx = await loadStorylinesWithEvents(projectId);
    if (storylineCtx.length > 0) {
      const formatted = formatStorylines(storylineCtx, {
        targetStorylineId: storylineId,
        diffuseCompleted: !!diffuseCompleted,
      });
      if (formatted) {
        writingInstruction +=
          "\n\n【剧情线上下文——本章必须呼应以下故事线，核心推进线为最高优先级】\n" + formatted;
      }
    }

    // v1.8.23 + v1.8.24：长期记忆摘要 + 全书节奏阶段（防抢跑指令）统一注入尾部
    const digestBlock = formatDigest(data.project as any);
    const stageBlock = formatStage(data.narrativeStage);
    writingInstruction = injectContextBlocks(writingInstruction, [digestBlock, stageBlock]);

    // ── 8. 调度器（支持项目级 LLM 覆盖）──
    // L1-005：loadGenerationContext 已加载完整 project（含 llmConfig / postProcessingRules），直接复用，避免重复 DB 查询
    const projLlm = data.project?.llmConfig;
    const projectRules = data.project?.postProcessingRules;
    const orchestrator = await AgentOrchestrator.fromSettings(
      { defaultTemperature: effectiveTemperature, defaultTopP: effectiveTopP },
      projLlm as unknown as Record<string, unknown> | null,
    );

    // ── 9. SSE 流 ──
    // 流式输出开关（AppSettings.streaming，默认开）：关=生成期间不推 token，done 一次性携带全文
    const refineSettings = await prisma.appSettings.findUnique({
      where: { id: "default" },
      select: { streaming: true },
    });
    const streamingOut = refineSettings?.streaming ?? true;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (obj: object) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        };

        try {
          let newContent = "";
          let finishReason: string | undefined; // L5-01：流式截断信号

          if (refineRecallItems.length > 0) {
            send({ type: "babylore_recall", items: refineRecallItems });
          }

          // L5-01 修复(Round9)：refine 需重输出「已有正文+增量」，目标输出字数=已有正文长+增量，
          // 据此放大 max_tokens 预算（resolveMaxTokens 按 targetWordCount*1.6），避免整章重输出在已有正文处被截断。
          // cap 5000 字（≈8000 token）防止超模型 max_tokens 硬上限。
          // #124：超上限时先发 notice，前端明确告警（建议「分段精修」或「提高预算上限」），不再静默截断。
          if (budgetCapped) {
            send({
              type: "notice",
              kind: "budget_capped",
              ceiling: BUDGET_CEILING,
              existingLen: existingContent.length,
              requested: requestedBudget,
              mode: hasContent ? "refine" : "write",
            });
          }
          // v1.6.47：增量续写模式预算只给续写字数（targetWords），不再叠加已有正文长，
          // 从根上消除「重输出全文撞 max_tokens 截断」；全文重输出模式保持原预算逻辑。
          const targetForModel = isFullRewrite || isContinuationIntent
            ? targetWords
            : (hasContent ? Math.min(existingContent.length + targetWords, BUDGET_CEILING) : targetWords);
          for await (const chunk of orchestrator.writeSection(
            promptContext, writingInstruction,
            targetForModel,
            undefined, undefined, effectiveTemperature, effectiveTopP,
            request.signal, // L5-04：客户端断连信号透传
          )) {
            if (chunk.type === "token") {
              newContent += chunk.content;
              if (streamingOut) send({ type: "token", content: chunk.content });
            } else if (chunk.type === "done") {
              // L5-01：流式末尾携带 finish_reason
              if (chunk.finishReason) finishReason = chunk.finishReason;
            } else if (chunk.type === "error") {
              send({ type: "error", content: chunk.content });
              controller.close();
              return;
            }
          }

          // ── 正则后处理（U1：与 write 统一消费 postProcessingRules）──
          if (Array.isArray(projectRules) && projectRules.length > 0) {
            const cleaned = applyRegexRules(newContent, projectRules);
            if (cleaned !== newContent) {
              send({ type: "postprocess_regex", content: `正则后处理已应用 ${projectRules.length} 条规则` });
              newContent = cleaned;
            }
          }

          // ── F3 修复：空响应守卫（对齐 write 路由）──
          // refine 在空响应（模型未返回正文）时若进入管线，step 3 会以空串覆盖 content，
          // 把已有章节正文清空，且 done 仍回报 status:"completed"。此处前置拦截：保留原正文、
          // 不跑管线、回报 error，避免线上节点被清空（原正文可经版本快照找回，但线上态不应被污染）。
          if (!newContent || newContent.trim().length === 0) {
            send({
              type: "error",
              content: "微调内容为空（模型未返回正文），已保留原章节正文，请重试或检查 LLM 配置",
            });
            return;
          }

          // ── v1.6.47：增量续写模式保护 + 拼接 ──
          // 增量模式：模型只生成续写增量，路由层拼回原正文。
          // - 增量过短（模型几乎没写）→ 视为失败，保留原正文
          // - 增量被 max_tokens 截断 → 丢弃不完整增量，保留原正文（不完整增量拼接会破坏衔接）
          // - 正常 → 拼接（原正文去尾空白 + 双换行 + 增量去头空白），后续统一以 newContent 落库
          // ── 全文重输出模式：保留原 L5-02 截断保护 + L5-06 缩短保护 ──
          const isShrinkIntent = /(缩写|精简|压缩|缩短|删减|提炼)/.test(refineInstruction);
          // 用户明确要求重写/整体调整时，允许新版比旧版短（不再触发「输出过短」保护）
          const isRewriteIntent = /(重写|重新写|重新|重做|大改|整体改|换一种|推翻|重构)/.test(refineInstruction);
          if (isContinuationIntent) {
            if (newContent.trim().length < Math.max(50, Math.floor(targetWords * 0.3))) {
              send({
                type: "done", content: "", nodeId,
                status: data.currentNode.status, mode: "refine",
                wordCount: existingContent.length, truncated: true,
                warning: "⚠️ 续写增量过短（模型几乎未生成），已保留原章节正文，请重试。",
              });
              return;
            }
            if (finishReason === "length") {
              send({
                type: "done", content: "", nodeId,
                status: data.currentNode.status, mode: "refine",
                wordCount: existingContent.length, truncated: true,
                warning: "⚠️ 续写被 max_tokens 截断（finish_reason=length），已保留原章节正文，请重试。",
              });
              return;
            }
            newContent = existingContent.replace(/\s+$/, "") + "\n\n" + newContent.replace(/^\s+/, "");
          } else if (hasSelectedText) {
            // v1.6.51 局部替换：精确匹配 selectedText → 替换为模型输出的改写片段（锚点命中失败/过短则回退保留原文）
            const fix = applyTargetedFixReplacement(existingContent, selectedText, newContent);
            if (!fix.ok) {
              send({ type: "done", content: "", nodeId, status: data.currentNode.status, mode: "refine",
                wordCount: existingContent.length, truncated: true, warning: fix.warning });
              return;
            }
            newContent = fix.content!;
          } else {
            // ── L5-02：微调截断保护 ──
            // finish_reason==='length' 表示新正文被 max_tokens 截断。不覆盖线上节点为残片：
            // 跳过管线（post-processor 在覆盖前已 snapshotRevision 存了上一版完整正文，可经版本历史恢复），
            // 保留原完整正文，明确告警「草稿未完成」，用户重试即可恢复。
            if (finishReason === "length") {
              send({
                type: "done",
                content: "",
                nodeId,
                status: data.currentNode.status,
                mode: hasContent ? "refine" : "write",
                wordCount: (data.currentNode.content || "").length,
                truncated: true,
                warning: "⚠️ 微调被 max_tokens 截断（finish_reason=length），已保留原章节正文，未用残片覆盖，请重试。",
              });
              return;
            }
            // ── L5-06：微调完整性保护（防模型静默丢前文）──
            // 模型偶发把「续写/修改」误解为「重写精简版」，输出显著短于原正文，导致静默丢内容。
            // 当新输出 < 原正文 90% 且指令非主动缩写时，判定为未完成重输出，降级保留原正文 + 告警，
            // 类比 L5-02，避免线上节点被缩短版覆盖。
            // roll 允许新正文比旧版短（重写可能更精炼），不受 L5-06「完整性保护」约束。
            if (hasContent && !isShrinkIntent && !isRewriteIntent && !modeDecision.allowShorterOutput && newContent.length < existingContent.length * 0.9) {
              send({
                type: "done", content: "", nodeId,
                status: data.currentNode.status, mode: "refine",
                wordCount: existingContent.length, truncated: true,
                warning: "⚠️ 微调输出比原正文过短（可能未完整重输出前文），已保留原章节正文，请重试或调整指令。",
              });
              return;
            }
          }

          // 后处理管线（仅扫描+存储，跳过审校和摘要）
          const forbiddenPatterns = collectForbiddenPatterns(
            template?.forbiddenPatterns || [], customForbidden,
          );

          let result: any = { nodeId, status: "completed" };
          try {
            result = await runPostGenerationPipeline({
              send, orchestrator, projectId, nodeId,
              content: newContent,
              nodeOutline: data.currentNode.outline || "",
              activeCharacters: activeChars as any,
              activeLore: [] as any,
              chapterSummaries: data.summaries as any,
              currentNode: data.currentNode,
              chapterTitle: data.currentNode.title || "",
              chapterOrder: data.currentNode.order,
              forbiddenPatterns,
              skipReview: true,
              skipSummarize: true,
              // Next-3 护栏：纯续写意图不自动重抽基线（高频浪费），作者可手动重抽
              skipConsistencyExtract: isContinuationIntent,
            });
          } catch (e) {
            console.error("微调后处理失败（已降级为仅生成）:", e instanceof Error ? e.message : e);
            send({ type: "postprocess_skip", content: e instanceof Error ? e.message : "后处理跳过" });
          }

          // R2-007 收口（新坑2）：refine 路径后处理内 applyConfirm 传 skipDetect:true，
          // 且 skipSummarize:true 使 4.5 的 detect 补触发被整体跳过，故此处显式兜底触发 detect。
          // detect 为幂等全量重算，refine 新埋/新收的伏笔可借此回写收束率（覆盖本地蒸馏在
          // step 3.6 新创建的 pendingCommitment）。失败不阻塞微调主流程。
          try {
            const origin = new URL(request.url).origin;
            void triggerForeshadowDetect({ projectId, origin });
          } catch {
            /* detect 触发失败不影响微调主流程 */
          }

          // 宝宝流自动填表（正文 → 填表，闭合写作闭环）
          // M1（墨白 Round12）：透传 data.currentNode.order/nodeId，使写入行 _src 形如 ch{n}:batchmanual（章节段非空），与 write 路径一致。
          // IMP-002 扩充：补算 isLatestChapter 使 skipLatestChapter 在 refine 路径生效（与 confirm/batch 算法一致）。
          // R2-003：补传 source:"refine"，闭合填表溯源单链路（写章报告 F-07）；此前漏传 source 导致 _src 缺溯源段、与 confirm/manual/auto-confirm/batch 四入口不一致。
          let refineIsLatest = false;
          try {
            const agg = await prisma.storyNode.aggregate({ where: { projectId, deletedAt: null }, _max: { order: true } });
            refineIsLatest = data.currentNode.order === (agg._max.order ?? data.currentNode.order);
          } catch { /* 聚合失败按非最新，保守填表 */ }
          const babylore = await safeFillAfterWriting({
            projectId,
            content: newContent,
            send,
            nodeOrder: data.currentNode.order,
            isLatestChapter: refineIsLatest,
            nodeId,
            source: "refine",
            projectLlmConfig: projLlm as unknown as Record<string, unknown> | null,
          });

          const tokenCount = countTokens(newContent);
          send({
            type: "done", content: streamingOut ? "" : newContent, nodeId: result?.nodeId || nodeId, status: result?.status || "completed",
            mode: hasContent ? "refine" : "write", wordCount: newContent.length,
            usage: { completionTokens: tokenCount, totalTokens: tokenCount },
            babylore,
            // #124：透传预算上限信息，供前端判断是否需要提示用户（增量模式不受预算上限约束，强制 false 避免误导）
            budgetCapped: isContinuationIntent ? false : budgetCapped, budgetCeiling: BUDGET_CEILING, existingLen: existingContent.length, newLen: newContent.length,
          });
        } catch (err) {
          // L2-003：SSE 错误路径泛化，不向客户端回显原始 err.message；用 sseError 收敛为可读错误事件
          console.error("[generate/refine] 微调失败:", err);
          send(sseError(err));
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
    });
  } catch (err) {
    return jsonError(err);
  }
}
