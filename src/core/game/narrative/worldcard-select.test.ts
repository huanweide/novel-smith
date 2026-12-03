import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { selectCardsForContext, registerCard, approvedCards, selectByDepthKeys, loreResidentDepth, withLoreDepth } from "./worldcard";
import type { SagaWorldCard } from "./types";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

function card(p: Partial<SagaWorldCard> & { title: string }): SagaWorldCard {
  return {
    id: p.title,
    title: p.title,
    category: "custom",
    keys: p.keys || [p.title],
    content: p.content || "",
    depth: p.depth ?? 3,
    enabled: p.enabled ?? true,
    reviewStatus: p.reviewStatus ?? "approved",
    createdRound: p.createdRound ?? 1,
    source: p.source ?? "player",
  } as SagaWorldCard;
}

/**
 * 世界卡 keys/depth 的真实触发（2026-11-26）。
 * 此前 depth 只参与排序、keys 没人读，20 张之后直接截断——
 * 「写进设定的东西 AI 到底用不用」全靠运气。
 */
describe("世界卡选卡 · depth/keys 真的生效", () => {
  it("常驻（depth≤2）每轮都带，不看文本", () => {
    const cards = [card({ title: "临江渡", depth: 2 })];
    expect(selectCardsForContext(cards, "完全无关的一句话").map((c) => c.title)).toEqual(["临江渡"]);
  });

  it("触发（depth≥3）只有文本提到才带", () => {
    const cards = [
      card({ title: "断桥", depth: 3, keys: ["断桥", "裴无咎"] }),
      card({ title: "归墟社", depth: 3 }),
    ];
    expect(selectCardsForContext(cards, "我去断桥看看").map((c) => c.title)).toEqual(["断桥"]);
    // 命中 keys 里的别名同样算
    expect(selectCardsForContext(cards, "找裴无咎").map((c) => c.title)).toEqual(["断桥"]);
    expect(selectCardsForContext(cards, "今天天气不错")).toEqual([]);
  });

  it("常驻优先、总数封顶", () => {
    const cards = [
      ...Array.from({ length: 5 }, (_, i) => card({ title: `地基${i}`, depth: 1 })),
      ...Array.from({ length: 20 }, (_, i) => card({ title: `触发${i}`, depth: 3, keys: ["断桥"] })),
    ];
    const got = selectCardsForContext(cards, "断桥", { max: 8 });
    expect(got).toHaveLength(8);
    expect(got.slice(0, 5).every((c) => c.depth === 1)).toBe(true);
  });

  /**
   * 常驻自己也要留出触发位（2026-11-28）。
   *
   * 素材池整库继承后，一本写了一百多条设定的书里光「地理」就几十条常驻。
   * 若常驻全带，`slice(0, max)` 会把触发位吃干净——玩家说「去断桥」，
   * 那条断桥旧事反而进不来。这不是"少注入了几条"，是功能看着在跑其实一半没接上。
   */
  it("常驻超配额时收在 residentMax 内，把位置让给本轮提到的触发卡", () => {
    const cards = [
      ...Array.from({ length: 20 }, (_, i) => card({ title: `州志${i}`, depth: 2 })),
      card({ title: "断桥旧事", depth: 3, keys: ["断桥"] }),
    ];
    const got = selectCardsForContext(cards, "去断桥", { max: 6, residentMax: 4 });
    expect(got).toHaveLength(5);
    expect(got.filter((c) => c.depth === 2)).toHaveLength(4);
    expect(got.map((c) => c.title)).toContain("断桥旧事");
  });

  it("常驻内部也重排：本轮文本提到的常驻排前面", () => {
    const cards = [
      card({ title: "无关甲", depth: 2 }),
      card({ title: "天临城", depth: 2 }),
      card({ title: "无关乙", depth: 2 }),
    ];
    const got = selectCardsForContext(cards, "我在天临城", { max: 2, residentMax: 2 });
    expect(got.map((c) => c.title)).toEqual(["天临城", "无关甲"]);
  });

  it("不传 residentMax 时行为不变（resident 全带，旧兼容）", () => {
    const cards = [
      ...Array.from({ length: 10 }, (_, i) => card({ title: `地基${i}`, depth: 1 })),
      card({ title: "断桥旧事", depth: 3, keys: ["断桥"] }),
    ];
    const got = selectCardsForContext(cards, "断桥", { max: 6 });
    expect(got).toHaveLength(6);
    expect(got.every((c) => c.depth === 1)).toBe(true);
  });

  it("未确认 / 停用的卡一律不带", () => {
    const cards = [
      card({ title: "待审", depth: 2, reviewStatus: "pending" }),
      card({ title: "停用", depth: 2, enabled: false }),
    ];
    expect(selectCardsForContext(cards, "待审 停用")).toEqual([]);
  });

  it("玩家手写的设定默认常驻（2），引擎自动登记的默认触发（3）", () => {
    const p = registerCard([], { title: "临江渡", source: "player", round: 1, approved: true });
    expect(p.added?.depth).toBe(2);
    const e = registerCard([], { title: "半页名册", source: "entity", round: 2 });
    expect(e.added?.depth).toBe(3);
  });

  it("接线：buildNarrativeContext 用选卡函数、engine 喂「处境 + 最近两轮」当票据", () => {
    const ctx = read("src/core/game/narrative/context.ts");
    expect(ctx).toContain("selectCardsForContext(ledger.worldCards, opts.text || \"\"");
    expect(ctx).not.toContain("approvedCards(ledger.worldCards).slice(0, 20)");
    const engine = read("src/core/game/game-engine.ts");
    // 票据不再只有正文：当前地点 + 身边人 + 身上物 也参与命中
    expect(engine).toContain("buildLoreTicketText(states as unknown as LoreTicketState[], { place: sagaPlace })");
    expect(engine).toContain("buildLoreTicketText(states as unknown as LoreTicketState[], { place: loreNodePlace })");
    expect(engine).toContain("text: recentText");
  });
});

