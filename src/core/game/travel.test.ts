import { describe, it, expect } from "vitest";
import { buildPlaceTree } from "./place-tree";
import { estimateTravel, travelDirective, FAR_STEPS } from "./travel";

/**
 * 路的远近（2026-11-28）。
 *
 * 用户口径：「不用管距离…前往后可点击再进入」，同时「离得过远，聊天交互通信都不行」。
 * 所以远近只做两件事：给正文一句"这一路多长"，以及判断是不是远行。
 * **绝不拒绝**——远行照去，只是要把路写出来。
 */

const tree = buildPlaceTree([
  "天临城",
  "天临城北宅",
  "天临城北宅的正厅",
  "北门城楼",
  "青州",
  "临江渡",
]);

describe("一步之遥", () => {
  it("同一个地方 = 0，不写路线", () => {
    const e = estimateTravel(tree, "天临城", "天临城");
    expect(e.steps).toBe(0);
    expect(e.far).toBe(false);
    expect(travelDirective(e)).toBe("");
  });

  it("同一层里的两个点：一条街", () => {
    const e = estimateTravel(tree, "天临城北宅", "北门城楼");
    // 两个都还在天临城里（北门城楼字面上不挂在城里，判成根 → 保守算 3）
    expect(e.steps).toBeGreaterThanOrEqual(1);
    expect(e.phrase).toContain("北门城楼");
  });
});

describe("树上的长短", () => {
  it("从城里进自己家的屋子：一重门", () => {
    const e = estimateTravel(tree, "天临城", "天临城北宅");
    expect(e.steps).toBe(1);
    expect(e.far).toBe(false);
  });

  it("从别人的屋子回城里：也是一重门", () => {
    const e = estimateTravel(tree, "天临城北宅的正厅", "天临城");
    expect(e.steps).toBe(2); // 正厅 → 北宅 → 天临城
    expect(e.far).toBe(false);
  });

  it("根与根之间：保守算「要出城」，不许一句话跨过去", () => {
    const e = estimateTravel(tree, "天临城", "青州");
    expect(e.steps).toBeGreaterThanOrEqual(3);
    expect(e.phrase).toMatch(/出城|出远门|大半日/);
  });

  it("跨州是远行，但照样能去", () => {
    // 真实层级靠显式归属（世界书正文 / 玩家指定），字面上「青州」不含「天临城」。
    // 这里用显式父子把用户说的那条链建出来：斗界 › 西域 › 青州 › 天临城
    const t2 = buildPlaceTree(
      ["斗界", "西域", "青州", "天临城", "天临城北宅"],
      { 西域: "斗界", 青州: "西域", 天临城: "青州" },
    );
    const e = estimateTravel(t2, "天临城北宅", "西域");
    expect(e.far).toBe(true);
    expect(e.steps).toBeGreaterThanOrEqual(FAR_STEPS);
    expect(e.phrase).toContain("远门");
    // 远行不是"不许去"，是"路上要写出来"
    const d = travelDirective(e);
    expect(d).toContain("不能一句话就已抵达");
    expect(d).toContain("不得因此把玩家拦在原地");
  });

  it("从城里去属州：算出城，不是上街", () => {
    const t2 = buildPlaceTree(["西域", "青州", "天临城"], { 青州: "西域", 天临城: "青州" });
    const e = estimateTravel(t2, "天临城", "青州");
    expect(e.phrase).toContain("出城");
  });
});

describe("给提示词的硬约束", () => {
  it("近路不必啰嗦", () => {
    const e = estimateTravel(tree, "天临城", "天临城北宅");
    expect(travelDirective(e)).toBe("");
  });

  it("过半个城时要带一句路上见闻", () => {
    const e = estimateTravel(tree, "天临城北宅的正厅", "天临城");
    expect(travelDirective(e)).toContain("带一句路上的见闻");
  });

  it("空名字不产出约束（别把脏数据写成规矩）", () => {
    expect(travelDirective(estimateTravel(tree, "", "天临城"))).toBe("");
  });
});
