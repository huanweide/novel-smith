import { describe, expect, it } from "vitest";
import { applyOpeningPlan, extractOpeningPlan } from "./opening-seeds";
import { emptyLedger } from "./narrative/ledger";
import type { SagaStoryline } from "./narrative/types";

const OUTLINE = "沈砚在雨夜进入药庐，处理伤势并弄清残方来历。周捕头随后带来城西失踪案的消息。主线：残方与天门旧约；可自由选择先救人、问线索或调查矿道。";

describe("开局规划导入", () => {
  it("只提取明确主线与未解事项，不把玩法选择当伏笔", () => {
    const plan = extractOpeningPlan(OUTLINE);
    expect(plan.mainTitle).toBe("残方与天门旧约");
    expect(plan.mysteries.join("\n")).not.toContain("失踪案");
    expect(plan.mysteries.join("\n")).not.toContain("自由选择先救人");
  });

  it("首次建账并归到主线，重复执行不复制", () => {
    const first = applyOpeningPlan(emptyLedger(), OUTLINE, { round: 1, chapterIndex: 0 });
    expect(first.addedLines).toBe(1);
    expect(first.addedCommitments).toBe(0);
    expect(first.ledger.storylines[0]).toMatchObject({ type: "main", title: "残方与天门旧约" });
    const withMystery = applyOpeningPlan(first.ledger, `${OUTLINE} 未解悬念：另一半残方在谁手里。`);
    expect(withMystery.addedCommitments).toBe(1);
    expect(withMystery.ledger.commitments.every((c) => c.lineId === "sl_opening_main")).toBe(true);
    const second = applyOpeningPlan(first.ledger, OUTLINE, { round: 1, chapterIndex: 0 });
    expect(second.addedLines).toBe(0);
    expect(second.addedCommitments).toBe(0);
    expect(second.ledger.storylines).toHaveLength(1);
    expect(second.ledger.commitments).toHaveLength(first.ledger.commitments.length);
  });

  it("空的泛化主线可被明确章纲命名，不另建重复主线", () => {
    const initial = applyOpeningPlan(emptyLedger(), "主线：残方与天门旧约", { chapterIndex: 2 });
    const withGeneric = {
      ...initial.ledger,
      storylines: [{
        ...initial.ledger.storylines[0],
        id: "sl_auto_main", title: "眼前这条路", events: [], origin: "auto" as const,
      }],
    };
    const result = applyOpeningPlan(withGeneric, "主线：残方与天门旧约", { chapterIndex: 2 });
    expect(result.ledger.storylines).toHaveLength(1);
    expect(result.ledger.storylines[0]).toMatchObject({ id: "sl_auto_main", title: "残方与天门旧约" });
  });

  it("后续章的新悬念不与第一章同号编号冲突，重复章纲仍按内容去重", () => {
    const first = applyOpeningPlan(emptyLedger(), "未解悬念：另一半残方在谁手里", { chapterIndex: 0 });
    expect(first.ledger.commitments.map((c) => c.id)).toEqual(["cm_opening_1"]);
    const second = applyOpeningPlan(first.ledger, "未解悬念：失踪孩子被带往何处", { chapterIndex: 1 });
    expect(second.addedCommitments).toBe(1);
    expect(second.ledger.commitments.map((c) => c.id)).toEqual(["cm_opening_1", "cm_opening_c2_1"]);
    const replay = applyOpeningPlan(second.ledger, "未解悬念：失踪孩子被带往何处", { chapterIndex: 1 });
    expect(replay.addedCommitments).toBe(0);
    expect(replay.ledger.commitments).toHaveLength(2);
  });

  it("同前缀但不同问题不互相吞掉，序号撞车也不跳过新悬念", () => {
    const first = applyOpeningPlan(emptyLedger(), "未解悬念：另一半残方在谁手里", { chapterIndex: 0 });
    const second = applyOpeningPlan(first.ledger, "未解悬念：另一半残方为何会发光", { chapterIndex: 0 });
    expect(second.addedCommitments).toBe(1);
    expect(second.ledger.commitments).toHaveLength(2);
    const swapped = applyOpeningPlan(second.ledger, "未解悬念：失踪孩子被带往何处", { chapterIndex: 0 });
    expect(swapped.addedCommitments).toBe(1);
    expect(swapped.ledger.commitments.some((c) => c.description.includes("失踪孩子"))).toBe(true);
    expect(new Set(swapped.ledger.commitments.map((c) => c.id)).size).toBe(3);
  });

  it("玩家手改过的默认主线描述不被章纲覆盖", () => {
    const initial = applyOpeningPlan(emptyLedger(), "主线：残方与天门旧约", { chapterIndex: 0 });
    const customized: SagaStoryline = {
      ...initial.ledger.storylines[0],
      id: "sl_auto_main",
      title: "眼前这条路",
      origin: "auto",
      description: "玩家亲手写下的真正方向",
      events: [],
    };
    const result = applyOpeningPlan({ ...initial.ledger, storylines: [customized] }, "主线：残方与天门旧约", { chapterIndex: 0 });
    expect(result.ledger.storylines[0]).toMatchObject({
      title: "残方与天门旧约",
      description: "玩家亲手写下的真正方向",
    });
  });

  it("没有明确规划时不凭空造主线或伏笔", () => {
    const result = applyOpeningPlan(emptyLedger(), "夜色很深，风雨交加，人物来到城中。");
    expect(result.addedLines).toBe(0);
    expect(result.addedCommitments).toBe(0);
  });
});
