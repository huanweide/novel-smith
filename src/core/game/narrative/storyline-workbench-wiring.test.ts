/**
 * 故事线工作台两条路 · 接线守卫（2026-11-29）
 *
 * 用户原话：
 *   ①「我给提示词，比如构建一条暗线，京城皇权争夺，然后 LLM 填充完整
 *      （不直接给结局，而是给出大致故事线、要素、涉及人物、发展脉络）」
 *   ②「我不需要给任何提示词，随着故事发展，自我发展进行线统计……在工作台，
 *      可选择倾向，多线交汇 / 慢节奏 / 核心主线」
 *
 * 钉的是「真的接上了」：
 *   倾向存不存得住、引擎读不读它、草稿里的要素/人物/脉络会不会落库、
 *   已完成会不会排到后面、脉络会不会被注入提示词。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStoryline } from "./ledger";
import { DEFAULT_WORLD_SETTINGS, normalizeWorldSettings } from "../npc-line";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("线的走法：存得住、读得到、进得了引擎", () => {
  it("默认核心主线，脏值不认", () => {
    expect(DEFAULT_WORLD_SETTINGS.lineStyle).toBe("core");
    expect(normalizeWorldSettings(null).lineStyle).toBe("core");
    expect(normalizeWorldSettings({ lineStyle: "乱写" }).lineStyle).toBe("core");
    expect(normalizeWorldSettings({ lineStyle: "weave" }).lineStyle).toBe("weave");
    // 合并保存时不能把别的世界开关冲掉
    expect(normalizeWorldSettings({ allLive: false, lineStyle: "slow" })).toMatchObject({
      allLive: false,
      lineStyle: "slow",
      chapterTitleStyle: "classic",
    });
  });

  it("引擎每轮把走法交给自长线（否则工作台选的那一档等于没选）", () => {
    const engine = read("src/core/game/game-engine.ts");
    // causality 改由抽取那一步统一读（2026-11-30，同一轮只解析一次账本），
    // 这里只剩 worldSettings；测的仍是「走法真的被读出来并交下去」。
    expect(engine).toContain("select: { worldSettings: true }");
    expect(engine).toContain("lineStyle: normalizeWorldSettings(prevSaga?.worldSettings).lineStyle");
    expect(engine).toContain("knownNames: (ctx.characters || [])");
    const sync = read("src/core/game/narrative/sync.ts");
    expect(sync).toContain("growLines(storylines");
    expect(sync).toContain('style: sig.lineStyle || "core"');
    // 势力/地名也要能成线：只统计人名的话，「盐铁改制」这类永远长不出来
    expect(sync).toContain("narrativeText.includes(c.title)");
  });

  it("API：GET 回走法，createLine 落要素/人物/脉络", () => {
    const route = read("src/app/api/game/saga/[sagaId]/narrative/route.ts");
    expect(route).toContain("lineStyle: normalizeWorldSettings((saga as any).worldSettings).lineStyle");
    expect(route).toContain("elements: body.elements && typeof body.elements === \"object\"");
    expect(route).toContain("cast: Array.isArray(body.cast)");
    expect(route).toContain("beats: Array.isArray(body.beats)");
  });
});

describe("账本字段：cast / beats 不写迁移，老存档照读", () => {
  it("新字段原样保留", () => {
    const s = normalizeStoryline({
      id: "sl_1",
      title: "东宫易储",
      cast: ["裴无咎", "", "裴无咎"],
      beats: [{ title: "御史台先动" }, { title: "" }, { title: "边军回京", content: "以勤王为名" }],
      events: [],
    })!;
    expect(s.cast).toEqual(["裴无咎"]);
    expect(s.beats?.map((b) => b.title)).toEqual(["御史台先动", "边军回京"]);
    expect(s.beats?.[1].content).toBe("以勤王为名");
  });

  it("老存档没有这两个键 → 不硬造空字段", () => {
    const s = normalizeStoryline({ id: "sl_2", title: "旧线", events: [] })!;
    expect(s.cast).toBeUndefined();
    expect(s.beats).toBeUndefined();
  });
});

describe("工作台：三选一 + 草稿带满 + 已完成收后面", () => {
  const wb = read("src/components/game/saga/StoryWorkbench.tsx");

  it("走法三选一在工作台里，并且写回世界设置", () => {
    expect(wb).toContain("nv-wb-style");
    expect(wb).toContain("LINE_STYLE_LABEL");
    expect(wb).toContain("world: { lineStyle: next }");
    expect(wb).toContain('["core", "weave", "slow"]');
  });

  it("草稿卡显示要素 / 涉及人物 / 发展脉络，「留下」时一起落库", () => {
    expect(wb).toContain("nv-wb-draft-cast");
    expect(wb).toContain("nv-wb-draft-el");
    expect(wb).toContain("nv-wb-draft-beats");
    expect(wb).toContain("elements: d.elements || {}");
    expect(wb).toContain("cast: d.cast || []");
    expect(wb).toContain("beats: d.beats || []");
  });

  it("已完结收在底部，默认收起", () => {
    expect(wb).toContain("sortLinesForWorkbench");
    expect(wb).toContain("doneOpen");
    expect(wb).toContain("收起已完结");
  });

  it("详情页把「发展脉络」和「已发生」分开摆", () => {
    expect(wb).toContain("nv-wb-beats");
    expect(wb).toContain("还没发生 · 只给走向，不写结局");
    expect(wb).toContain("涉及人物：");
  });

  it("只有标题的线也能让 AI 填清楚：先预览，再补空白", () => {
    expect(wb).toContain("AI 补全本条线");
    expect(wb).toContain('action: "draftLineDetail"');
    expect(wb).toContain('action: "applyLineDetail"');
    expect(wb).toContain("AI 补的内容");
    expect(wb).toContain("只补空白，已写的不动");
    const route = read("src/app/api/game/saga/[sagaId]/narrative/route.ts");
    expect(route).toContain('case "draftLineDetail"');
    expect(route).toContain('case "applyLineDetail"');
    expect(route).toContain("mergeLineDetail(");
  });
});

describe("脉络要能进正文，不然只是界面装饰", () => {
  const ctx = read("src/core/game/narrative/context.ts");

  it("提示词里有涉及人物与脉络，并写明可以偏离、不许提前写结局", () => {
    expect(ctx).toContain("涉及人物：");
    expect(ctx).toContain("发展脉络（还没发生，只作走向参考，可以偏离；不要据此提前写结局）");
  });

  it("样式与字段在正本里都有出处", () => {
    expect(read("src/app/globals.css")).toContain(".nv-wb-style-opts button.on");
    expect(read("src/core/game/narrative/types.ts")).toContain("LINE_STYLE_HINT");
  });
});
