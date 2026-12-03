import { describe, it, expect } from "vitest";
import { buildGroundIndex, groundClaim, groundEntries, judgeEntry, quotedNames, tokensOf } from "./grounding";

/** 一段市井题材原文（真实导入里最常见的形态：名字散落在叙述句里） */
const source = `
铁砧巷在城西，巷口挂着三盏油灯。镇水司的人每月初一在此设卡收税，船帮的人从不进巷。
赵屠的铺子在巷子深处，门口摆着一张缺角的案板。灰江从巷尾流过，夜里能听见船帮的号子。
老黄缩在船尾，说自己在这儿三年了。漕运的规矩是船不进巷，货要人抬。
`;

const idx = buildGroundIndex(source);

describe("接地回核 —— 抽取结果对回原文", () => {
  it("有原文依据的条目判 grounded", () => {
    const g = judgeEntry(
      {
        title: "铁砧巷",
        keys: ["铁砧巷", "城西"],
        content: "城西的巷子，巷口挂着三盏油灯，镇水司每月初一在此设卡收税。",
      },
      idx,
    );
    expect(g.titleHit).toBe(true);
    expect(g.verdict).toBe("grounded");
    expect(g.claim.longest).toBeGreaterThanOrEqual(6);
  });

  it("标题在原文根本不存在的，判 fabricated（编的名字等于埋死条目）", () => {
    const g = judgeEntry(
      { title: "听雨楼", keys: ["听雨楼"], content: "城中最高的酒楼，船帮与镇水司都在此议事。" },
      idx,
    );
    expect(g.titleHit).toBe(false);
    expect(g.verdict).toBe("fabricated");
    expect(g.why).toContain("听雨楼");
  });

  it("标题对得上但内容是编的关系，判 fabricated（有名字不等于有关系）", () => {
    const g = judgeEntry(
      { title: "镇水司", keys: ["镇水司"], content: "掌管漕运的衙门，与船帮分庭抗礼，掌印官姓周，手下有三百水勇。" },
      idx,
    );
    expect(g.titleHit).toBe(true);
    expect(g.verdict).toBe("fabricated");
    expect(g.why).toContain("几乎没有依据");
  });

  it("内容是归纳改写（不是原句但同样的事），判 weak 而不是丢掉", () => {
    const g = judgeEntry(
      {
        title: "铁砧巷",
        keys: ["铁砧巷"],
        content: "城西的巷子，巷口挂灯，镇水司设卡收税，船帮不进来。",
      },
      idx,
    );
    expect(g.verdict === "weak" || g.verdict === "grounded").toBe(true);
  });

  it("keys 全是编的：不丢条目，把 key 换成标题（否则注入永不触发）", () => {
    const report = groundEntries(
      [
        {
          title: "铁砧巷",
          keys: ["水司衙门", "税卡"],
          content: "城西的巷子，巷口挂着三盏油灯，镇水司每月初一在此设卡收税。",
        },
      ],
      idx,
    );
    expect(report.kept).toHaveLength(1);
    expect(report.kept[0]!.keys).toEqual(["铁砧巷"]);
    expect(report.keyFixed).toBe(1);
  });

  it("批量核把编造的剔出来并给理由", () => {
    const report = groundEntries(
      [
        { title: "铁砧巷", keys: ["铁砧巷"], content: "城西的巷子，巷口挂着三盏油灯。" },
        { title: "听雨楼", keys: ["听雨楼"], content: "城中最高的酒楼。" },
      ],
      idx,
    );
    expect(report.kept.map((e) => e.title)).toEqual(["铁砧巷"]);
    expect(report.dropped).toHaveLength(1);
    expect(report.dropped[0]!.why).toContain("找不到");
  });
});

describe("接地回核 —— 比对单元的边界", () => {
  it("虚词二字组不算证据（否则任何中文都能凑够覆盖率）", () => {
    // 原文里有「镇水司的**人**」「船帮的**人**」——「的人」是真实命中的高频虚词组
    const r = groundClaim("的人的人了的人", idx);
    expect(r.coverage).toBeGreaterThan(0.3); // 全量覆盖率被虚词抬起来了
    expect(r.informative).toBeLessThan(r.coverage); // 剔虚词后掉下去——判定只看这一档
  });

  it("完全无关的话覆盖率为 0", () => {
    const r = groundClaim("银河联邦第七舰队的旗舰在仙女座星云集结待命", idx);
    expect(r.informative).toBe(0);
    expect(r.longest).toBe(0);
  });

  it("书名号与引号里的专名能抓出来", () => {
    expect(quotedNames("参见《铁砧巷志》与「船帮号子」两处")).toEqual(["铁砧巷志", "船帮号子"]);
  });

  it("切词不产生单字单元（单字在中文里几乎必中，等于放弃判据）", () => {
    expect(tokensOf("巷").length).toBe(0);
    expect(tokensOf("铁砧巷")).toEqual(["铁砧", "砧巷"]);
  });

  it("空输入不炸", () => {
    expect(judgeEntry({ title: "", keys: [], content: "" }, idx).verdict).toBe("fabricated");
    expect(groundEntries([], idx)).toEqual({ kept: [], weak: [], dropped: [], keyFixed: 0 });
  });
});
