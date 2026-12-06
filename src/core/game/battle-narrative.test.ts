import { describe, expect, it } from "vitest";
import { mergeBattleNarrative } from "./battle-narrative";

describe("战录写回正文", () => {
  it("保留触发战斗的原始正文，并追加后续推演", () => {
    const r = mergeBattleNarrative("你握住断匕。", "b1", "周恒出剑。\n灰狼退开。");
    expect(r.narrative.startsWith("你握住断匕。")).toBe(true);
    expect(r.narrative).toContain("【战录·b1】");
    expect(r.narrative).toContain("周恒出剑。");
    expect(r.addedChars).toBeGreaterThan(0);
  });

  it("同一战斗重复同步只保留一个小节，不叠罗汉", () => {
    const once = mergeBattleNarrative("原文", "b1", "第二回合");
    const twice = mergeBattleNarrative(once.narrative, "b1", "第二回合\n第三回合");
    expect(twice.narrative.match(/【战录·b1】/g)).toHaveLength(1);
    expect(twice.narrative).toContain("第三回合");
    expect(twice.narrative).not.toContain("第二回合\n\n【战录");
  });

  it("不同战斗的战录互不覆盖", () => {
    const a = mergeBattleNarrative("原文", "b1", "第一场");
    const b = mergeBattleNarrative(a.narrative, "b2", "第二场");
    expect(b.narrative).toContain("【战录·b1】");
    expect(b.narrative).toContain("【战录·b2】");
  });
});
