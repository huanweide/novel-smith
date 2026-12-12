import { describe, expect, it } from "vitest";
import { extractLore, sampleChapters } from "./extract-assets";
import { resolveEntityCategory } from "@/lib/entity-auto-creator";
import {
  buildWorldAnchors,
  isWorldFragmentName,
} from "@/core/game/world-grounded-fill";

/**
 * 世界锚点的「像不像真的」判定（2026-12-12）。
 *
 * 这组用例全部来自真书实测（妖刀记 383 章），不是想象出来的边界：
 * 第一版把「武功／江湖／刀法」当世界卡，于是 40 个角色被补成了一模一样的
 * 「武功／刀法／妖刀／出身东海」——等于没补，而且全错。
 * 每个 it 都对应一条当时真实出现的脏数据。
 */

const run = (text: string, repeat = 6) =>
  extractLore(
    sampleChapters(
      Array.from({ length: repeat }, () => ({ index: 1, title: "一章", content: text, wordCount: text.length })),
    ),
    { minMentions: 2 },
  );

const namesOf = (text: string, repeat = 6) => run(text, repeat).map((l) => l.name);

describe("世界锚点 · 题材泛称词不建卡", () => {
  it("「武功／江湖／刀法」这类每章都有的词，不是这本书的设定", () => {
    const names = namesOf(
      [
        "他一身武功已到化境，江湖上无人不知。",
        "这一手刀法使得极快，武林中少有人敌。",
        "沈砚握着青锋剑站在渡口。",
      ].join("\n"),
    );
    expect(names).not.toContain("武功");
    expect(names).not.toContain("江湖");
    expect(names).not.toContain("刀法");
    // 真专名照留
    expect(names).toContain("青锋剑");
  });

  it("带定语的专名不受影响（修罗刀法 ≠ 刀法）", () => {
    const names = namesOf("他运起修罗刀法，刀气纵横。\n沈砚握着青锋剑站在渡口。");
    // detector 只切到「修罗刀」（末字丢在切分里）——这里要证明的是它没被当成裸「刀法」挡掉
    expect(names.some((n) => n.includes("修罗"))).toBe(true);
  });
});

describe("世界锚点 · 门派判据", () => {
  it("「青云门」是势力，「大门／本门／法门」不是", () => {
    const names = namesOf(
      [
        "青云门的长老走出来，大门开着。",
        "本门的规矩不能破，法门的经书要念。",
        "他运起碧火神功站在青云门外。",
      ].join("\n"),
    );
    expect(names).toContain("青云门");
    expect(names).not.toContain("大门");
    expect(names).not.toContain("本门");
    expect(names).not.toContain("法门");
  });

  it("门派要落进「势力」一类，不许再落 custom（表里长期缺 faction 这个键）", () => {
    const [faction] = run("青云门的长老走出来，青云门的弟子跟着。").filter((l) => l.name === "青云门");
    expect(faction).toBeTruthy();
    expect(resolveEntityCategory(faction.type, faction.name)).toBe("faction");
  });
});

describe("世界锚点 · 形状校验", () => {
  it("「大腿／抱拳」不是功法，「结果／汗珠」不是法宝", () => {
    const names = namesOf(
      [
        "他大腿一软，抱拳行礼，指掌发麻。",
        "结果什么都没有，汗珠落在唇珠上。",
        "他运起碧火神功，握着青锋剑。",
      ].join("\n"),
    );
    expect(names).not.toContain("大腿");
    expect(names).not.toContain("抱拳");
    expect(names).not.toContain("结果");
    expect(names).not.toContain("汗珠");
    expect(names).toContain("碧火神功");
  });

  it("地名要像地名：临江市 / 流影城留下，脑海 / 世界 不留", () => {
    const names = namesOf("临江市的天很冷，他脑海里一片空白。\n世界安静下来，流影城的灯还亮着。", 8);
    expect(names).toContain("临江市");
    expect(names).toContain("流影城");
    expect(names).not.toContain("脑海");
    expect(names).not.toContain("世界");
  });
});

describe("世界锚点 · 碎片名字", () => {
  it("「云门」是「青云门」的子串，它不是一个独立的名字", () => {
    const anchors = buildWorldAnchors([{ title: "青云门", category: "faction" }]);
    expect(isWorldFragmentName("云门", anchors)).toBe(true);
    expect(isWorldFragmentName("青云门", anchors)).toBe(false);
    expect(isWorldFragmentName("沈砚", anchors)).toBe(false);
  });

  it("世界是空的时候谁都不算碎片，但也不该被用来补人", () => {
    const empty = buildWorldAnchors([]);
    expect(empty.all).toEqual([]);
    expect(empty.places.length + empty.factions.length + empty.techniques.length + empty.items.length).toBe(0);
  });
});
