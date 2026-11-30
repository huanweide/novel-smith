import { describe, expect, it } from "vitest";
import { buildAttributeLayers } from "./attribute-layers";

describe("五层属性 · 按影响什么决策分层，不造数值", () => {
  it("固定五层，哪怕档案全空也都在", () => {
    const layers = buildAttributeLayers({});
    expect(layers.map((l) => l.key)).toEqual(["survival", "agency", "craft", "resource", "stance"]);
    for (const l of layers) expect(l.empty).toBeTruthy();
  });

  it("每层回答'影响什么决策'——这是分层的唯一依据", () => {
    const layers = buildAttributeLayers({});
    expect(layers.find((l) => l.key === "survival")?.affects).toContain("硬拼");
    expect(layers.find((l) => l.key === "stance")?.affects).toContain("愿不愿意");
    for (const l of layers) expect(l.affects.length).toBeGreaterThan(6);
  });

  it("关键数值带可感知阈值：体力见底明说吃亏", () => {
    const layers = buildAttributeLayers({ status: { hp: 15, spirit: 15 } });
    const hp = layers[0].lines.find((l) => l.label === "体力")!;
    const sp = layers[0].lines.find((l) => l.label === "精神")!;
    expect(hp.warning).toContain("吃亏");
    expect(sp.warning).toContain("慢半拍");
  });

  it("数值健康时不刷屏，不给告警", () => {
    const layers = buildAttributeLayers({ status: { hp: 80, spirit: 90 } });
    expect(layers[0].lines.every((l) => !l.warning)).toBe(true);
  });

  it("只认档案真写了的移动本领，不凭空补能力", () => {
    const withSkill = buildAttributeLayers({ abilities: ["轻功：踏雪无痕", "炼丹"] });
    expect(withSkill.find((l) => l.key === "agency")?.lines.some((x) => x.label === "身法")).toBe(true);
    expect(withSkill.find((l) => l.key === "craft")?.lines).toHaveLength(2);
    const without = buildAttributeLayers({ abilities: ["炼丹"] });
    expect(without.find((l) => l.key === "agency")?.lines).toHaveLength(0);
  });

  it("立场层收拢性情、三行人格锚、玩家定义——都不新增字段", () => {
    const layers = buildAttributeLayers({
      personality: "执拗", core: { want: "找到师父", fear: "被人骗", toward: "半信半疑" },
      relationNote: "过命的交情",
    });
    const texts = layers.find((l) => l.key === "stance")!.lines.map((l) => l.value).join("|");
    expect(texts).toContain("执拗");
    expect(texts).toContain("找到师父");
    expect(texts).toContain("过命的交情");
  });
});
