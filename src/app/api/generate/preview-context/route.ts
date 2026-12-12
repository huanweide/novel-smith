import { jsonError } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";
import { getApprovedCharacters, getApprovedLore } from "@/lib/approved-cards";
import { classifyEvents } from "@/lib/memory-classifier";
import { NextResponse } from "next/server";
import { buildPromptContext } from "@/core/agents";
import { getConsistencyBaselineReport } from "@/core/consistency/extractFacts";
import { auditContextQuality } from "@/core/consistency/context-audit";
import { analyzeMemoryInjection, DEFAULT_BUDGET } from "@/lib/memory-injector";
import { assemblePrompt, countTokens } from "@/core/assembly";
import { injectStyleIntoContext, styleSourceFrom, STYLE_ENTRY_ID } from "@/core/agents/style-injection";
import { normalizeCustomStyleEntries } from "@/core/style-spec";
import { getTemplate } from "@/core/templates";
import { toAppStoryNode } from "@/core/story-node-bridge";

/**
 * POST /api/generate/preview-context
 *
 * 上下文预览 —— 生成前看一下当前 Prompt 里有什么。
 * 展示各区域内容、Token 用量、触发词匹配结果。
 *
 * 请求体：{ projectId: string; nodeId: string; authorNote?: string }
 */
