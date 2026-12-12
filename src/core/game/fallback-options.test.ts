import { describe, expect, it } from "vitest";
import { buildFallbackOptions, buildPostBattleOptions } from "./fallback-options";

describe("场景化兜底选项", () => {
  it("优先使用正文里出现的人物、地点和物品，而不是万能探索", () => {
    const opts = buildFallbackOptions({
      narrative: "灰狼在溪边停下，周恒的声音从远处传来。你握紧断匕。",
      entities: [
        { name: "灰狼", type: "character" },
        { name: "周恒", type: "character" },
        { name: "断匕", type: "item" },
      ],
      place: "溪涧",
    });
    expect(opts.length).toBeGreaterThanOrEqual(2);
    expect(opts.some(o => o.text.includes("灰狼"))).toBe(true);
    expect(opts.some(o => o.text.includes("溪涧"))).toBe(true);
    expect(opts.some(o => /继续向前探索|与身边的人交谈/.test(o.text))).toBe(false);
  });

  it("没有实体时仍给可用的通用选项", () => {
    const opts = buildFallbackOptions({ narrative: "四周一片漆黑。", entities: [] });
    expect(opts.length).toBeGreaterThanOrEqual(2);
    expect(opts.every(o => o.text.length > 4)).toBe(true);
  });
});

describe("战后选项", () => {
  it("左方获胜后不再让玩家继续已经结束的攻击", () => {
    const opts = buildPostBattleOptions({ left: ["沈砚"], right: ["周恒"], outcome: "left" });
    expect(opts).toHaveLength(4);
    expect(opts[0].text).toContain("周恒");
    expect(opts.join("")).not.toMatch(/抢先出手|接他三招|继续攻击/);
  });

  it("右方优势与言和给不同的善后行动", () => {
    const lose = buildPostBattleOptions({ left: ["沈砚"], right: ["周恒"], outcome: "right" });
    const draw = buildPostBattleOptions({ left: ["沈砚"], right: ["周恒"], outcome: "draw" });
    expect(lose[0].text).toContain("观察周恒");
    expect(draw[0].text).toContain("把话说明");
  });
});
