import { describe, it, expect } from "vitest";
import { buildConsequenceLines, consequenceToRows, worldNowText, type WorldTickInput } from "./world-tick";
import { INITIAL_CLOCK, advanceClock } from "./world-clock";
import { EMPTY_PLACES, travelTo } from "./place-ledger";

function base(over: Partial<WorldTickInput> = {}): WorldTickInput {
  return {
    prevClock: INITIAL_CLOCK,
    nextClock: advanceClock(INITIAL_CLOCK, 1),
    periods: 1,
    prevPlaces: EMPTY_PLACES,
    nextPlaces: EMPTY_PLACES,
    round: 2,
    ...over,
  };
}

describe("后果三行 · 不凑、不编、不隐藏", () => {
  it("纯观察：你/世 两行都空，时行必须在（时间不因你没做事而停）", () => {
    const l = buildConsequenceLines(base());
    expect(l.you).toEqual([]);
    expect(l.world).toEqual([]);
    expect(l.time).toContain("时　");
    expect(consequenceToRows(l)).toEqual([{ key: "时", text: l.time }]);
  });

  it("物品变动进「你」行，人话不带字段名", () => {
    const l = buildConsequenceLines(base({
      itemChanges: [
        { operation: "gain", name: "半块饼", quantity: 1 },
        { operation: "consume", name: "干粮", quantity: 2 },
        { operation: "transfer", name: "旧刀", to: "陈伯" },
      ],
    }));
    expect(l.you.join("|")).toContain("「半块饼」进了背包");
    expect(l.you.join("|")).toContain("「干粮」少了 2 件");
    expect(l.you.join("|")).toContain("「旧刀」到了陈伯手里");
  });

  it("玩家确定性用掉的东西只记一笔，不与模型 CI| 重复", () => {
    const l = buildConsequenceLines(base({
      usedItemNames: ["干粮"],
      itemChanges: [{ operation: "consume", name: "干粮", quantity: 1 }],
    }));
    expect(l.you.filter((x) => x.includes("干粮"))).toHaveLength(1);
  });

  it("尝试律回执仍上屏，但收进「你」行", () => {
    const l = buildConsequenceLines(base({ attempt: { outcome: "undecided", label: "本轮未落定", note: "手还悬在半空" } }));
    expect(l.you[0]).toContain("本轮未落定");
    expect(l.you[0]).toContain("手还悬在半空");
  });

  it("「世」行只从结构化差异来：没有种子/移动/转手/别处的人，就一行都不写", () => {
    const l = buildConsequenceLines(base({ itemChanges: [{ operation: "gain", name: "半块饼" }] }));
    expect(l.world).toEqual([]);
  });

  it("不编剧情：不许出现「米价」「师父带人进山」这类没有状态依据的句子", () => {
    const l = buildConsequenceLines(base({
      round: 4,
      seeds: [{ description: "欠陈伯一次人情", plantedRound: 1 }],
      travel: { from: "东市", to: "鬼市", isNew: true, moved: true },
    }));
    const text = l.world.join("|");
    expect(text).not.toContain("米价");
    expect(text).not.toContain("关门");
    expect(text).not.toContain("要半天");
    expect(text).toContain("「鬼市」头一回被记进可去的地方");
    expect(text).toContain("「欠陈伯一次人情」还悬着");
  });

  it("世界不围着你转：档案里在别处的人如实显示", () => {
    const l = buildConsequenceLines(base({
      nextPlaces: travelTo(EMPTY_PLACES, "鬼市", 2).next,
      elsewhere: [{ name: "陈伯", place: "东市" }, { name: "苏绾", place: "鬼市" }],
    }));
    expect(l.world.join("|")).toContain("陈伯仍在「东市」");
    expect(l.world.join("|")).not.toContain("苏绾仍在");
  });

  it("因果本轮兑现写「回响」，不写悬着", () => {
    const l = buildConsequenceLines(base({
      seeds: [{ description: "三年前的旧约", plantedRound: 1, triggered: true, triggeredRound: 2 }],
    }));
    expect(l.world[0]).toContain("有了回响");
  });

  it("行有上限：你 4 条、世 3 条，且去重", () => {
    const l = buildConsequenceLines(base({
      itemChanges: Array.from({ length: 12 }, (_, i) => ({ operation: "gain", name: `物${i}` })),
      seeds: Array.from({ length: 10 }, (_, i) => ({ description: `旧事${i}`, plantedRound: 1 })),
    }));
    expect(l.you.length).toBeLessThanOrEqual(4);
    expect(l.world.length).toBeLessThanOrEqual(3);
    expect(new Set(l.you).size).toBe(l.you.length);
  });

  it("同一份输入两次结果完全一致（可核对、可回放）", () => {
    const input = base({
      itemChanges: [{ operation: "discard", name: "破布" }],
      travel: { from: "", to: "东市", isNew: true, moved: true },
    });
    expect(buildConsequenceLines(input)).toEqual(buildConsequenceLines(input));
  });

  it("渲染行顺序固定为 你 → 世 → 时", () => {
    const rows = consequenceToRows(buildConsequenceLines(base({
      itemChanges: [{ operation: "gain", name: "铜钱" }],
      seeds: [{ description: "旧约", plantedRound: 1 }],
      round: 4,
    })));
    expect(rows.map((r) => r.key)).toEqual(["你", "世", "时"]);
  });

  it("worldNowText 给提示词用，不含黑话", () => {
    expect(worldNowText(INITIAL_CLOCK, travelTo(EMPTY_PLACES, "鬼市", 1).next)).toContain("第一日 · 晨｜鬼市");
  });
});
