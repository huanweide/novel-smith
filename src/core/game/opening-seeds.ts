/**
 * 开局规划 → 主线/伏笔的最小导入。
 *
 * 建本时的章纲是作者已经确认的事实，但旧实现只把它交给开场提示词，
 * 叙事账本仍从空开始。结果玩家玩了三四轮，导演还只看见「眼前这条路」，
 * 不知道残方、失踪案和另一半下落。
 *
 * 这里不把整份世界观抄成伏笔，只提取章纲里明确写出的：
 *   主线：`主线：……`
 *   悬念：`未解/谜团/伏笔/悬念/下落/是谁/为何……`
 * 不自动填写结局，不新增模型调用；已有同标题/同描述时幂等跳过。
 */
import type { NarrativeLedger, SagaCommitment, SagaStoryline } from "./narrative/types";

function clean(text: string, max = 160): string {
  return String(text || "")
    .replace(/^[\s\-*•·\d.、)+]+/, "")
    .replace(/[；;。]+$/, "")
    .trim()
    .slice(0, max);
}

function splitClauses(text: string): string[] {
  return String(text || "")
    .split(/[\n。；;]+/)
    .map((s) => clean(s))
    .filter((s) => s.length >= 4);
}

/** 稳定短哈希：只用于给同章序号碰撞时追加后缀，不承担安全用途。 */
function descriptionHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function extractOpeningPlan(outline: string): {
  mainTitle?: string;
  mainDescription?: string;
  mysteries: string[];
} {
  const raw = String(outline || "");
  const mainMatch = raw.match(/主线\s*[：:]\s*([^\n。；;]+)/);
  const mainDescription = mainMatch ? clean(mainMatch[1], 220) : undefined;
  const mainTitle = mainDescription
    ? clean(mainDescription.split(/[，,；;]/)[0], 36)
    : undefined;
  const mysteries: string[] = [];
  for (const clause of splitClauses(raw)) {
    if (/^(主线|本章目标|开局目标|可选|玩家可以)/.test(clause)) continue;
    // 只收明确的未解事项。不能因为本章要「核对残方、目击者出现」就把
    // 已经写成行动摘要的句子再当成伏笔，否则同一件事会同时出现在章纲和伏笔账。
    if (!/(未解|谜团|悬念|伏笔|下落|秘密|真相|是谁|为何|为什么|在谁手里|被带往何处)/.test(clause)) continue;
    if (/^(可|玩家可|可以|自由选择)/.test(clause)) continue;
    mysteries.push(clause);
  }
  return {
    ...(mainTitle ? { mainTitle } : {}),
    ...(mainDescription ? { mainDescription } : {}),
    mysteries: Array.from(new Set(mysteries)).slice(0, 3),
  };
}

export function applyOpeningPlan(
  ledger: NarrativeLedger,
  outline: string,
  opts: { round?: number; chapterIndex?: number } = {},
): { ledger: NarrativeLedger; addedLines: number; addedCommitments: number } {
  const plan = extractOpeningPlan(outline);
  const round = Math.max(1, opts.round ?? 1);
  let storylines = [...(ledger.storylines || [])];
  let commitments = [...(ledger.commitments || [])];
  let addedLines = 0;
  let addedCommitments = 0;

  if (plan.mainTitle) {
    const activeMain = storylines.find((s) => s.type === "main" && s.status === "active");
    const genericMain = activeMain?.id === "sl_auto_main"
      && activeMain.title === "眼前这条路"
      && activeMain.events.length === 0;
    if (!activeMain) {
      const chapterIndex = Math.max(0, opts.chapterIndex ?? 0);
      const id = chapterIndex === 0 ? "sl_opening_main" : `sl_opening_main_c${chapterIndex + 1}`;
      if (!storylines.some((s) => s.id === id)) {
        const line: SagaStoryline = {
          id, type: "main", title: plan.mainTitle,
          description: plan.mainDescription || plan.mainTitle,
          status: "active", order: -2,
          sevenElements: { origin: plan.mainDescription || "", process: "", result: "" },
          events: [], createdRound: round, updatedRound: round,
          lastAdvancedChapter: opts.chapterIndex ?? 0,
          visibility: "open", origin: "player",
        };
        storylines = [line, ...storylines];
        addedLines += 1;
      }
    } else if (genericMain && activeMain.origin !== "player") {
      // 旧回合可能已建了空的「眼前这条路」，但还没有任何事件。
      // 用作者明确写下的方向命名它，保留 id 与后续关联，不另建重复主线。
      // 玩家已经手改过描述/来源时只补空，不能被开章再次覆盖。
      const genericDescription = "从你踏进这个世界开始，走过的事自会长成一条线。";
      const nextDescription = activeMain.description?.trim() && activeMain.description.trim() !== genericDescription
        ? activeMain.description
        : (plan.mainDescription || plan.mainTitle!);
      storylines = storylines.map((s) => s.id === activeMain.id ? {
        ...s,
        title: plan.mainTitle!,
        description: nextDescription,
        sevenElements: {
          ...s.sevenElements,
          origin: s.sevenElements.origin?.trim() || plan.mainDescription || s.sevenElements.origin,
        },
      } : s);
      addedLines += 1;
    }
  }

  for (let i = 0; i < plan.mysteries.length; i += 1) {
    const description = plan.mysteries[i].slice(0, 300);
    // 完全相同的描述在整个游戏本里只保留一笔；同前缀但内容不同的问题仍可分别入账。
    const chapterIndex = Math.max(0, opts.chapterIndex ?? 0);
    const chapterKey = `opening:${chapterIndex}:${descriptionHash(description)}`;
    if (commitments.some((c) => c.description === description)) continue;
    // 编号带章号；若章纲增删/换序后同序号已属于另一条旧悬念，
    // 追加描述哈希，不能因为 id 撞车就把新谜团静默跳过。
    const baseId = chapterIndex === 0
      ? `cm_opening_${i + 1}`
      : `cm_opening_c${chapterIndex + 1}_${i + 1}`;
    let id = baseId;
    if (commitments.some((c) => c.id === id && c.description !== description)) {
      id = `${baseId}_${descriptionHash(description).slice(0, 8)}`;
    }
    if (commitments.some((c) => c.id === id)) continue;
    const commitment: SagaCommitment = {
      id,
      description,
      source: "player",
      priority: /(失踪|真相|旧约|另一半)/.test(description) ? "high" : "medium",
      status: "pending",
      ratio: 0,
      closureConditions: [],
      entityIds: [],
      statusHistory: [{ from: "none", to: "pending", trigger: "opening_outline", round, details: chapterKey }],
      plantedRound: round,
      lineId: storylines.find((s) => s.type === "main" && s.status === "active")?.id
      || commitments.find((c) => c.lineId)?.lineId,
    };
    commitments.push(commitment);
    addedCommitments += 1;
  }

  return {
    ledger: addedLines || addedCommitments ? { ...ledger, storylines, commitments } : ledger,
    addedLines,
    addedCommitments,
  };
}
