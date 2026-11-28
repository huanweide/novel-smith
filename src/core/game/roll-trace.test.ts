import { describe, expect, it } from "vitest";
import { composeRollTrace } from "./roll-trace";

describe("判定过程日志 · 逐条依据后才出结论", () => {
  it("理由一条条列出，末帧才是成败", () => {
    const t = composeRollTrace({
      d100: 32, successRate: 55, label: "成功",
      reasons: ["自身剑术 405", "对方筋力 81", "对方准备反击 -10", "地形有利 +8"],
    });
    expect(t.lines).toHaveLength(5); // 4 条依据 + 1 条结论
    expect(t.lines[0].text).toBe("自身剑术 405");
    expect(t.lines.at(-1)?.stage).toBe("verdict");
    expect(t.lines.at(-1)?.text).toContain("d100 = 32");
    expect(t.lines.at(-1)?.text).toContain("成功率 55%");
  });

  it("理由按自身/对方/情境归类，归不进的落情境不丢", () => {
    const t = composeRollTrace({
      d100: 90, successRate: 40, label: "失败",
      reasons: ["自身体力不足 -15", "对手警觉 +12", "夜色掩护 +5", "说不清的变数"],
    });
    expect(t.lines.find((l) => l.text.includes("体力不足"))?.stage).toBe("self");
    expect(t.lines.find((l) => l.text.includes("警觉"))?.stage).toBe("target");
    expect(t.lines.find((l) => l.text.includes("夜色"))?.stage).toBe("situation");
    expect(t.lines.find((l) => l.text.includes("说不清"))?.stage).toBe("situation");
  });

  it("没有理由也有一条结论，不空", () => {
    const t = composeRollTrace({ d100: 50, successRate: 50, label: "勉强成功" });
    expect(t.lines).toHaveLength(1);
    expect(t.lines[0].stage).toBe("verdict");
    expect(t.verdict).toContain("50 / 50%");
  });

  it("只展示不判定：结论沿用传入 label，不自己算成败", () => {
    const t = composeRollTrace({ d100: 5, successRate: 1, label: "大失败" });
    expect(t.label).toBe("大失败");
    expect(t.verdict).toContain("大失败");
    // d100=5 > rate=1 上色为减，但 label 仍是引擎给的
    expect(t.lines[0].tone).toBe("minus");
  });
});
