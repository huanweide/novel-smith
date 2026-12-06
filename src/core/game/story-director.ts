/**
 * 剧情推进 Agent：读取主线、伏笔、编年史和当前处境，给出下一拍节奏建议。
 * 模型只出建议，不改故事线/伏笔状态；失败时由调用方使用规则建议。
 */
import { completeText } from "@/core/llm/client";
import { parseAIJson } from "@/lib/json-parser";
import type { NarrativeLedger, StoryDirectorAdvice } from "./narrative/types";
import { collectCausalItems, isOpenCausal } from "./narrative/causal-view";
import { historyTimeLabel, selectHistoryForPrompt } from "./world-history";

const SYSTEM = `你是开放世界修仙/长篇故事的剧情推进导演。你的职责不是替玩家写正文，而是判断“下一拍最值得推进哪条线、用什么节奏”。
你会收到主线、支线、未收伏笔、世界编年史和当前处境。请遵守：
1. 只依据已有事实，不编造已经发生的事件、人物或关系。
2. 不替玩家做重大决定，不直接安排最终决战、全员结局或揭晓全部伏笔。
3. 允许平缓的探索、寒暄、修炼和准备；只有主线停滞或伏笔成熟时才建议加速。
4. 建议必须具体到当前场景能做的一小步，不写“推动剧情”这种空话。
5. 输出纯 JSON：{"summary":"当前节奏判断，60字内","pace":"slow|steady|push","mainLineId":"主线id或空字符串","nextMove":"下一拍具体建议，120字内","focusCommitmentIds":["伏笔id"],"avoid":["本拍避免的写法"]}`;

export function buildDirectorPrompt(input: {
  ledger: NarrativeLedger;
  chapterIndex: number;
  round: number;
  here?: string;
  playerName?: string;
}): string {
  const { ledger } = input;
  const lines = ledger.storylines.filter((s) => s.status === "active" && s.visibility !== "hidden").slice(0, 8);
  const commitments = collectCausalItems(ledger.commitments, undefined, ledger.storylines)
    .filter(isOpenCausal)
    .filter((c) => c.commitmentId)
    .slice(0, 10);
  const history = selectHistoryForPrompt(ledger.history || [], {
    line: lines.find((s) => s.type === "main"),
    maxRecent: 5,
    maxAncient: 3,
    includeAutomated: true,
  });
  return `【进度】第 ${input.chapterIndex + 1} 章 · 第 ${input.round} 轮
【扮演者】${input.playerName || "未定"}
【当前处境】${input.here || "不详"}

【活跃剧情线】
${lines.map((s) => `- id=${s.id}｜${s.type === "main" ? "主线" : "支线"}｜${s.title}｜${s.description || "无简述"}｜最近更新轮次 ${s.updatedRound}｜规划：${(s.beats || []).map((b) => b.title).join("→") || "无"}`).join("\n") || "暂无"}

【未收伏笔】
${commitments.map((c) => `- id=${c.commitmentId}｜${c.description}｜线=${c.lineId || "未归线"}`).join("\n") || "暂无"}

【编年史相关大事】
${history.map((e) => `- ${historyTimeLabel(e)}｜${e.title}：${e.detail.slice(0, 240)}`).join("\n") || "暂无"}

请给出下一拍建议。focusCommitmentIds 只能使用上面真实存在的 id，最多 2 个；没有可填空数组。`;
}

export function parseDirectorAdvice(
  raw: string,
  fallback: StoryDirectorAdvice,
  validCommitmentIds: ReadonlySet<string> = new Set(),
): StoryDirectorAdvice {
  try {
    const json = parseAIJson(raw) as Record<string, any>;
    if (!json || typeof json.nextMove !== "string" || !json.nextMove.trim()) return fallback;
    const validPace = ["slow", "steady", "push"].includes(json.pace) ? json.pace as StoryDirectorAdvice["pace"] : fallback.pace;
    return {
      summary: String(json.summary || fallback.summary).slice(0, 500),
      pace: validPace,
      ...(typeof json.mainLineId === "string" && json.mainLineId ? { mainLineId: json.mainLineId.slice(0, 100) } : fallback.mainLineId ? { mainLineId: fallback.mainLineId } : {}),
      nextMove: json.nextMove.trim().slice(0, 800),
      focusCommitmentIds: Array.isArray(json.focusCommitmentIds)
        ? json.focusCommitmentIds
          .filter((id: unknown): id is string => typeof id === "string")
          // 模型可能误用种子 id；只接受账本里真实存在的伏笔 id。
          .filter((id: string) => validCommitmentIds.has(id))
          .slice(0, 4)
        : fallback.focusCommitmentIds,
      avoid: Array.isArray(json.avoid)
        ? json.avoid.map((x: unknown) => String(x).slice(0, 200)).slice(0, 6)
        : fallback.avoid,
      generatedAt: Date.now(),
      source: "ai",
    };
  } catch {
    return fallback;
  }
}

export async function generateDirectorAdvice(input: {
  ledger: NarrativeLedger;
  chapterIndex: number;
  round: number;
  here?: string;
  playerName?: string;
  fallback: StoryDirectorAdvice;
}): Promise<StoryDirectorAdvice> {
  try {
    const raw = await completeText(SYSTEM, buildDirectorPrompt(input), { maxTokens: 1000, temperature: 0.45 });
    return parseDirectorAdvice(
      raw,
      input.fallback,
      new Set(input.ledger.commitments.map((c) => c.id)),
    );
  } catch {
    return input.fallback;
  }
}
