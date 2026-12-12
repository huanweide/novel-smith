import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rescueEntitiesFromNarrative, rescuePlaceFromNarrative } from "./entity-rescue";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const cards = [
  { name: "沈观澜", role: "protagonist", briefDescription: "镇武司提点" },
  { name: "苏问渠", role: "supporting", briefDescription: "三更茶楼掌柜" },
  { name: "裴无咎", role: "supporting", briefDescription: "守桥人" },
  { name: "店小二", role: "supporting", briefDescription: "" },
];

/**
 * 实体兜底（2026-11-27）。
 *
 * 真机实证：三垣江湖第一章跑满 3 轮，正文里「苏问渠」「灰袍年轻人」都在，
 * `entities` 却是 0——模型整段漏写 `===新实体===`。这一层不靠模型自觉。
 */
describe("实体兜底 · 从正文捞项目角色", () => {
  it("正文里出现角色卡全名就补，描述用卡上的简介", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "苏问渠提着茶壶走过来，笑着说了一句。",
      existing: [],
      knownCharacters: cards,
    });
    expect(got).toEqual([
      { name: "苏问渠", type: "character", description: "三更茶楼掌柜" },
    ]);
  });

  it("主角不补（玩家扮演的人不是场上的 NPC，补进去会变成「去找你自己」）", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "沈观澜握紧了刀。",
      existing: [],
      knownCharacters: cards,
    });
    expect(got).toEqual([]);
  });

  it("泛称不补，「店小二」这种岗位称呼不该有一张人物卡", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "店小二擦着桌子应了一声。",
      existing: [],
      knownCharacters: cards,
    });
    expect(got).toEqual([]);
  });

  it("已登记过的不重复补", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "苏问渠笑了。",
      existing: [{ name: "苏问渠" }],
      knownCharacters: cards,
    });
    expect(got).toEqual([]);
  });

  it("一次最多补 4 个（多的留给下一轮）", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      name: `角色${i}`,
      role: "supporting",
      briefDescription: "",
    }));
    const got = rescueEntitiesFromNarrative({
      narrative: many.map((c) => c.name).join("、") + "都在场。",
      existing: [],
      knownCharacters: many,
      limit: 4,
    });
    expect(got).toHaveLength(4);
  });

  it("只补人物——不从正文猜地名（猜出来就是「去九域三十六州地理」这种假牌）", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "你站在临江渡的三更茶楼二楼，看着漕船靠岸。",
      existing: [],
      knownCharacters: cards,
    });
    expect(got.every((e) => e.type === "character")).toBe(true);
  });

  it("接线：两条路都接了兜底——回合（processGameTurn）与开局（processGameStart）", () => {
    const engine = read("src/core/game/game-engine.ts");
    // 回合路径
    expect(engine).toContain("const rescuedEntities = rescueEntitiesFromNarrative({");
    expect(engine).toContain("const newEntities = [...acceptedEntities, ...rescuedEntities];");
    expect(engine).toContain("narrative: parsed.narrative");
    expect(engine).toContain("firstSeenRound: session.currentRound + 1");
    // 开局路径（真机踩过：第一轮走的是这条路，只接回合路径等于没接）
    expect(engine).toContain("const rescuedOpening = rescueEntitiesFromNarrative({");
    expect(engine).toContain("const entities = [...acceptedOpening, ...rescuedOpening].map((ne) => ({");
  });
});

/**
 * 地点兜底（2026-11-27）。
 *
 * 真机实证：三垣江湖跑到第 3 轮，正文里「临江渡」「三更茶楼」满篇，
 * `places.current` 一直是空——位置从没建立，空间判定全废。
 * 只认**作者写进世界书 geography 的 keys**，不从正文猜（猜就会把
 * 「九域三十六州地理」当成一个可以去的地方）。
 */
