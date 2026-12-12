import { describe, it, expect } from "vitest";
import {
  buildCharacterGleanPrompt,
  buildGleanPrompt,
  mergeCharacterGlean,
  mergeGlean,
  shouldGlean,
  shouldGleanCharacter,
} from "./glean";

const ev = "【第1章】铁砧巷在城西，巷口挂着三盏油灯。镇水司的人每月初一在此设卡收税。";

describe("二次追问 —— 只补漏不重写", () => {
  it("提示词直接说「上次漏了很多」，并列出已抽到的标题", () => {
    const p = buildGleanPrompt({ existing: ["铁砧巷", "镇水司"], evidence: ev, limit: 6 });
    expect(p).toContain("漏了很多");
    expect(p).toContain("1.铁砧巷");
    expect(p).toContain("已经在清单里的，一个字都不要重写");
    expect(p).toContain("不要为了凑满上限硬编");
    expect(p).toContain("空数组是合法答案");
    expect(p).toContain(ev);
  });

  it("首轮够满就不追（调用次数要可预期）", () => {
    expect(shouldGlean(8, 8)).toBe(false);
    expect(shouldGlean(1, 8)).toBe(true);
    expect(shouldGlean(0, 8)).toBe(false); // 一条都没抽到，追也白追（是输入问题不是漏抽）
  });

  it("追出来的新条目并进来，同名的不重复", () => {
    const first = [{ title: "铁砧巷", keys: ["铁砧巷"], content: "城西的巷子，巷口挂灯。" }];
    const extra = [
      { title: "铁砧巷", keys: ["铁砧巷"], content: "城西的巷子。" },
      { title: "镇水司", keys: ["镇水司"], content: "每月初一在巷口设卡收税的衙门。" },
    ];
    const r = mergeGlean(first, extra, 8);
    expect(r.merged).toHaveLength(2);
    expect(r.added.map((x) => x.title)).toEqual(["镇水司"]);
    expect(r.duplicates).toBe(1);
  });

  it("标题互为子串算重复（镇水司 / 镇水司衙门）", () => {
    const first = [{ title: "镇水司", content: "设卡收税的衙门。" }];
    const r = mergeGlean(first, [{ title: "镇水司衙门", content: "另一个说法。" }], 8);
    expect(r.merged).toHaveLength(1);
    expect(r.duplicates).toBe(1);
  });

  it("只增不改：追抽那条明显更完整才替换内容", () => {
    const first = [{ title: "镇水司", content: "设卡的衙门。" }];
    const r = mergeGlean(first, [{ title: "镇水司", content: "每月初一在铁砧巷口设卡收税的衙门，船帮的人从不进巷，只在巷尾卸货。" }], 8);
    expect(r.improved).toBe(1);
    expect(r.merged[0]!.content).toContain("船帮的人从不进巷");
  });

  it("追抽写成更含糊的版本，不许覆盖首轮", () => {
    const long = "每月初一在铁砧巷口设卡收税的衙门，船帮的人从不进巷，只在巷尾卸货，税是按船算的。";
    const first = [{ title: "镇水司", content: long }];
    const r = mergeGlean(first, [{ title: "镇水司", content: "一个管事的衙门。" }], 8);
    expect(r.improved).toBe(0);
    expect(r.merged[0]!.content).toBe(long);
  });

  it("超过上限的不收（追抽是补充不是替换）", () => {
    const first = [{ title: "甲地", content: "一" }, { title: "乙地", content: "二" }];
    const r = mergeGlean(first, [{ title: "丙地", content: "三" }], 2);
    expect(r.merged).toHaveLength(2);
    expect(r.added).toHaveLength(0);
  });

  it("空标题的条目直接丢（模型偶尔吐没有名字的段）", () => {
    const r = mergeGlean([], [{ title: "  ", content: "无名的东西" }], 8);
    expect(r.merged).toHaveLength(0);
  });
});

/**
 * 角色侧补漏（2026-12-03）。
 * 角色的「漏」不是少一条条目，是档案结构性缺角：关系只写一条、台词 0 句。
 */
describe("角色补漏 —— 只补关系与台词，不碰主体", () => {
  const ok = {
    relationships: [
      { name: "赵屠", relation: "旧识", note: "劝他别赌命" },
      { name: "阿箬", relation: "邻居", note: "跑来报信" },
    ],
    dialogueStyle: { description: "话少", examples: ["封炉，得先问我这锤答不答应。"] },
  };

  it("关系两条 + 台词一句＝不缺角，不追", () => {
    expect(shouldGleanCharacter(ok)).toBe(false);
  });

  it("关系只有一条 → 追", () => {
    expect(shouldGleanCharacter({ ...ok, relationships: [ok.relationships[0]!] })).toBe(true);
  });

  it("台词 0 句 → 追（性格没有佐证）", () => {
    expect(shouldGleanCharacter({ ...ok, dialogueStyle: { description: "话少", examples: [] } })).toBe(true);
  });

  it("提示词明确禁止重写身世性格，并允许空数组", () => {
    const p = buildCharacterGleanPrompt({ name: "沈砚", existingRelations: ["赵屠"], existingExamples: 1, evidence: "【第1章】…" });
    expect(p).toContain("漏了很多");
    expect(p).toContain("一个字都不要重写");
    expect(p).toContain("空数组是合法答案");
  });

  it("并回时按名字去重，已有关系不覆盖（首轮看得更全）", () => {
    const patch = {
      relationships: [
        { name: "赵屠", relation: "仇人", note: "第二轮改写的旧账" },
        { name: "镇水司司吏", relation: "对手", note: "限期三日交炉" },
      ],
      examples: [],
    };
    const r = mergeCharacterGlean(ok, patch);
    expect(r.addedRel).toBe(1);
    expect(r.merged.relationships.find((x) => x.name === "赵屠")!.relation).toBe("旧识");
    expect(r.merged.relationships).toHaveLength(3);
  });

  it("台词去重、最多留 3 句", () => {
    const patch = {
      relationships: [],
      examples: ["封炉，得先问我这锤答不答应。", "管漕运，也管铸钱。", "这话我记着。", "第四句不该进来。"],
    };
    const r = mergeCharacterGlean(ok, patch);
    expect(r.addedExample).toBe(2);
    expect(r.merged.dialogueStyle.examples).toHaveLength(3);
  });

  it("补丁里的空名字与过短台词直接丢", () => {
    const r = mergeCharacterGlean(ok, { relationships: [{ name: " ", relation: "x", note: "y" }], examples: ["嗯"] });
    expect(r.addedRel).toBe(0);
    expect(r.addedExample).toBe(0);
  });

  it("并回后的对象不含主体字段（接口就只给这两个）", () => {
    const r = mergeCharacterGlean(ok, { relationships: [], examples: [] });
    expect(Object.keys(r.merged).sort()).toEqual(["dialogueStyle", "relationships"]);
  });
});
