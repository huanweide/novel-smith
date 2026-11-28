import { describe, it, expect } from "vitest";
import { groupAddresses, dedupeRoster, isMalformedAddress } from "./semantic-identity";

/** 真机原文（cmwvvl4pn 第 2 章 R9） */
const R9 = `“提点问的是江湖名号，还是家里排行？”他把刀往前又递了半寸，刀鞘上那道旧痕在灯影里格外显眼，“我黄老九在临江渡吃了十六年码头饭，靠的不是名号，是这把刀够快、够稳。”`;
/** R14 旁人确认 */
const R14 = `“老黄？”汉子嚼着干粮，含糊地应了一声，“你说的是码头管账那个黄老九吧？十六年了，一直替沈家看着临江渡这摊子。”`;
/** R2 玩家叫他黄叔 */
const R2 = `“黄叔。”你说，“把人带下来。”老黄这才慢吞吞地“嗯”了一声。`;

describe("称呼归组 · 同一个人几个叫法（只认正文显式证据）", () => {
  it("自报「我黄老九」→ 老九 归到 黄老九", () => {
    const groups = groupAddresses([R9], [{ name: "老黄", count: 5 }, { name: "老九", count: 1 }]);
    const g = groups.find((x) => x.primary === "黄老九");
    expect(g).toBeTruthy();
    expect(g!.aliases).toContain("老九");
    // 老黄 由「黄老九」按构词规则派生（老+姓），也是他的叫法
    expect(g!.aliases).toContain("老黄");
    // 证据要能说清凭什么
    expect(g!.evidence.length).toBeGreaterThan(0);
  });

  it("同段共现「老黄…黄老九」→ 两个称呼归到同一主名", () => {
    const groups = groupAddresses([R14], [{ name: "老黄", count: 1 }, { name: "老九", count: 1 }]);
    const g = groups.find((x) => x.primary === "黄老九");
    expect(g).toBeTruthy();
    expect(g!.aliases).toEqual(expect.arrayContaining(["老黄", "老九"]));
  });

  it("「黄叔」+「老黄」同段 → 黄叔也是别名（真实正文 R2）", () => {
    const groups = groupAddresses([R2, R9], [{ name: "老黄", count: 3 }, { name: "老九", count: 1 }]);
    const g = groups.find((x) => x.primary === "黄老九");
    expect(g).toBeTruthy();
    expect(g!.aliases).toEqual(expect.arrayContaining(["老黄", "老九"]));
  });

  it("没证据绝不合并：两个相似名字各自独立", () => {
    const text = "老黄站在门边。老九在码头算账。"; // 两句无关，没自报、没共现
    const groups = groupAddresses([text], [{ name: "老黄", count: 1 }, { name: "老九", count: 1 }]);
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.aliases.length === 0)).toBe(true);
  });

  it("全名被自报 → 候选里的简称归到全名（老黄 归 黄老九）", () => {
    const groups = groupAddresses([R9 + "\n\n" + R2], [{ name: "老黄", count: 2 }]);
    const g = groups.find((x) => x.primary === "黄老九");
    expect(g).toBeTruthy();
    expect(g!.aliases).toContain("老黄");
    expect(groups.some((x) => x.primary === "老黄")).toBe(false);
  });

  it("空输入不崩", () => {
    expect(groupAddresses([], [])).toEqual([]);
    expect(groupAddresses(["无关正文"], [])).toEqual([]);
  });
});

describe("名录去重", () => {
  it("被别的卡声明为别名的卡不单独列出", () => {
    const cards = [
      { name: "黄老九", aliases: ["老黄", "老九", "黄叔"] },
      { name: "老黄" },
      { name: "老九" },
      { name: "沈观澜" },
    ];
    const out = dedupeRoster(cards).map((c) => c.name);
    expect(out).toEqual(["黄老九", "沈观澜"]);
  });

  it("没有别名声明时一张不少", () => {
    expect(dedupeRoster([{ name: "甲" }, { name: "乙" }]).map((c) => c.name)).toEqual(["甲", "乙"]);
  });

  it("检索 bug 留下的「从老黄」不列入名录，但不影响真名", () => {
    expect(isMalformedAddress("从老黄")).toBe(true);
    expect(isMalformedAddress("跟老九")).toBe(true);
    expect(isMalformedAddress("黄老九")).toBe(false);
    expect(isMalformedAddress("老黄")).toBe(false);
    const roster = dedupeRoster([{ name: "从老黄" }, { name: "黄老九" }]).map((c) => c.name);
    expect(roster).toEqual(["黄老九"]);
  });
});
