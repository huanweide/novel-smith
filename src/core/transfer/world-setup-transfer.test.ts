import { describe, expect, it } from "vitest";
import { itemsFromAnyBundle, itemsFromExploreSnapshot, itemsFromWorldSetupBundle } from "./world-setup-transfer";

describe("设定包互通：游戏 ↔ 小说", () => {
  const gameBundle = {
    kind: "novel-smith-world-setup",
    version: 1,
    scope: "current",
    title: "未命名世界",
    setup: {
      bookName: "未命名世界",
      synopsis: "一句话",
      characters: [{ name: "樊斯瑞", role: "太子", background: "武名皇朝太子" }],
      lore: [{ title: "地理 · 临江渡", content: "漕运枢纽", category: "geography" }],
    },
    worldCards: [
      { title: "临江渡", category: "geography", content: "漕运枢纽", keys: ["江口"] },
      { title: "照夜刀", category: "item", content: "一柄旧刀" },
    ],
    storylines: [{ title: "断魂峡旧事", description: "三千破三万" }],
  };

  it("游戏包 → 角色/世界/物品/故事都能转成已收卡", () => {
    const items = itemsFromWorldSetupBundle(gameBundle);
    const titles = items.map((i) => i.title);
    expect(titles).toContain("樊斯瑞");
    expect(titles).toContain("临江渡");
    expect(titles).toContain("照夜刀");
    expect(titles).toContain("断魂峡旧事");
    const role = items.find((i) => i.title === "樊斯瑞");
    expect(role?.kind).toBe("character");
    expect(role?.name).toBe("樊斯瑞");
    const item = items.find((i) => i.title === "照夜刀");
    expect(item?.kind).toBe("item");
    const story = items.find((i) => i.title === "断魂峡旧事");
    expect(story?.kind).toBe("story");
  });

  it("小说探讨快照 → 原样转成卡，不丢类型与来源", () => {
    const items = itemsFromExploreSnapshot({
      kind: "novel-smith-explore",
      adopted: [
        { id: "a1", step: "protagonist", title: "沈砚", content: "调查记者", kind: "character", timestamp: 1 },
        { id: "a2", step: "worldview", title: "采补规则", content: "有上限", kind: "world", timestamp: 2 },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0].kind).toBe("character");
    expect(items[1].step).toBe("worldview");
  });

  it("统一入口认识两种包，不认识的返回 null", () => {
    expect(itemsFromAnyBundle(gameBundle)?.items.length).toBeGreaterThan(0);
    expect(itemsFromAnyBundle({ kind: "novel-smith-explore", adopted: [] })?.items).toEqual([]);
    expect(itemsFromAnyBundle({ kind: "other" })).toBeNull();
  });

  it("重复标题+内容不会导入两份", () => {
    const items = itemsFromWorldSetupBundle({
      ...gameBundle,
      setup: { ...gameBundle.setup, characters: [] },
      worldCards: [
        { title: "临江渡", category: "geography", content: "漕运枢纽" },
        { title: "临江渡", category: "geography", content: "漕运枢纽" },
      ],
      storylines: [],
    });
    expect(items.filter((i) => i.title === "临江渡")).toHaveLength(1);
  });
});
