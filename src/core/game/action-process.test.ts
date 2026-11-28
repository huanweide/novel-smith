import { describe, expect, it } from "vitest";
import {
  buildExpandPrompt, DETAIL_PROCESS_DEFAULT, parseExpandedProcess, summarizeOutcome,
} from "./action-process";

describe("NPC 主动行动 · 结果与展开分层", () => {
  const outcome = { actor: "A", target: "B", verb: "送礼", result: "B 收下一束花", reason: "他记着上回的救命之恩", round: 7 };

  it("默认不推演：开关默认关", () => {
    expect(DETAIL_PROCESS_DEFAULT).toBe(false);
  });

  it("结果摘要是有逻辑的状态变更，带动机", () => {
    const s = summarizeOutcome(outcome);
    expect(s).toContain("A向B送礼");
    expect(s).toContain("B 收下一束花");
    expect(s).toContain("救命之恩");
  });

  it("展开提示词强调复现已发生，五段齐全，不重新判成败", () => {
    const p = buildExpandPrompt({ outcome, present: ["C"], briefs: ["A：药师"], synopsis: "市井武侠" });
    expect(p).toContain("已经发生");
    expect(p).toContain("不许改");
    expect(p).toContain("B 收下一束花");
    expect(p).toContain("在场的人");
    expect(p).toContain("市井武侠");
    for (const key of ["起因", "怎么开口", "对方怎么应", "局面怎么变", "各人记下什么"]) expect(p).toContain(key);
  });

  it("展开解析宽容：带序号也能切段，太短返回 null 不编造", () => {
    const r = parseExpandedProcess("1. 他记着恩情。\n2. 他递过花去。\n3. 她接了。");
    expect(r?.stages).toHaveLength(3);
    expect(r?.stages[0]).not.toContain("1.");
    expect(parseExpandedProcess("太短")).toBeNull();
  });
});
