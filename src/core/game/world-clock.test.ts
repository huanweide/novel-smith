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
  extractNarrativeTimeShift,
  applyNarrativeTimeShift,
  inferOpeningClock,
  resolveOpeningClock,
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

describe("跨章开场时间", () => {
  it("深夜后写天亮醒来 → 次日晨", () => {
    expect(inferOpeningClock("天光从云缝里漏下来时，你醒了。昨夜的血迹已经干了。", { day: 1, period: 3 }))
      .toEqual({ day: 2, period: 0 });
  });

  it("明确写三日后 → 日期推进；普通对话里的明天不改变时间", () => {
    expect(inferOpeningClock("三日后，你来到山脚药庐。", { day: 2, period: 1 }))
      .toEqual({ day: 5, period: 0 });
    expect(inferOpeningClock("她说明天再去药庐，此刻先休息。", { day: 2, period: 1 }))
      .toEqual({ day: 2, period: 1 });
  });

  it("对话里的“改日再战/次日他会来”不跳天", () => {
    const text = "“改日再战。”他收剑退后，“次日我会派人送来解药。”\n你站在原地没有动。";
    expect(inferOpeningClock(text, { day: 2, period: 1 })).toEqual({ day: 2, period: 1 });
  });

  it("只是从下午继续行动，不凭“醒来/天亮”以外的词跳天", () => {
    expect(inferOpeningClock("你沿着山路继续走，风从林间穿过。", { day: 2, period: 1 }))
      .toEqual({ day: 2, period: 1 });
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

describe("正文明确时间跳跃", () => {
  it("识别三年后/三日后与数年，不把一章或年龄当时间跨度", () => {
    expect(extractNarrativeTimeShift("三年后，春草又长满了山门。").years).toBe(3);
    expect(extractNarrativeTimeShift("三年之后，他再次回到这里。").years).toBe(3);
    expect(extractNarrativeTimeShift("三年时间过去，孩子已经长高。").years).toBe(3);
    expect(extractNarrativeTimeShift("百年后，山门依旧。").years).toBe(100);
    expect(extractNarrativeTimeShift("三日后，雪停了。").days).toBe(3);
    expect(extractNarrativeTimeShift("数年过去，孩子已经长高。").vagueYears).toBe(true);
    expect(extractNarrativeTimeShift("第三章里，他十八岁。").years).toBeNull();
  });

  it("排除对话里的未来约定与三年前回忆", () => {
    const dialogue = "“三年后再战，我会在山顶等你。”";
    expect(extractNarrativeTimeShift(dialogue).years).toBeNull();
    expect(extractNarrativeTimeShift("三年前，他曾来过这座城。").years).toBeNull();
    expect(extractNarrativeTimeShift("他在心里说：三年后再说吧。").years).toBeNull();
  });

  it("开章任意日数只结算一次，次日与深夜天亮仍走专用推断", () => {
    expect(resolveOpeningClock("三日后，他醒来。", { day: 1, period: 3 })).toEqual({ day: 4, period: 0 });
    expect(resolveOpeningClock("五日后，他抵达山门。", { day: 1, period: 0 }).day).toBe(6);
    expect(resolveOpeningClock("次日清晨，他醒来。", { day: 1, period: 3 }).day).toBe(2);
    expect(resolveOpeningClock("天光漏下，他醒了，昨夜的火已经熄了。", { day: 1, period: 3 }).day).toBe(2);
  });

  it("明确跨年落到时钟，只增不减；数年不擅自换算天数", () => {
    const shift = extractNarrativeTimeShift("三年后，春风再起。");
    expect(applyNarrativeTimeShift({ day: 10, period: 2 }, shift).day).toBe(1090);
    const vague = extractNarrativeTimeShift("数年过去，山门依旧。");
    expect(applyNarrativeTimeShift({ day: 10, period: 2 }, vague).day).toBe(10);
  });
});
