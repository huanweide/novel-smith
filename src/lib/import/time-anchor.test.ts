import { describe, it, expect } from "vitest";
import { findRelativeTimes, unanchoredTimes, TIME_ANCHOR_RULE } from "./time-anchor";

describe("时间锚点 —— 相对时间必须挂在事件上", () => {
  it("挂在具体事件上的算锚定", () => {
    const [t] = findRelativeTimes("三年前灰江发大水，沈砚一个人撑住了半座桥。");
    expect(t?.phrase).toBe("三年前");
    expect(t?.anchored).toBe(true);
    expect(t?.why).toContain("大水");
  });

  it("光秃秃的「三年前的一场变故」算漂浮（起点是什么？定位不了）", () => {
    const list = unanchoredTimes("三年前的一场变故让他不再打铁。");
    expect(list).toHaveLength(1);
    expect(list[0]!.phrase).toBe("三年前");
    expect(list[0]!.why).toContain("没说");
  });

  it("同句有动作也算锚（三日后，司吏带人走了）", () => {
    const [t] = findRelativeTimes("三日后，司吏带人走了。");
    expect(t?.anchored).toBe(true);
  });

  it("独立成句的「半月后」算漂浮", () => {
    expect(unanchoredTimes("半月后。")).toHaveLength(1);
  });

  it("近指不算（次日/当夜/第二天语境必然在当场，抓了只是噪音）", () => {
    expect(findRelativeTimes("次日一早，沈砚把炉子熄了。")).toHaveLength(0);
    expect(findRelativeTimes("当夜下起了雨。")).toHaveLength(0);
  });

  it("一句话里两个相对时间各算一条", () => {
    const list = findRelativeTimes("三年前他离开，数日后灰江发大水。");
    expect(list.map((t) => t.phrase)).toEqual(["三年前", "数日后"]);
  });

  it("提示词铁律给的是正反例，不是「换算成绝对日期」", () => {
    expect(TIME_ANCHOR_RULE).toContain("参照事件");
    expect(TIME_ANCHOR_RULE).toContain("三年前灰江发大水");
    expect(TIME_ANCHOR_RULE).not.toContain("绝对日期");
  });

  it("空输入不炸", () => {
    expect(findRelativeTimes("")).toEqual([]);
    expect(unanchoredTimes("沈砚在铁砧巷打铁。")).toEqual([]);
  });
});
