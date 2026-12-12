import { describe, expect, it } from "vitest";
import {
  buildWorldAnchors,
  fillSheetFromWorld,
  findFirstMentionSentence,
  groundFillSheets,
  splitSentences,
  type WorldAnchors,
} from "./world-grounded-fill";

/**
 * 按世界观补人（2026-12-12 用户令「可以按照世界观等信息补全的一个顺序」）。
 *
 * 这组用例钉的不是「能不能填」，而是**顺序与克制**：
 * 先有世界才有补全；只提到名字不算归属；已有的不覆盖。
 * 上一版角色卡全错，错在没顺序——直接按「主角一般 16-25 岁」编。
 */

const anchors = (over: Partial<WorldAnchors> = {}): WorldAnchors => ({
  places: [],
  factions: [],
  techniques: [],
  items: [],
  all: [],
  ...over,
});

describe("world-grounded-fill · 顺序", () => {
  it("世界是空的 → 一个人也不碰，并如实报出被跳过的人", () => {
    const r = groundFillSheets({
      anchors: anchors(),
      chapters: [{ index: 1, title: "山雨", content: "沈砚握着断水。" }],
      sheets: { 沈砚: { name: "沈砚" } },
    });
    expect(r.filled).toEqual({});
    expect(r.order).toEqual(["world"]); // 只走到「立世界」这一步
    expect(r.skippedByEmptyWorld).toEqual(["沈砚"]);
    expect(r.sheets["沈砚"]).toEqual({ name: "沈砚" });
  });

  it("世界立起来之后才轮到人（order 出现 people）", () => {
    const r = groundFillSheets({
      anchors: anchors({
        factions: [{ title: "青云门", category: "faction" }],
        all: ["青云门"],
      }),
      chapters: [
        { index: 1, title: "山雨", content: "沈砚是青云门的弟子。沈砚是青云门的首徒。" },
      ],
      sheets: { 沈砚: { name: "沈砚" } },
    });
    expect(r.order).toEqual(["world", "people"]);
    expect(r.filled["沈砚"]?.map((f) => f.field)).toContain("faction");
  });
});

describe("world-grounded-fill · 只提到名字不算数", () => {
  it("「他灭了青云门」不能读成「他是青云门的」", () => {
    const a = anchors({ factions: [{ title: "青云门", category: "faction" }], all: ["青云门"] });
    const sheet = { name: "沈砚" } as const;
    const r = fillSheetFromWorld(
      sheet,
      a,
      ["沈砚灭了青云门", "沈砚把青云门上下都杀了个干净"],
      1,
    );
    expect(r.filled.some((f) => f.field === "faction")).toBe(false);
  });

  it("归属句才填，并把原句留作依据", () => {
    const a = anchors({ factions: [{ title: "青云门", category: "faction" }], all: ["青云门"] });
    const r = fillSheetFromWorld(
      { name: "沈砚" },
      a,
      ["沈砚是青云门的弟子", "沈砚拜入青云门"],
      2,
    );
    const f = r.filled.find((x) => x.field === "faction");
    expect(f?.value).toBe("青云门");
    expect(f?.basis).toContain("青云门");
  });

  it("只出现一次不到门槛 → 不填（一次提及可能只是修辞）", () => {
    const a = anchors({ items: [{ title: "断水", category: "item" }], all: ["断水"] });
    const r = fillSheetFromWorld({ name: "沈砚" }, a, ["沈砚握着断水"], 2);
    expect(r.filled).toEqual([]);
  });

  it("兵器需要持有动词，不能只是「看见」", () => {
    const a = anchors({ items: [{ title: "断水", category: "item" }], all: ["断水"] });
    const r = fillSheetFromWorld(
      { name: "沈砚" },
      a,
      ["沈砚看见了断水", "沈砚想着断水"],
      1,
    );
    expect(r.filled).toEqual([]);
  });
});

