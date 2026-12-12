import { describe, it, expect } from "vitest";
import {
  worthACard, peopleFromNarrative, emptyFields, buildOnePrompt, buildBatchPrompt,
  parseJsonLoose, indexBatch, mergeFilled, exportableSheet, normalizeImportedSheet, pickDeficient,
} from "./sheet-autofill";

/**
 * 角色卡自动构筑（2026-11-27）。
 * 判据三句话：谁值得建卡、建成什么样、玩家写的一个字不覆盖。
 */
describe("sheet-autofill · 谁值得建卡", () => {
  it("有名有姓 + 正文给了一句描述 → 建", () => {
    expect(worthACard("苏问渠", "三更茶楼的掌柜，笑起来眼睛弯", "角色")).toBe(true);
  });

  it("泛称不建（店小二不是一个'人'）", () => {
    expect(worthACard("店小二", "端茶倒水的", "角色")).toBe(false);
    expect(worthACard("寡妇", "街口卖豆腐的", "角色")).toBe(false);
  });

  it("没有描述不建（一个名字不值得调模型）", () => {
    expect(worthACard("阿棠", "", "角色")).toBe(false);
    expect(worthACard("阿棠", "路人", "角色")).toBe(false);
  });

  it("不是人不建（地点/物品有自己的账）", () => {
    expect(worthACard("三更茶楼", "城东茶楼，人来人往", "地点")).toBe(false);
  });

  it("一批人里最多取 5 个，且都带 hint", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `角色${i}`, type: "角色", description: "有头有脸的人" }));
    const r = peopleFromNarrative(many);
    expect(r.length).toBe(5);
    expect(r[0].hint).toBe("有头有脸的人");
  });
});

describe("sheet-autofill · 建成什么样", () => {
  it("势力/境界空着会被列进待补（新栏位不能漏）", () => {
    const empty = emptyFields({ name: "老黄", role: "刀客", background: "一个很长很长的来历，长到超过二十个字，这样就不会被当成空" });
    expect(empty).toContain("faction");
    expect(empty).toContain("realm");
    expect(empty).not.toContain("role");
  });

  it("单卡提示词带三条硬约束（不抄原句 / 不生造 / 不硬编亲戚）", () => {
    const p = buildOnePrompt({ name: "老黄", sheet: { name: "老黄" }, empty: ["faction", "realm"], synopsis: "某个世界的梗概" });
    expect(p).toContain("不许抄");
    expect(p).toContain("不许生造名词");
    expect(p).toContain("别硬编一个爹");
  });

  it("批量提示词只列这几个人，且要求输出 JSON 数组", () => {
    const p = buildBatchPrompt({ people: [{ name: "阿棠", hint: "巷口卖花的姑娘" }, { name: "老周", hint: "打更的" }] });
    expect(p).toContain("1. 阿棠");
    expect(p).toContain("2. 老周");
    expect(p).toContain("JSON 数组");
    expect(p).toContain("不许抄");
  });
});

describe("sheet-autofill · 写回只补空白", () => {
  it("玩家写过的字段一个字不动", () => {
    const merged = mergeFilled(
      { name: "老黄", role: "我自己写的身份", faction: "" },
      { role: "模型给的身份", faction: "镇武司", realm: "后天巅峰" }
    );
    expect(merged.role).toBe("我自己写的身份");
    expect(merged.faction).toBe("镇武司");
    expect(merged.realm).toBe("后天巅峰");
  });

  it("关系只在空的时候写，且 kind 非三档就丢掉", () => {
    const merged = mergeFilled(
      { name: "老黄" },
      { relations: [{ name: "提点", relation: "效忠之主", kind: "close" }, { name: "某人", relation: "邻居", kind: "??" }] }
    );
    expect(merged.relations?.[0].kind).toBe("close");
    expect(merged.relations?.[1].kind).toBeUndefined();
  });

  it("已经有关系的卡不被覆盖", () => {
    const merged = mergeFilled(
      { name: "老黄", relations: [{ name: "我妈", relation: "母亲" }] },
      { relations: [{ name: "别人", relation: "朋友" }] }
    );
    expect(merged.relations?.length).toBe(1);
    expect(merged.relations?.[0].name).toBe("我妈");
  });
});

