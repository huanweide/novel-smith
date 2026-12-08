import { describe, expect, it } from "vitest";
import {
  buildRuleDirectorAdvice,
  formatHistoryForPrompt,
  ingestChapterHistory,
  normalizeHistory,
  selectHistoryForPrompt,
  sortHistory,
  upsertHistoryEvent,
} from "./world-history";
import { emptyLedger } from "./narrative/ledger";
import type { SagaHistoryEvent, SagaStoryline } from "./narrative/types";

function event(partial: Partial<SagaHistoryEvent>): SagaHistoryEvent {
  return {
    id: partial.id || Math.random().toString(36).slice(2),
    title: partial.title || "事件",
    detail: partial.detail || "",
    agoYears: partial.agoYears ?? 0,
    category: partial.category || "world",
    importance: partial.importance || "normal",
    participants: partial.participants || [],
    source: partial.source || "player",
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  };
}

describe("世界编年史", () => {
  it("古代史按距今从远到近排序，无年份事件退回章号", () => {
    const events = [
      event({ id: "now", title: "现在", agoYears: 0, chapterIndex: 3 }),
      event({ id: "30", title: "三十年前", agoYears: 30 }),
      event({ id: "300", title: "三百年前", agoYears: 300 }),
      event({ id: "unknown", title: "时间未详", agoYears: null, chapterIndex: 1 }),
    ];
    expect(sortHistory(events).map((e) => e.id)).toEqual(["300", "30", "unknown", "now"]);
  });

  it("新增与编辑保留同一 id，非法年份不毁整份账", () => {
    const base = [event({ id: "a", title: "旧名", agoYears: 30 })];
    const edited = upsertHistoryEvent(base, { id: "a", title: "新名", agoYears: 31 }, 10);
    expect(edited).toHaveLength(1);
    expect(edited[0]).toMatchObject({ title: "新名", agoYears: 31, createdAt: 1, updatedAt: 10 });
    const normalized = normalizeHistory([...edited, { id: "bad" }, null]);
    expect(normalized).toHaveLength(1);
  });

  it("同一章重复导入只更新同一 sourceRef，不复制历史", () => {
    const first = ingestChapterHistory([], { chapterIndex: 2, chapterTitle: "药庐", summary: "苏晚晴在药庐发现旧炉。" }, 10);
    expect(first.events).toHaveLength(1);
    const second = ingestChapterHistory(first.events, { chapterIndex: 2, chapterTitle: "药庐", summary: "苏晚晴在药庐发现旧炉与残方。" }, 20);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].detail).toContain("残方");
    expect(second.changed).toBe(true);
    const replay = ingestChapterHistory(second.events, { chapterIndex: 2, chapterTitle: "药庐", summary: "苏晚晴在药庐发现旧炉与残方。" }, 30);
    expect(replay.changed).toBe(false);
  });

  it("古代史只在相关时召回，当前大事优先且不会每次全量灌入", () => {
    const events = [
      event({ id: "old-related", title: "天门之战", detail: "三百年前沈砚的师门封锁天门", agoYears: 300, participants: ["沈砚"], importance: "major" }),
      event({ id: "old-unrelated", title: "南海商路", detail: "三百年前香料贸易繁盛", agoYears: 200 }),
      ...Array.from({ length: 10 }, (_, i) => event({ id: `now-${i}`, title: `当前事件${i}`, agoYears: 0, chapterIndex: i })),
    ];
    const selected = selectHistoryForPrompt(events, { text: "沈砚来到天门旧址", maxRecent: 4, maxAncient: 2 });
    expect(selected.some((e) => e.id === "old-related")).toBe(true);
    expect(selected.some((e) => e.id === "old-unrelated")).toBe(false);
    expect(selected.filter((e) => e.agoYears === 0)).toHaveLength(4);
    expect(formatHistoryForPrompt(selected)).toContain("约 300 年前");
    expect(formatHistoryForPrompt(selected)).toContain("不要把它当成本轮已发生");
  });

  it("主提示词排除自动章节/家庭摘要，导演研判可显式读取完整索引", () => {
    const events = [
      event({ id: "ch-auto", title: "第1章", detail: "自动章节摘要", source: "chapter", sourceRef: "chapter:0" }),
      event({ id: "family-auto", title: "孩子出生", detail: "自动家事", source: "family" }),
      event({ id: "player", title: "玩家手记", detail: "天门旧约", source: "player" }),
    ];
    expect(selectHistoryForPrompt(events).map((e) => e.id)).toEqual(["player"]);
    expect(selectHistoryForPrompt(events, { includeAutomated: true })).toHaveLength(3);
  });

  it("同一章多轮 BEAT 追加保留，后一轮不覆盖前一轮", () => {
    const first = ingestChapterHistory([], {
      chapterIndex: 2, chapterTitle: "药庐", summary: "找到残方", round: 1,
    }, 10);
    const second = ingestChapterHistory(first.events, {
      chapterIndex: 2, chapterTitle: "药庐", summary: "辨认师门印记", round: 2,
    }, 20);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].chapterBeats).toEqual([
      { round: 1, text: "找到残方" },
      { round: 2, text: "辨认师门印记" },
    ]);
    expect(second.events[0].detail).toContain("找到残方");
    expect(second.events[0].detail).toContain("辨认师门印记");
    const replay = ingestChapterHistory(second.events, {
      chapterIndex: 2, chapterTitle: "药庐", summary: "辨认师门印记", round: 2,
    }, 30);
    expect(replay.changed).toBe(false);
  });

  it("章节汇入过滤伏笔状态流水，并保留章号与游戏日", () => {
    const result = ingestChapterHistory([], {
      chapterIndex: 2,
      chapterTitle: "药庐",
      summary: "沈砚在药庐找到残方。",
      keyEvents: ["伏笔回收·善缘：关于苏晚晴", "找到残方"],
      day: 7,
    }, 10);
    expect(result.events[0]).toMatchObject({ chapterIndex: 2, day: 7 });
    expect(result.events[0].detail).toContain("找到残方");
    expect(result.events[0].detail).not.toContain("伏笔回收");
  });
});