/**
 * 小说章节游戏（node 路径）的世界书注入（2026-11-27）。
 *
 * 与游戏本同一个病、晚一天才修：`getApprovedLore(...take:15)` 裸截断，
 * 第 16 条起无论本轮提没提到都进不了提示词；`depth` 注释写着"≤2 常驻"却没人按它筛。
 * 现在两边共用 `selectByDepthKeys`——这里钉的是"共用同一份逻辑"，不是各写一份。
 */
describe("世界书选卡 · node 路径与游戏本共用一套", () => {
  type Lore = { title: string; content: string; keys: unknown; depth: number; insertionOrder: number };
  const lore = (p: Partial<Lore> & { title: string }): Lore => ({
    title: p.title,
    content: p.content || "",
    keys: p.keys ?? [p.title],
    depth: p.depth ?? 3,
    insertionOrder: p.insertionOrder ?? 50,
  });

  it("常驻条目不看文本都带；触发条目命中 keys 才带", () => {
    const pool = [
      lore({ title: "临江渡", depth: 2 }),
      lore({ title: "断桥旧事", depth: 3, keys: ["断桥", "裴无咎"] }),
      lore({ title: "归墟社", depth: 3 }),
    ];
    expect(selectByDepthKeys(pool, "无关的一句话").map((l) => l.title)).toEqual(["临江渡"]);
    expect(selectByDepthKeys(pool, "去断桥").map((l) => l.title)).toEqual(["临江渡", "断桥旧事"]);
    expect(selectByDepthKeys(pool, "找裴无咎").map((l) => l.title)).toEqual(["临江渡", "断桥旧事"]);
  });

  it("没写 depth 的条目按触发处理，不默认霸占上下文", () => {
    const pool = [{ title: "未标深度", content: "", keys: ["未标深度"], insertionOrder: 50 } as unknown as Lore];
    expect(selectByDepthKeys(pool, "随便") ).toEqual([]);
    expect(selectByDepthKeys(pool, "未标深度") ).toHaveLength(1);
  });

  it("封顶后常驻优先，不会被一堆命中的触发条目挤掉", () => {
    const pool = [
      lore({ title: "地基", depth: 1 }),
      ...Array.from({ length: 30 }, (_, i) => lore({ title: `杂物${i}`, depth: 3, keys: ["断桥"] })),
    ];
    const got = selectByDepthKeys(pool, "断桥", { max: 6 });
    expect(got).toHaveLength(6);
    expect(got[0].title).toBe("地基");
  });

  /**
   * 兜底（2026-11-27 真数据暴露）：三垣江湖 12 条世界书全是 depth 3，
   * 玩家说「往东走」时一个专有名词都没有——严格"提到才带"等于设定全不注入。
   * 所以结果为空时按调用方排好的顺序补前 N 条。
   */
  it("一条都没命中时按 fallback 补底色；命中到了就不补", () => {
    const pool = [
      lore({ title: "三垣江湖总纲", depth: 3, insertionOrder: 100 }),
      lore({ title: "货币体系", depth: 3, insertionOrder: 30 }),
      lore({ title: "断桥旧事", depth: 3, keys: ["断桥"], insertionOrder: 80 }),
    ];
    // 没命中 + fallback 2 → 补前两条（调用方已按优先级降序排好）
    expect(selectByDepthKeys(pool, "往东走", { fallback: 2 }).map((l) => l.title)).toEqual([
      "三垣江湖总纲",
      "货币体系",
    ]);
    // 命中到了就只给命中，不动用兜底
    expect(selectByDepthKeys(pool, "去断桥", { fallback: 2 }).map((l) => l.title)).toEqual(["断桥旧事"]);
    // 不传 fallback 时行为不变（严格触发）
    expect(selectByDepthKeys(pool, "往东走")).toEqual([]);
  });

  it("接线：三处取世界书都取全再选（回合 / node / 开局），且都按优先级降序、命中为空有兜底", () => {
    const engine = read("src/core/game/game-engine.ts");
    // 不再裸截断：take:15 全清
    expect(engine).not.toMatch(/getApprovedLore\([\s\S]{0,60}take: 15/);
    /**
     * 2026-11-28 起只剩 **两处**（node 回合 / node 开局）：`insertionOrder: "desc"`。
     *
     * 游戏本那两处不再直接读小说项目世界书——它的世界设定只有一条来源：账本里的世界卡
     * （见 core/game/lore-source）。两路同时灌的结果是玩家在「世界」面板改了卡、
     * AI 用的还是项目里那条旧的，同一段设定还会被写两遍。
     * 钉死的是这个收敛，不是"少了两处"。
     */
    expect(engine.match(/insertionOrder: "desc"/g)).toHaveLength(2);
    expect(engine).not.toMatch(/getApprovedLore\(prisma, saga\.projectId/);
    // 游戏本改走素材池：账本优先、账本空才现场构造
    expect(engine).toContain("sagaCardPool(");
    expect(engine).toContain("pickSagaLore(");
    expect(engine).toContain("skipWorldCards: true");
    // 同人信息差闸门（2026-12-03 改为渐进解锁）：正文选卡走「开局可知 + 触到才放行」，
    // 终局卡另加回合下限；开局那一轮仍是严格闸门，后期卡留作者窗。
    expect(engine).toContain("const loreForText = loreAll");
    expect(engine).toContain("isRevealUnlocked(l as { title?: unknown; keys?: unknown; content?: unknown }");
    expect(engine).toContain("recentText: loreTicket");
    expect(engine).toContain("round: loreRound");
    // 类型 → 常驻：力量体系/律令每轮都带，其余提到才带
    expect(engine).toContain("withLoreDepth(l as { category?: unknown; depth?: unknown }");
    expect(engine).toContain("selectByDepthKeys(loreForText, loreTicket, { max: 15, fallback: 3 })");
    expect(engine).toContain("const openingLorePool = loreEntries");
    expect(engine).toContain("const openingLore = selectByDepthKeys(");
    expect(engine).toContain("fallback: 5,");
    // 开局票据用「章节纲 + 玩家设定 + 前传简介 + 原正文开头」，不是裸取前 15 条
    expect(engine).toContain("const openingTicket = [");
    expect(engine).toContain("input.concept || \"\"");
  });

  it("接线：node 路径不再 take:15 截断，且真的调了选卡函数", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toMatch(/getApprovedLore\(prisma, projectId, \{\s*take: 200,/);
    expect(engine).toContain("selectByDepthKeys(loreForText, loreTicket, { max: 15, fallback: 3 })");
    expect(engine).not.toContain("getApprovedLore(prisma, projectId, { take: 15 })");
    // 三处（世界卡 / 世界书 / 小说正文）不许各写一份选法
    const wc = read("src/core/game/narrative/worldcard.ts");
    expect(wc).toContain("export function selectByDepthKeys");
    expect(wc).toContain("return selectByDepthKeys(approvedCards(cards), text, opts);");
  });
});

/**
 * 类型 → 常驻（2026-12-03，借 universal-lorebook-creator 的 constant 决策）。
 * 只借「类型决定要不要每轮都在」这一条：忘了就写错的世界运转规则必须常驻，
 * 具体的人/势力/物品提到才出现。geography 故意不常驻——开局另有全带旁路。
 */
describe("类型 → 常驻表", () => {
  it("力量体系/律令常驻，地理与势力不常驻", () => {
    expect(loreResidentDepth("power")).toBe(2);
    expect(loreResidentDepth("magic_system")).toBe(2);
    expect(loreResidentDepth("law")).toBe(2);
    expect(loreResidentDepth("Rule")).toBe(2);
    expect(loreResidentDepth("geography")).toBe(3);
    expect(loreResidentDepth("faction")).toBe(3);
    expect(loreResidentDepth("item")).toBe(3);
    expect(loreResidentDepth(null)).toBe(3);
  });

  it("只在 depth 还是默认值 3 时才折算，作者手调过的尊重原值", () => {
    expect(withLoreDepth({ category: "power", depth: 3 }).depth).toBe(2);
    expect(withLoreDepth({ category: "power", depth: 4 }).depth).toBe(4);
    expect(withLoreDepth({ category: "power", depth: 1 }).depth).toBe(1);
    expect(withLoreDepth({ category: "geography", depth: 3 }).depth).toBe(3);
  });

  it("常驻条目在没有关键词命中时也进池，触发条目必须命中", () => {
    const power = { title: "序列体系", keys: ["序列"], depth: 2 };
    const place = { title: "贝克兰德", keys: ["贝克兰德"], depth: 3 };
    const picked = selectByDepthKeys([power, place], "你沿着河走", { max: 10 });
    expect(picked.map((x) => x.title)).toEqual(["序列体系"]);
    expect(selectByDepthKeys([power, place], "雾都贝克兰德", { max: 10 }).map((x) => x.title)).toEqual([
      "序列体系",
      "贝克兰德",
    ]);
  });
});