describe("sheet-autofill · 容错与搬进搬出", () => {
  it("模型输出带废话也能抠出 JSON", () => {
    expect(parseJsonLoose('好的，这是结果：\n[{"name":"阿棠"}]')).toEqual([{ name: "阿棠" }]);
    expect(parseJsonLoose('{"name":"阿棠"}')).toEqual({ name: "阿棠" });
    expect(parseJsonLoose("完全不是JSON")).toBeNull();
  });

  it("批量结果只认名单上的人（多个名字不往里塞）", () => {
    const idx = indexBatch('[{"name":"阿棠","role":"卖花"},{"name":"陌生人","role":"谁"}]', ["阿棠"]);
    expect(Object.keys(idx)).toEqual(["阿棠"]);
  });

  it("导出只带人能看懂的字段（引擎内部的 dead/chapters 不带走）", () => {
    const e = exportableSheet({ name: "老黄", faction: "镇武司", dead: true, chapters: [{ title: "x" }] } as any);
    expect(e.name).toBe("老黄");
    expect(e.faction).toBe("镇武司");
    expect(e.dead).toBeUndefined();
    expect(e.chapters).toBeUndefined();
  });

  it("导入：没名字的丢掉，非法 kind 去掉，字符串截断", () => {
    expect(normalizeImportedSheet({ faction: "镇武司" })).toBeNull();
    const s = normalizeImportedSheet({
      name: "  阿棠 ",
      faction: " 花市 ",
      relations: [{ name: "娘", relation: "母亲", kind: "怪值" }],
      background: "x".repeat(900),
    });
    expect(s?.name).toBe("阿棠");
    expect(s?.faction).toBe("花市");
    expect(s?.relations?.[0].kind).toBeUndefined();
    expect((s?.background || "").length).toBe(600);
  });
});

/**
 * 批量补全的「谁该补」（2026-12-12）。
 * 一键补名册最容易错的两件：把玩家本人也补了、把已经完整的卡又改一遍。
 */
describe("sheet-autofill · 批量补全挑人", () => {
  const full = {
    name: "沈观澜", role: "刀客", title: "无名客", age: "二十六", faction: "无门无派",
    realm: "后天", appearance: "瘦，左眉有疤", personality: "冷硬",
    background: "他是从北边逃下来的，身上还带着旧案的牵连。",
    abilities: ["听风刀"], weapons: ["断水"], moves: ["回身斩"],
    relations: [{ name: "阿棠", relation: "妹妹", kind: "kin" as const }], notes: "话少",
  };

  it("已经完整的卡不补", () => {
    expect(pickDeficient({ 沈观澜: full }).length).toBe(0);
  });

  it("缺角的人被挑出来，并带上缺哪几样", () => {
    const out = pickDeficient({ 阿棠: { name: "阿棠" } });
    expect(out.length).toBe(1);
    expect(out[0].name).toBe("阿棠");
    expect(out[0].empty.length).toBeGreaterThan(3);
  });

  it("玩家本人不补（他的人设由他自己写）", () => {
    const out = pickDeficient({ 沈观澜: { name: "沈观澜" }, 阿棠: { name: "阿棠" } }, { playAs: "沈观澜" });
    expect(out.map((x) => x.name)).toEqual(["阿棠"]);
  });

  it("空名字与脏数据跳过，不占名额", () => {
    const out = pickDeficient({ "  ": { name: " " }, 阿棠: { name: "阿棠" } } as any);
    expect(out.map((x) => x.name)).toEqual(["阿棠"]);
  });

  it("limit 是硬上限（防手滑一次补几百人）", () => {
    const many: Record<string, any> = {};
    for (let i = 0; i < 40; i++) many["人" + i] = { name: "人" + i };
    expect(pickDeficient(many, { limit: 7 }).length).toBe(7);
  });
});