describe("剧情推进节奏", () => {
  it("主线停滞且有伏笔时建议推进并关联真实 id，不自动改状态", () => {
    const ledger = emptyLedger();
    const line: SagaStoryline = {
      id: "main1", type: "main", title: "药庐旧案", description: "追查药庐残方", status: "active", order: -1,
      sevenElements: { origin: "残方", process: "查访", result: "" }, events: [], createdRound: 1, updatedRound: 1,
      lastAdvancedChapter: 0,
    };
    ledger.storylines = [line];
    ledger.commitments = [{
      id: "c1", description: "残方上的师门印记", source: "player", priority: "high", status: "pending", ratio: 0,
      closureConditions: [], entityIds: [], statusHistory: [], plantedRound: 1, lineId: "main1",
    }];
    const advice = buildRuleDirectorAdvice(ledger, { round: 8, chapterIndex: 0 });
    expect(advice.pace).toBe("push");
    expect(advice.mainLineId).toBe("main1");
    expect(advice.focusCommitmentIds).toEqual(["c1"]);
    expect(ledger.commitments[0].status).toBe("pending");
  });

  it("跨章后即使本章 round 从 1 重来，也能按最近推进章识别停滞", () => {
    const ledger = emptyLedger();
    ledger.storylines = [{
      id: "main1", type: "main", title: "药庐旧案", description: "", status: "active", order: -1,
      sevenElements: { origin: "", process: "", result: "" }, events: [],
      createdRound: 20, updatedRound: 20, lastAdvancedChapter: 1,
    }];
    const advice = buildRuleDirectorAdvice(ledger, { chapterIndex: 3, round: 1 });
    expect(advice.pace).toBe("push");
    expect(advice.nextMove).toContain("药庐旧案");
  });

  it("旧账没有章位时不把本章轮次误当跨章停滞，建立章位后才判断", () => {
    const ledger = emptyLedger();
    ledger.storylines = [{
      id: "main1", type: "main", title: "药庐旧案", description: "", status: "active", order: -1,
      sevenElements: { origin: "", process: "", result: "" }, events: [],
      createdRound: 1, updatedRound: 2,
    }];
    const advice = buildRuleDirectorAdvice(ledger, { chapterIndex: 2, round: 2 });
    expect(advice.pace).toBe("steady");
  });

  it("因果种子与伏笔同体时，导演拿到的是伏笔账 id，界面才能反查", () => {
    const ledger = emptyLedger();
    ledger.storylines = [{
      id: "main1", type: "main", title: "药庐旧案", description: "", status: "active", order: -1,
      sevenElements: { origin: "", process: "", result: "" }, events: [], createdRound: 1, updatedRound: 7,
    }];
    ledger.commitments = [{
      id: "cm_seed_cs1", linkedSeedId: "cs1", description: "羁绊：关于「苏晚晴」，旧恩",
      source: "causality", priority: "high", status: "pending", ratio: 0,
      closureConditions: [], entityIds: [], statusHistory: [], plantedRound: 1, lineId: "main1",
    }];
    const advice = buildRuleDirectorAdvice(ledger, { round: 8 });
    expect(advice.focusCommitmentIds).toEqual(["cm_seed_cs1"]);
    expect(advice.focusCommitmentIds).not.toContain("cs1");
    expect(advice.nextMove).toContain("药庐旧案");
    expect(ledger.commitments[0].status).toBe("pending");
  });
});