export async function POST(request: Request) {
  try {
    const { projectId, nodeId, authorNote } = await request.json();

    if (!projectId || !nodeId) {
      return NextResponse.json(
        { error: "缺少 projectId 或 nodeId" },
        { status: 400 }
      );
    }

    const [project, currentNode, allNodes, characters, loreEntries, summaries, loreTables, storyBeats, pendingCommitments, allSummariesAudit] =
      await Promise.all([
        prisma.project.findUnique({ where: { id: projectId } }),
        prisma.storyNode.findUnique({ where: { id: nodeId, deletedAt: null } }),
        prisma.storyNode.findMany({
          where: { projectId, content: { not: null }, deletedAt: null },
          orderBy: { order: "asc" },
        }),
        getApprovedCharacters(prisma, projectId),
        getApprovedLore(prisma, projectId),
        prisma.chapterSummary.findMany({
          where: { projectId },
          orderBy: { createdAt: "desc" },
          take: 5,
        }),
        prisma.loreTable.findMany({
          where: { projectId },
        }),
        // v3.1.29：与生产写作路径（context-loader + pre-processor）口径对齐——
        // 补加载故事线节拍 + 伏笔，才能用 classifyEvents 算出与生产完全一致的 S/A/B 三级分层记忆，
        // 否则「上下文预览」显示的记忆比真实生成少一块，排查「AI 为什么忘了某条线」时会被误导。
        prisma.storyBeat.findMany({
          where: { projectId },
          orderBy: { chapterNumber: "desc" },
          take: 30,
        }),
        prisma.pendingCommitment.findMany({
          where: { projectId },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        // 阶段2-②：审计用「全量摘要」，与上下文窗口的 take 5 分开，
        // 否则「有正文却缺摘要」的覆盖率判断会被窗口截断误报。
        prisma.chapterSummary.findMany({ where: { projectId } }).catch(() => [] as any[]),
      ]);

    if (!project || !currentNode) {
      return NextResponse.json(
        { error: "项目或节点不存在" },
        { status: 404 }
      );
    }

    // v0.46.55 修复：请求体未显式传 authorNote 时，回退到 project.authorNote
    // （作者指令是持久化配置，上下文预览必须如实反映写作用到的指令）
    const effectiveAuthorNote = authorNote || project.authorNote || undefined;

    // 找到当前节点之前的节点
    const currentNodeIndex = allNodes.findIndex((n) => n.id === nodeId);
    const previousNodes = allNodes.slice(
      Math.max(0, currentNodeIndex - 4),
      currentNodeIndex
    );

    // 构建上下文（v1.6.51.1：同步注入一致性事实基线，预览与真实生成口径一致）
    // 阶段2-②：改用 report 版，顺带拿到「剔除了几条重复事实」与全部事实供质量审计。
    const baselineReport = await getConsistencyBaselineReport(project.id).catch(() => null);
    const consistencyBaseline = baselineReport?.text ?? "";

    // v3.1.29：与生产写作路径口径对齐——用 classifyEvents 算出 S/A/B 三级分层记忆并注入，
    // 否则预览的 systemPrompt 会比真实生成少一块记忆，误导上下文排查。
    const currentChapter = (currentNode?.order ?? 0) + 1;
    const tieredMemory = classifyEvents(
      summaries as any,
      storyBeats as any,
      pendingCommitments as any,
      characters as any,
      currentChapter,
    );

    const promptContext = buildPromptContext({
      project: project as any,
      currentNode: toAppStoryNode(currentNode),
      previousNodes: previousNodes as any,
      characters: characters as any,
      loreEntries: loreEntries as any,
      chapterSummaries: summaries as any,
      authorNote: effectiveAuthorNote,
      tieredMemory,
      loreTables: loreTables as any,
      consistencyBaseline,
    });

    // ── 文风注入：与生产写正文路由共用同一函数（2026-12-11）──
    // 旧代码在这里手写注入，注释声称「与 write 路由保持一致」，实际 write 路由
    // 只用了模板的温度与禁用词，stylePrompt 从未进入生产提示词——界面说注入了，
    // 正文却没收到。现在两处都调 injectStyleIntoContext，预览＝生产。
    const llmConfig = (project.llmConfig || {}) as Record<string, unknown>;
    const templateId = (llmConfig.styleTemplateId as string) || "";
    const template = templateId ? getTemplate(templateId) : undefined;
    // 2026-12-12：文风卡 / 自定义条目 / 战斗笔法与生产路由读同一份（预览＝生产）
    const styleCard = await prisma.styleCard
      .findFirst({ where: { projectId }, orderBy: { updatedAt: "desc" } })
      .catch(() => null);
    const styleResult = injectStyleIntoContext(promptContext, styleSourceFrom({
      llmConfig,
      card: styleCard as any,
      entries: normalizeCustomStyleEntries((llmConfig as any).customStyleEntries),
      templateId,
    }));
    const injectedSections: string[] = [...styleResult.injectedSections];
    injectedSections.push(
      `✅ Temperature: ${styleResult.effectiveTemp} | Top-P: ${styleResult.effectiveTopP} | 每节字数: ${styleResult.targetWords || "默认"}`,
    );

    // 组装 Prompt（不实际发送）
    const contextWindowSize = parseInt(
      process.env.CONTEXT_WINDOW_SIZE || "131072"
    );
    const { budget } = assemblePrompt(
      promptContext,
      contextWindowSize,
      "【预览模式——不会实际生成】"
    );

    // 各区域 Token 明细
    const breakdown = {
      systemPrompt: {
        tokens: countTokens(promptContext.systemPrompt),
        preview: promptContext.systemPrompt.slice(0, 200),
      },
      globalMemory: {
        tokens: countTokens(promptContext.globalMemory.projectSynopsis),
        preview: promptContext.globalMemory.projectSynopsis.slice(0, 200),
        protagonist: promptContext.globalMemory.currentProtagonist?.name || "无",
        toneKeywords: promptContext.globalMemory.toneKeywords,
      },
      triggeredLore: {
        tokens: countTokens(
          promptContext.triggeredLore.map((t) => t.entry.content).join(" ")
        ),
        count: promptContext.triggeredLore.length,
        entries: promptContext.triggeredLore.map((t) => ({
          title: t.entry.title,
          keyword: t.triggerKeyword,
          contentPreview: t.entry.content.slice(0, 100),
        })),
      },
      shortTermMemory: {
        tokens: countTokens(
          promptContext.slidingWindow.shortTerm
            .map((n) => n.content || "")
            .join(" ")
        ),
        sectionCount: promptContext.slidingWindow.shortTerm.length,
        sections: promptContext.slidingWindow.shortTerm.map((n) => ({
          title: n.title,
          wordCount: n.wordCount,
        })),
      },
      mediumTermMemory: {
        tokens: countTokens(
          promptContext.slidingWindow.mediumTerm
            .map((s) => s.summary)
            .join(" ")
        ),
        summaryCount: promptContext.slidingWindow.mediumTerm.length,
        summaries: promptContext.slidingWindow.mediumTerm.map((s) => ({
          chapterTitle: s.chapterTitle,
          summaryPreview: s.summary.slice(0, 100),
        })),
      },
      longTermMemory: {
        tokens: countTokens(
          promptContext.slidingWindow.longTerm
            .map((b) => b.description)
            .join(" ")
        ),
        beatCount: promptContext.slidingWindow.longTerm.length,
      },
      authorNote: {
        tokens: countTokens(promptContext.authorNote || ""),
        content: promptContext.authorNote || "无",
      },
    };

    // 激活的角色（在前文/大纲中出现的）
    const recentText = [
      ...previousNodes.map((n) => n.content || ""),
      currentNode.outline || "",
    ].join(" ");
    const activeCharacters = characters
      .filter((c) => {
        const names = [c.name, ...((Array.isArray(c.aliases) ? c.aliases : []) as string[])];
        return names.some((name) =>
          recentText.toLowerCase().includes(name.toLowerCase())
        );
      })
      .map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
      }));

    // ── 阶段2-② 上下文质量维护（只读诊断）──
    // 与生产路径 buildGenerationContext 同口径重建 dedupContext：当前大纲 + 最近3章摘要 + 最近2章正文，
    // 使「为什么某条记忆没被注入」的归因与真实生成一致，不另起一套判定。
    // 审计本身失败时降级为 null，绝不影响上下文预览主流程。
    let quality = null;
    try {
      const dedupContext = [
        currentNode.outline || "",
        ...(summaries as any[]).slice(0, 3).map((s: any) => s.summary || ""),
        ...(previousNodes as any[]).slice(-2).map((n: any) => n.content || n.outline || ""),
      ].join(" ");
      const memory = tieredMemory
        ? analyzeMemoryInjection(tieredMemory, dedupContext, DEFAULT_BUDGET, countTokens)
        : null;
      quality = auditContextQuality({
        summaries: (allSummariesAudit as any[]) || [],
        facts: (baselineReport?.facts ?? []) as any,
        droppedFactCount: baselineReport?.droppedFactCount ?? 0,
        supersededFactCount: baselineReport?.supersededFactCount ?? 0,
        memory,
        chaptersWithContent: (allNodes as any[]).filter((n: any) => (n.content || "").trim().length > 0).length,
        triggeredLoreCount: promptContext.triggeredLore.length,
        totalLoreCount: (loreEntries as any[]).length,
      });
    } catch (e) {
      console.error("[preview-context] 上下文质量审计失败（已降级）:", e instanceof Error ? e.message : e);
    }

    return NextResponse.json({
      quality,
      budget,
      breakdown,
      activeCharacters,
      activeCharacterCount: activeCharacters.length,
      totalCharacterCount: characters.length,
      activeLoreCount: promptContext.triggeredLore.length,
      totalPromptTokens: budget.used || countTokens(JSON.stringify(breakdown)),
      contextWindowSize,
      // P_c：usage% 自洽——分母用真实上下文窗口，分子用 budget.used（已含全部区块+writing_task），
      // 并夹取 [0,100] 且防分母为 0，避免误报 100%+ / 负值 / NaN。
      usagePercent: (() => {
        const denom = contextWindowSize > 0 ? contextWindowSize : budget.total || 1;
        const pct = ((budget.used || 0) / denom) * 100;
        return Math.max(0, Math.min(100, pct)).toFixed(1);
      })(),
      // ── 模板注入验证 ──
      templateInjection: {
        templateId: templateId || "未选择",
        templateName: template?.name || "无",
        /** 层级：system / depth2 / depth1 / depth0 —— UI 要显示挂在哪个槽位 */
        injectedLayer: styleResult.layer,
        injectedSections,
        systemPromptTokens: countTokens(promptContext.systemPrompt),
        systemPromptPreview: promptContext.systemPrompt.slice(0, 300),
        templateVerification: {
          // 只有 system 层在 systemPrompt 里；depth 层在 forcedLore 伪词条里，
          // 旧验证只看 systemPrompt，会把正确注入的 depth 层误报成「没注入」。
          templateLabelPos: styleResult.layer === "system" ? promptContext.systemPrompt.indexOf("【文风模板") : -1,
          templateNamePos: styleResult.layer === "system" ? promptContext.systemPrompt.indexOf(template?.name || "NONEXISTENT") : -1,
          forbiddenLabelPos: styleResult.layer === "system" ? promptContext.systemPrompt.indexOf("【🚫 绝对禁用词") : -1,
          pacingLabelPos: styleResult.layer === "system" ? promptContext.systemPrompt.indexOf("【节奏指引】") : -1,
          dialogueLabelPos: styleResult.layer === "system" ? promptContext.systemPrompt.indexOf("【对话指引】") : -1,
          systemPromptLength: promptContext.systemPrompt.length,
          /** depth 槽位的实际落点：伪词条在强制注入列表中的位置 */
          forcedLorePos: (promptContext.forcedLore || []).findIndex((e) => String(e.id).startsWith(STYLE_ENTRY_ID)),
          injectedTextLength: styleResult.textLength,
          templateInjected: styleResult.textLength > 0,
          forbiddenInjected: promptContext.systemPrompt.indexOf("【🚫 绝对禁用词") !== -1,
        },
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
