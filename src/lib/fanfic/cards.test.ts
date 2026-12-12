import { describe, it, expect } from "vitest";
import { assembleFanficCards, splitCardsForNovel, gateOpeningCast } from "./cards";
import { buildFanficConfig, buildOpeningOutline } from "./create-novel";
import { FANFIC_PRESENT_KEY } from "@/core/game/fanfic-preset";

const names = (cards: ReturnType<typeof assembleFanficCards>, kind: "character" | "world") =>
  cards.filter((c) => (c.kind ?? "world") === kind).map((c) => c.title);

describe("同人卡片装配（2026-12-02 独立页）", () => {
  it("示例预设：6 位角色里只有开场在场的 4 位进角色池", () => {
    const cards = assembleFanficCards({ presetOn: true });
    expect(names(cards, "character")).toEqual([
      "克莱恩·莫雷蒂",
      "邓恩·史密斯",
      "老尼尔",
      "莎莉丝特",
    ]);
    // 贝克兰德那两位降为世界书人设卡，开场不会一起冒出来
    const world = names(cards, "world");
    expect(world).toContain("埃姆林·怀特");
    expect(world).toContain("奥黛丽·霍尔");
  });

  it("关掉示例预设后不再注入任何原作卡（示例不是唯一来源）", () => {
    const cards = assembleFanficCards({ presetOn: false, playAs: "某人" });
    expect(cards).toHaveLength(0);
  });

  it("导入的原作角色：默认不在场就进世界书，勾了开场在场才进角色池", () => {
    const cards = assembleFanficCards({
      presetOn: false,
      playAs: "沈砚",
      importedCharacters: [
        { name: "沈砚", role: "protagonist", background: "调查记者", present: true },
        { name: "林岫", role: "supporting", background: "刑侦警官", present: false },
      ],
      importedLore: [{ title: "临江市", category: "geography", content: "分六个区" }],
    });
    expect(names(cards, "character")).toContain("沈砚");
    expect(names(cards, "character")).not.toContain("林岫");
    expect(names(cards, "world")).toContain("林岫");
    expect(names(cards, "world")).toContain("临江市");
  });

  it("自创角色一定在场（设定圆满直接生效）", () => {
    const cards = assembleFanficCards({
      presetOn: true,
      playAs: "克莱恩·莫雷蒂",
      customRoles: [{ name: "林晚", description: "与他一同穿越的女友，序列 4 半神" }],
    });
    expect(names(cards, "character")).toContain("林晚");
    const custom = cards.find((c) => c.title === "林晚")!;
    expect(custom.content).toContain("设定圆满");
  });

  it("未勾选的原作条目不会带进建本", () => {
    const cards = assembleFanficCards({
      presetOn: false,
      playAs: "沈砚",
      importedCharacters: [{ name: "沈砚", selected: true }, { name: "老陈", selected: false }],
    });
    expect(cards.map((c) => c.title)).not.toContain("老陈");
  });
});

describe("小说模式落库口径", () => {
  it("角色进角色卡、其余进世界书，主角是玩家扮演的那个人", () => {
    const cards = assembleFanficCards({ presetOn: true, playAs: "邓恩·史密斯" });
    const { characters, loreEntries } = splitCardsForNovel(cards, "邓恩·史密斯");

    expect(characters.map((c) => c.name)).toContain("邓恩·史密斯");
    const dunn = characters.find((c) => c.name === "邓恩·史密斯");
    expect(dunn?.role).toBe("protagonist");
    expect(characters.filter((c) => c.role === "protagonist")).toHaveLength(1);

    // 世界卡分类必须落在白名单里（否则落库会被打回 custom）
    const allowed = new Set([
      "geography", "faction", "magic_system", "technique", "history", "culture",
      "creature", "item", "law", "currency", "character_relationship",
      "fate_system", "physics", "public_system", "custom",
    ]);
    for (const l of loreEntries) expect(allowed.has(l.category)).toBe(true);
    expect(loreEntries.some((l) => l.title.includes("蝴蝶效应"))).toBe(true);
  });

  it("同名设定只落一条（预设 + 原作重复导入不产生双份）", () => {
    const cards = assembleFanficCards({
      presetOn: true,
      importedLore: [
        { title: "世界基调 · 蒸汽与神秘共存", category: "culture", content: "重复条目" },
        { title: "临江市", category: "geography", content: "新增" },
      ],
    });
    const { loreEntries } = splitCardsForNovel(cards);
    const titles = loreEntries.map((l) => l.title);
    expect(new Set(titles).size).toBe(titles.length);
  });
});

describe("构建配置", () => {
  it("示例预设下的默认配置：书名/主角/类型/力量体系都带上", () => {
    const cfg = buildFanficConfig({
      title: "诡秘之主 · 同人",
      playAs: "克莱恩·莫雷蒂",
      direction: "先救队长",
      presetOn: true,
    });
    expect(cfg.novelName).toBe("诡秘之主 · 同人");
    expect(cfg.protagonistName).toBe("克莱恩·莫雷蒂");
    expect(cfg.genre).toBe("蒸汽奇幻");
    expect(cfg.powerSystem).toContain("序列");
    expect(cfg.direction).toBe("先救队长");
    // 默认值不能被覆盖丢
    expect(cfg.autoGenerateStoryline).toBe(true);
    expect(cfg.stitchPace).toBe("steady");
  });

  it("自创角色写进金手指字段，不丢设定", () => {
    const cfg = buildFanficConfig({
      title: "我的同人",
      playAs: "林晚",
      direction: "",
      presetOn: false,
      customRoles: [{ name: "林晚", description: "序列 4 半神" }],
    });
    expect(cfg.goldenFinger).toContain("林晚");
    expect(cfg.goldenFinger).toContain("序列 4 半神");
  });
});

describe("第一章大纲（真机缺口）", () => {
  it("没填开局节点也要有第一章，且全文只含一个章标（避免空壳章）", () => {
    const text = buildOpeningOutline("");
    expect(text).toContain("第一章");
    expect(text.length).toBeGreaterThan(20);
    // 真机实锤：默认开局文字自带「第一章」，被建项目解析成第二个章标 → 空壳章
    expect((text.match(/第[0-9一二三四五六七八九十百千零两]+\s*章/g) || []).length).toBe(1);
  });

  it("用户填「第二章 · 某地」时也只产出一章，不产生空壳", () => {
    const text = buildOpeningOutline("第二章 · 贝克兰德雨夜");
    expect((text.match(/第[0-9一二三四五六七八九十百千零两]+\s*章/g) || []).length).toBe(1);
    expect(text).toContain("贝克兰德雨夜");
  });

  it("填了节点与方向都写进大纲", () => {
    const text = buildOpeningOutline("廷根雨夜，克莱恩刚醒", "先救队长");
    expect(text).toContain("廷根雨夜");
    expect(text).toContain("先救队长");
  });
});

describe("闸门本身（回归）", () => {
  it("带标记才留角色池，其余转世界书", () => {
    const base = assembleFanficCards({ presetOn: true });
    const again = gateOpeningCast(base, "克莱恩·莫雷蒂");
    expect(again.filter((c) => c.kind === "character")).toHaveLength(4);
    expect(base.find((c) => c.title === "埃姆林·怀特")?.keys).not.toContain(FANFIC_PRESENT_KEY);
  });
});
