import { describe, expect, it } from "vitest";
import { combatConstraint, parseRealm } from "./combat";

describe("parseRealm：只认顺序没争议的境界词", () => {
  it("大境界 + 层数分得开", () => {
    expect(parseRealm("后天三重")).toMatchObject({ rank: 2, level: 3 });
    expect(parseRealm("练气十二层")).toMatchObject({ rank: 4, level: 12 });
    expect(parseRealm("金丹后期")).toMatchObject({ rank: 6 });
  });

  it("炼气/練氣是练气的常见异写，不能因用字不同放弃约束", () => {
    expect(parseRealm("炼气三层")).toMatchObject({ rank: 4, level: 3 });
    expect(parseRealm("練氣七層")).toMatchObject({ rank: 4 });
    expect(combatConstraint({ mine: "炼气三层", theirs: "筑基初期" })?.band).toBe("edge");
    expect(combatConstraint({ mine: "炼气三层", theirs: "金丹一层" })?.band).toBe("crush");
  });

  it("巅峰/圆满是标记，不改境界序号", () => {
    expect(parseRealm("筑基巅峰").peak).toBe(true);
  });

  it("作者自造境界认不出 → rank null（不许瞎排）", () => {
    expect(parseRealm("域界巅峰").rank).toBe(null);
    expect(parseRealm("").rank).toBe(null);
    expect(parseRealm(undefined).rank).toBe(null);
  });
});

describe("combatConstraint：悬殊要写成悬殊", () => {
  it("差两个大境界 → crush，且指明是谁被压制", () => {
    const c = combatConstraint({ mine: "练气三层", theirs: "金丹一层" });
    expect(c?.band).toBe("crush");
    expect(c?.line).toContain("被压制");
    expect(c?.line).toContain("不许写平手");
  });

  it("反过来是我占上风，措辞换成他撑不住", () => {
    const c = combatConstraint({ mine: "元婴一层", theirs: "练气九层" });
    expect(c?.band).toBe("crush");
    expect(c?.line).toContain("他差你很远");
    expect(c?.line).toContain("别写成屠杀");
  });

  it("同境界差五层也是 crush（别让模型写成五五开）", () => {
    const c = combatConstraint({ mine: "筑基二层", theirs: "筑基八层" });
    expect(c?.band).toBe("crush");
  });

  it("差一档 → edge：能撑，但赢要靠旁的东西", () => {
    const c = combatConstraint({ mine: "筑基九层", theirs: "金丹一层" });
    expect(c?.band).toBe("edge");
    expect(c?.line).toContain("地利");
  });

  it("同境界差三层 → edge；差一两层 → even", () => {
    expect(combatConstraint({ mine: "筑基三层", theirs: "筑基六层" })?.band).toBe("edge");
    expect(combatConstraint({ mine: "筑基三层", theirs: "筑基五层" })?.band).toBe("even");
  });

  it("判不出就不约束（作者自造境界不能拿错表锁死叙事）", () => {
    expect(combatConstraint({ mine: "域界巅峰", theirs: "凡境" })).toBe(null);
    expect(combatConstraint({ mine: "练气三层", theirs: "域界巅峰" })).toBe(null);
    expect(combatConstraint({})).toBe(null);
  });

  it("势均力敌时给的是要求，不是结论", () => {
    const c = combatConstraint({ mine: "金丹三层", theirs: "金丹三层" });
    expect(c?.band).toBe("even");
    expect(c?.line).toContain("没有注定");
  });
});