describe("地点兜底 · 只认作者写过的地名", () => {
  const lore = [
    { title: "九域三十六州地理", category: "geography", keys: ["临江渡", "断桥", "鬼市"] },
    { title: "货币与稀缺资源", category: "economy", keys: ["银两", "灵石"] },
  ];

  it("当前位置空着时，取正文里最先出现的地名当脚下", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "雨落在临江渡的漕船上，你往断桥方向看了一眼。",
      lore,
      current: "",
      known: [],
    });
    expect(got.current).toBe("临江渡");
  });

  it("已经有位置时不瞬移——正文顺口提一句断桥不该把人挪过去", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "你站在三更茶楼窗边，远远望见断桥。",
      lore,
      current: "三更茶楼",
      known: ["三更茶楼"],
    });
    expect(got.current).toBeUndefined();
    expect(got.register).toEqual(["断桥"]);
  });

  it("非地理条目的 keys 不当地名（「银两」不是地方）", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "你掏出三十两银子付了账。",
      lore,
      current: "",
      known: [],
    });
    expect(got.current).toBeUndefined();
    expect(got.register).toEqual([]);
  });

  it("已在 known 里的不重复登记", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "临江渡的雨还在下。",
      lore,
      current: "别处",
      known: ["临江渡"],
    });
    expect(got.register).toEqual([]);
  });

  it("指示词不当地名：「那个地方」「一片林子」指的是某一处，不是坐标", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "他指了指那个地方，又望向一片林子，最后说临江渡在那边。",
      lore: [{ title: "某地志", category: "geography", keys: ["那", "那个地方", "一片林子", "临江渡"] }],
      current: "",
      known: [],
    });
    expect(got.current).toBe("临江渡");
  });

  it("接线：引擎在算完时钟与移动之后调用它，且用 travelTo 而不是直接改字段", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("const placeRescue = rescuePlaceFromNarrative({");
    expect(engine).toContain("if (placeRescue.current) {");
    expect(engine).toContain("travelTo(nextPlaces, placeRescue.current, newRound).next");
    // 上下文必须带 category 与 keys，否则这个函数没有词表可用
    expect(engine).toContain("keys: l.keys, category: l.category");
  });
});

/**
 * 同一词条写成多个 key 时取最长（2026-11-27）。
 *
 * 真机踩到：世界书 geography 的 keys 是「三更茶楼 / 茶楼」，正文写的是三更茶楼，
 * 地点账上记的却是「茶楼」——玩家刚读到的词和地图上的词不是同一个，
 * 而且同一条会同时登记两个名字（三更茶楼 + 茶楼）把 known 撑大。
 */
describe("地点兜底 · 同一词条的多写法取最长", () => {
  const lore = [{ title: "三更茶楼", category: "geography", keys: ["三更茶楼", "茶楼"] }];

  it("正文写全名 → 记全名，短写法不再单独登记", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "你推门进了三更茶楼，楼下有人唱曲。",
      lore,
      current: "",
      known: [],
    });
    expect(got.current).toBe("三更茶楼");
    // 归位由调用方的 travelTo 负责，register 里带一条同名是既有契约；关键是别再冒出「茶楼」
    expect(got.register).not.toContain("茶楼");
  });

  it("正文只写简称 → 记简称，不硬凑全名", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "茶楼里点着灯，柜台后没人。",
      lore,
      current: "",
      known: [],
    });
    expect(got.current).toBe("茶楼");
  });

  it("已经在全名下，简称不再重复登记", () => {
    const got = rescuePlaceFromNarrative({
      narrative: "三更茶楼二楼临窗，茶楼里静得很。",
      lore,
      current: "三更茶楼",
      known: ["三更茶楼"],
    });
    expect(got.current).toBeUndefined();
    expect(got.register).toEqual([]);
  });
});

/**
 * 独立游戏本（saga）的玩家本人不进实体（2026-11-27）。
 *
 * 真机：游戏本开局 entities 里冒出「沈砚」——他是 playAsName，玩家自己。
 * 角色卡是探讨模式建的，role 写的是中文「主角」，旧判据只认 protagonist，漏了。
 */
describe("实体兜底 · 玩家本人不是 NPC", () => {
  it("角色卡 role 写「主角」也排除", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "沈砚推门进来，苏问渠抬头看了他一眼。",
      existing: [],
      knownCharacters: [
        { name: "沈砚", role: "主角" },
        { name: "苏问渠", role: "配角" },
      ],
      playerName: "沈砚",
    });
    expect(got.map((e) => e.name)).toEqual(["苏问渠"]);
  });

  it("没写 role 时靠 playAsName 兜住", () => {
    const got = rescueEntitiesFromNarrative({
      narrative: "沈砚把药包放在柜台上。",
      existing: [],
      knownCharacters: [{ name: "沈砚" }],
      playerName: "沈砚",
    });
    expect(got).toEqual([]);
  });
});