describe("world-grounded-fill · 克制", () => {
  it("已有的字段不覆盖（作者写过的比补的准）", () => {
    const a = anchors({ factions: [{ title: "青云门", category: "faction" }], all: ["青云门"] });
    const r = fillSheetFromWorld(
      { name: "沈砚", faction: "血刀门" },
      a,
      ["沈砚是青云门的弟子", "沈砚拜入青云门"],
      1,
    );
    expect(r.sheet.faction).toBe("血刀门");
    expect(r.filled.some((f) => f.field === "faction")).toBe(false);
  });

  it("年龄/性别/外貌/性格一律不碰（规则法判不了归因）", () => {
    const a = anchors({
      factions: [{ title: "青云门", category: "faction" }],
      places: [{ title: "流影城", category: "geography" }],
      all: ["青云门", "流影城"],
    });
    const r = fillSheetFromWorld(
      { name: "沈砚" },
      a,
      ["沈砚是青云门的弟子，来自流影城", "沈砚出身流影城"],
      1,
    );
    const fields = r.filled.map((f) => f.field);
    expect(fields).not.toContain("age");
    expect(fields).not.toContain("gender");
    expect(fields).not.toContain("appearance");
    expect(fields).not.toContain("personality");
    expect(fields).toContain("background");
  });
});

describe("world-grounded-fill · 世界卡不能是空壳", () => {
  it("findFirstMentionSentence 给出原句（世界卡 content 用它）", () => {
    const s = findFirstMentionSentence("青云门", [
      { content: "天很黑。沈砚拜入青云门，做了三年杂役。" },
    ]);
    expect(s).toContain("青云门");
    expect(s.length).toBeGreaterThan(6);
  });

  it("查不到出处就返回空串，不编一句话", () => {
    expect(findFirstMentionSentence("玄天鼎", [{ content: "下雨了。" }])).toBe("");
  });

  it("buildWorldAnchors 按类别分桶，长名排前（免得「青云」切碎「青云门」）", () => {
    const a = buildWorldAnchors([
      { title: "青云", category: "faction" },
      { title: "青云门", category: "faction" },
      { title: "流影城", category: "geography" },
      { title: "青冥诀", category: "technique" },
      { title: "断水", category: "item" },
      { title: "某种文化", category: "culture" }, // 不用来补人
    ]);
    expect(a.places.map((x) => x.title)).toEqual(["流影城"]);
    expect(a.factions.map((x) => x.title)).toContain("青云门");
    expect(a.techniques.map((x) => x.title)).toEqual(["青冥诀"]);
    expect(a.items.map((x) => x.title)).toEqual(["断水"]);
    expect(a.all.includes("某种文化")).toBe(false);
    expect(a.all[0].length).toBeGreaterThanOrEqual(a.all[a.all.length - 1].length);
  });

  it("句子切分把对白与叙述都切出来（补全靠句子级共现）", () => {
    const s = splitSentences("「你等很久了？」她问。他没有答。");
    expect(s.length).toBeGreaterThanOrEqual(2);
  });
});

describe("world-grounded-fill · 动作只归紧贴名字的那位", () => {
  it("「沈砚握着断水剑……等阿棠」不能给阿棠也塞一把兵器", () => {
    const a = anchors({ items: [{ title: "断水剑", category: "item" }], all: ["断水剑"] });
    const sents = ["沈砚握着断水剑站在渡口，等阿棠"];
    const every = ["沈砚", "阿棠"];

    const shen = fillSheetFromWorld({ name: "沈砚" }, a, sents, 1, every);
    const tang = fillSheetFromWorld({ name: "阿棠" }, a, sents, 1, every);

    // 断水剑紧贴「沈砚握着」，归沈砚
    expect(shen.filled.some((f) => f.field === "weapons")).toBe(true);
    // 阿棠只是被「等」的宾语，不持有任何东西
    expect(tang.filled).toEqual([]);
  });

  it("排他名单里含本人不会把自己排掉（锚点名 ≠ 人名）", () => {
    const a = anchors({ factions: [{ title: "青云门", category: "faction" }], all: ["青云门"] });
    const r = fillSheetFromWorld(
      { name: "沈砚" },
      a,
      ["沈砚是青云门的弟子", "沈砚是青云门的首徒"],
      2,
      ["沈砚"],
    );
    expect(r.filled.some((f) => f.field === "faction")).toBe(true);
  });
});
