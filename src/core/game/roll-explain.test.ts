import { describe, expect, it } from "vitest";
import { explainRoll, rollZones } from "./roll-explain";

describe("explainRoll —— 让玩家看懂这一掷", () => {
  it("17 ≤ 55% 且余量充足 → 顺利成功", () => {
    const s = explainRoll(17, 55, "成功");
    expect(s).toContain("掷出 17");
    expect(s).toContain("55%");
    expect(s).toContain("38 点余量");
    expect(s).toContain("成功");
  });

  it("压线 8 点以内 → 勉强成功，要付代价", () => {
    const s = explainRoll(48, 55, "勉强成功");
    expect(s).toContain("7 点");
    expect(s).toContain("压线");
    expect(s).toContain("代价");
  });

  it("失败：掷出大于目标", () => {
    const s = explainRoll(63, 55, "失败");
    expect(s).toContain("63");
    expect(s).toContain("大于目标");
    expect(s).toContain("挡了回来");
  });

  it("大成功：1-10 天幸区，与成功率无关", () => {
    const s = explainRoll(7, 5, "大成功");
    expect(s).toContain("1–10");
    expect(s).toContain("大成功");
  });

  it("大失败：96 以上且超出 40 点", () => {
    const s = explainRoll(98, 55, "大失败");
    expect(s).toContain("43 点");
    expect(s).toContain("大失败");
  });

  it("判定尺：天幸区固定 1-10，成功区到成功率", () => {
    expect(rollZones(55)).toEqual({ luckyEnd: 10, passEnd: 55 });
    expect(rollZones(120)).toEqual({ luckyEnd: 10, passEnd: 99 });
    expect(rollZones(0)).toEqual({ luckyEnd: 10, passEnd: 1 });
  });
});
