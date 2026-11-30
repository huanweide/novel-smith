import { describe, it, expect } from "vitest";
import {
  INITIAL_CLOCK,
  PERIOD_NAMES,
  advanceClock,
  clockIndex,
  clockLine,
  cnNumber,
  describeClock,
  describeCost,
  normalizeClock,
} from "./world-clock";

/** 旧实现（page.tsx:1707 原样）：把轮次取模当十二时辰。留在这里做判别测试的对照物。 */
const SHICHEN = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
function legacyShichen(round: number): string {
  return `${SHICHEN[Math.max(0, round) % 12]}时`;
}

describe("世界时钟 · 判别测试（为什么必须换掉 round % 12）", () => {
  it("旧实现：同一轮里花一刻和花两天，显示的时辰一模一样（旧版失败证据）", () => {
    // 玩家都在第 3 轮，一次只是看一眼，一次闭关两天
    expect(legacyShichen(3)).toBe(legacyShichen(3));
    // 旧实现甚至在第 15 轮回到第 3 轮的时辰——时间会倒流
    expect(legacyShichen(15)).toBe(legacyShichen(3));
  });

  it("新实现：同一轮、不同代价，时间真的不一样，且不会倒流", () => {
    const a = advanceClock(INITIAL_CLOCK, 1);
    const b = advanceClock(INITIAL_CLOCK, 8);
    expect(describeClock(a)).not.toBe(describeClock(b));
    expect(clockIndex(b)).toBeGreaterThan(clockIndex(a));
  });
});

describe("advanceClock", () => {
  it("任何行动至少推进一段：站着不动时间也往前", () => {
    expect(advanceClock(INITIAL_CLOCK, 0)).toEqual({ day: 1, period: 1 });
    expect(advanceClock(INITIAL_CLOCK, -5)).toEqual({ day: 1, period: 1 });
  });

  it("四段一日：晨→午→暮→夜→次日晨", () => {
    let c = INITIAL_CLOCK;
    const seen: string[] = [describeClock(c)];
    for (let i = 0; i < 4; i += 1) {
      c = advanceClock(c, 1);
      seen.push(describeClock(c));
    }
    expect(seen).toEqual(["第一日 · 晨", "第一日 · 午", "第一日 · 暮", "第一日 · 夜", "第二日 · 晨"]);
  });

  it("单轮上限两天，不会一跳半年", () => {
    const c = advanceClock(INITIAL_CLOCK, 999);
    expect(clockIndex(c) - clockIndex(INITIAL_CLOCK)).toBe(8);
    expect(describeClock(c)).toBe("第三日 · 晨");
  });

  it("代价是数据不是规则：2 段＝半日，4 段＝一日", () => {
    expect(describeCost(2)).toBe("半日");
    expect(describeCost(4)).toBe("一日");
    expect(describeClock(advanceClock(INITIAL_CLOCK, 2))).toBe("第一日 · 暮");
    expect(describeClock(advanceClock(INITIAL_CLOCK, 4))).toBe("第二日 · 晨");
  });
});

describe("容错与文案", () => {
  it("脏存档不炸：null / 字符串 / 越界都归一到合法值", () => {
    expect(normalizeClock(null)).toEqual(INITIAL_CLOCK);
    expect(normalizeClock("第一日")).toEqual(INITIAL_CLOCK);
    expect(normalizeClock({ day: -3, period: 99 })).toEqual({ day: 1, period: 3 });
    expect(normalizeClock({ day: 2.9, period: 1.8 })).toEqual({ day: 2, period: 1 });
  });

  it("时行必定存在，跨日会点明", () => {
    const line = clockLine(INITIAL_CLOCK, advanceClock(INITIAL_CLOCK, 2), 2);
    expect(line).toContain("时　");
    expect(line).toContain("半日");
    expect(line).toContain("第一日 · 暮");
    expect(clockLine(INITIAL_CLOCK, advanceClock(INITIAL_CLOCK, 4), 4)).toContain("日子往前翻了一页");
  });

  it("中文数字与四段名", () => {
    expect(cnNumber(1)).toBe("一");
    expect(cnNumber(10)).toBe("十");
    expect(cnNumber(23)).toBe("二十三");
    expect(cnNumber(105)).toBe("一百零五");
    expect(PERIOD_NAMES).toHaveLength(4);
  });
});
