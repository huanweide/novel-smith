import { describe, it, expect } from "vitest";
import {
  buildGroundIndex,
  buildShrinkPrompt,
  groundClaim,
  groundEntries,
  judgeEntry,
  mergeShrunk,
  quotedNames,
  stripMetaTalk,
  tokensOf,
} from "./grounding";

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

/**
 * 弱依据自审收窄（2026-12-03）。
 * 产品前提：没有人工审核、用户只当读者 —— 所以 weak 不能「标出来等作者看」，
 * 只能让 AI 带着判据诊断做一次减法。这里钉的是「收窄不许变成扩写」。
 */
describe("弱依据自审 —— 收窄不是扩写", () => {
  const base = [
    { title: "铁砧巷", content: "城西的巷子，巷口挂着三盏油灯，镇水司每月初一在此设卡收税，船帮的人从不进巷。" },
    { title: "灰江", content: "从巷尾流过的江，夜里能听见船帮的号子。" },
  ];

  it("同标题且写短了，替换并记 shrunk", () => {
    const r = mergeShrunk(base, [{ title: "铁砧巷", content: "城西的巷子，巷口挂着三盏油灯，镇水司在此设卡收税。" }]);
    expect(r.rewritten).toBe(1);
    expect(r.shrunk).toBe(1);
    expect(r.merged[0]!.content).not.toContain("船帮的人从不进巷");
  });

  it("新条目一律拒收（这是收窄，不是又一轮抽取）", () => {
    const r = mergeShrunk(base, [{ title: "听雨楼", content: "城中最高的酒楼，船帮在此议事。" }]);
    expect(r.rejected).toBe(1);
    expect(r.merged).toHaveLength(2);
  });

  it("借重写之名扩写（超原长 1.2 倍）拒收", () => {
    const long = `${base[1]!.content}另外它每年秋天会涨一次水，淹没两岸的田，船帮因此和镇水司结了仇，这事持续了很多年。`;
    const r = mergeShrunk(base, [{ title: "灰江", content: long }]);
    expect(r.rejected).toBe(1);
    expect(r.merged[1]!.content).toBe(base[1]!.content);
  });

  it("收窄成空（短于 20 字）拒收——删空该走剔除，不是收窄", () => {
    const r = mergeShrunk(base, [{ title: "灰江", content: "一条江。" }]);
    expect(r.rejected).toBe(1);
  });

  it("原样返回算「没改」，不算改过（真机：模型对编的数字改不动就原样交回）", () => {
    const r = mergeShrunk(base, [{ title: "铁砧巷", content: base[0]!.content }]);
    expect(r.unchanged).toBe(1);
    expect(r.rewritten).toBe(0);
  });

  it("元话语剥掉：模型爱在正文里交代「没有其他关于…的记载」", () => {
    const r = mergeShrunk(base, [
      {
        title: "铁砧巷",
        content: "城西的巷子，巷口挂着三盏油灯。没有其他关于户数、纳铁或夜禁的记载。",
      },
    ]);
    expect(r.merged[0]!.content).not.toContain("记载");
    expect(r.merged[0]!.content).toContain("三盏油灯");
  });

  it("提示词要求做减法、标题不许改、不许为好看而补", () => {
    const p = buildShrinkPrompt({
      weak: [{ title: "铁砧巷", content: "城西的巷子，镇水司在此设卡。", why: "内容是归纳改写（原文覆盖 30%）" }],
      evidence: "【第1章】铁砧巷在城西。",
    });
    expect(p).toContain("做减法");
    expect(p).toContain("标题一个字都不许改");
    expect(p).toContain("不要为了写得好看而补原文没有的内容");
    expect(p).toContain("问题：内容是归纳改写");
    expect(p).toContain("读者会看到");
  });

  it("元话语清洗不许误删正文里的「没有」（那是内容不是交代）", () => {
    const body = "赵屠没有接话。沈砚也没有抬头。";
    expect(stripMetaTalk(body)).toBe(body);
  });

  it("元话语清洗剥「原文里只写了…」「无从得知」", () => {
    expect(stripMetaTalk("镇水司在此设卡。原文里只写了这一件事。")).toBe("镇水司在此设卡。");
    expect(stripMetaTalk("铁砧巷在城西。其余无从得知。")).toBe("铁砧巷在城西。");
  });

  it("县志/人物交代是正文，不是模型在汇报缺什么（防误删）", () => {
    const body = "县志没有记载这场大水的来路。沈砚没有交代黑铁令是谁给的。";
    expect(stripMetaTalk(body)).toBe(body);
  });
});
