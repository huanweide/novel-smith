import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildHotspotIndex,
  hotspotNamesByLength,
  isHotspotWorthy,
  splitLoreTitle,
  HOTSPOT_LABEL,
} from "./hotspot-index";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 可点实体词典（2026-11-27）。
 *
 * 用户原话：「检索机制有问题……目前物品、人物等不能完美检索区分度」。
 * 原来正文里所有可点的词共用同一支朱笔，人和物长得一样，地名根本没进名单。
 */
describe("buildHotspotIndex：按类型分得开", () => {
  it("角色卡名 → 人物；世界书 geography → 地点；item → 物品；faction → 势力", () => {
    const idx = buildHotspotIndex({
      characters: ["沈砚", "苏问渠"],
      lore: [
        { title: "三更茶楼", category: "geography", keys: ["三更茶楼", "茶楼"] },
        { title: "归字铜牌", category: "item", keys: ["归字铜牌"] },
        { title: "镇武司", category: "faction", keys: ["镇武司"] },
        { title: "借命案", category: "history", keys: ["借命案"] },
      ],
    });
    expect(idx.get("沈砚")).toBe("character");
    expect(idx.get("三更茶楼")).toBe("place");
    expect(idx.get("归字铜牌")).toBe("item");
    expect(idx.get("镇武司")).toBe("faction");
    // 历史/文化这类不是"东西"，归到设定，颜色最暗
    expect(idx.get("借命案")).toBe("other");
  });

  it("世界书的触发词也进表（正文写简称「茶楼」同样可点、同色）", () => {
    const idx = buildHotspotIndex({
      lore: [{ title: "三更茶楼", category: "geography", keys: ["三更茶楼", "茶楼"] }],
    });
    expect(idx.get("茶楼")).toBe("place");
  });

  it("会话实体的英文枚举要认得（character/location/faction/creature）", () => {
    const idx = buildHotspotIndex({
      entities: [
        { name: "陆沉舟", type: "character" },
        { name: "渡口", type: "location" },
        { name: "漕帮", type: "faction" },
        { name: "秃鹫", type: "creature" },
      ],
    });
    expect(idx.get("陆沉舟")).toBe("character");
    expect(idx.get("渡口")).toBe("place");
    expect(idx.get("漕帮")).toBe("faction");
    // 生物按"人"处理：能对话、能点开，不是一件东西
    expect(idx.get("秃鹫")).toBe("character");
  });

  it("同一名字多处出现时，可靠度高的覆盖低的：背包物品 > 实体 > 世界书 > 人物名单", () => {
    const idx = buildHotspotIndex({
      characters: ["铜牌"],
      lore: [{ title: "铜牌", category: "history" }],
      entities: [{ name: "铜牌", type: "faction" }],
      items: [{ name: "铜牌" }],
    });
    expect(idx.get("铜牌")).toBe("item");
  });

  it("两字以下、纯数字、超长的一律不进表（否则满屏误标）", () => {
    const idx = buildHotspotIndex({
      characters: ["他", "你", "老黄", "123", "……", "一个特别特别特别长的封号名字"],
    });
    expect(idx.has("他")).toBe(false);
    expect(idx.has("123")).toBe(false);
    expect(idx.has("老黄")).toBe(true);
    expect(idx.has("一个特别特别特别长的封号名字")).toBe(false);
  });

  it("空输入不炸", () => {
    expect(buildHotspotIndex({}).size).toBe(0);
    expect(buildHotspotIndex({ characters: [], lore: [], entities: [], items: [] }).size).toBe(0);
  });
});

describe("渲染辅助", () => {
  it("长名先匹配（避免「茶楼」抢了「三更茶楼」）", () => {
    const idx = buildHotspotIndex({
      lore: [{ title: "三更茶楼", category: "geography", keys: ["三更茶楼", "茶楼"] }],
    });
    expect(hotspotNamesByLength(idx)[0]).toBe("三更茶楼");
  });

  it("每类都有中文标签（title 与无障碍用）", () => {
    expect(HOTSPOT_LABEL).toEqual({
      character: "人物",
      place: "地点",
      item: "物品",
      faction: "势力",
      other: "设定",
    });
  });

  it("isHotspotWorthy 只认有意义的短名", () => {
    expect(isHotspotWorthy("沈砚")).toBe(true);
    expect(isHotspotWorthy(" 沈砚 ")).toBe(true);
    expect(isHotspotWorthy("沈")).toBe(false);
    expect(isHotspotWorthy(null)).toBe(false);
    expect(isHotspotWorthy("　　")).toBe(false);
  });
});

describe("接线：页面用词典而不是纯字符串数组", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("构造带类型的 index，而不是热点名单数组", () => {
    expect(page).toContain("const hotspotIndex = buildHotspotIndex({");
    expect(page).not.toContain("const hotspotNames = [");
  });

  it("渲染时带 kind（颜色与线型靠它区分）", () => {
    expect(page).toContain("className={`game-hotspot game-hotspot-${kind}");
    expect(page).toContain("data-kind={kind}");
  });

  it("世界书面板拿得到 category（否则地名没法分色）", () => {
    const api = read("src/app/api/game/saga/[sagaId]/route.ts");
    expect(api).toContain("...(l.category ? { category: l.category } : {}),");
    const css = read("src/app/globals.css");
    for (const k of ["character", "place", "item", "faction", "other"]) {
      expect(css).toContain(`.game-hotspot-${k} {`);
    }
  });
});

/**
 * 标题前缀兜底（2026-11-27 真机）。
 *
 * 用户的派生本里 107 条世界书标题全是「势力人群 · 三层皮」这种写法，
 * category 空、keys 空、标题超过 12 字被长度上限过滤——结果整本书一个地名/势力都点不了，
 * 正文里 57 个热点全是同一个人名。
 */
describe("splitLoreTitle：从分组前缀里认出名字与类型", () => {
  it("「势力人群 · 三层皮」→ 势力，名字是「三层皮」", () => {
    expect(splitLoreTitle("势力人群 · 三层皮")).toEqual({
      head: "势力人群",
      name: "三层皮",
      prefixKind: "faction",
    });
  });

  it("没有前缀的标题原样返回，不猜", () => {
    expect(splitLoreTitle("三更茶楼")).toEqual({ head: "三更茶楼", name: "三更茶楼" });
  });

  it("长标题靠拆出来的名字进表（正文只会写「三垣江湖」，不会写整条标题）", () => {
    const idx = buildHotspotIndex({
      lore: [{ title: "势力人群 · 三垣江湖" }, { title: "地理风物 · 临江渡口" }],
    });
    expect(idx.get("三垣江湖")).toBe("faction");
    expect(idx.get("临江渡口")).toBe("place");
    // 超过 12 字的整条标题仍然被长度上限挡住
    const long = buildHotspotIndex({ lore: [{ title: "势力人群 · 一个特别特别长的封号" }] });
    expect(long.has("势力人群 · 一个特别特别长的封号")).toBe(false);
    expect(long.get("一个特别特别长的封号")).toBe("faction");
  });

  it("category 有值时不看前缀（显式分类优先）", () => {
    const idx = buildHotspotIndex({
      lore: [{ title: "势力人群 · 三垣江湖", category: "geography" }],
    });
    expect(idx.get("三垣江湖")).toBe("place");
  });

  it("前缀不认识就归设定，别硬塞成势力", () => {
    const idx = buildHotspotIndex({ lore: [{ title: "力量与代价 · 天机斗衡" }] });
    expect(idx.get("天机斗衡")).toBe("other");
  });
});
