/**
 * 势力卡的字段与「主要人物」接线（2026-11-29）
 *
 * 用户口径：「势力也是填表卡只是单独出来的一部分，势力内容的话要把整体势力说清楚，
 * 其中人物，宗旨，活动区域，特殊之处等，参考世界卡的填写即可」。
 *
 * 另有一条结构口径：「抽屉那个势力页删掉」——它读会话实体，实测跑 15 轮 0 条，
 * 即使有也只有名字、不能点不能改，AI 只拿到名字。势力只有一个家：世界卡的势力阵营。
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_BY_KEY, buildCardContent, factionFigures } from "./world-modules";
import { CARD_CONTENT_CAP, patchCard, registerCard } from "@/core/game/narrative/worldcard";
import type { SagaWorldCard } from "@/core/game/narrative/types";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("势力卡的字段", () => {
  const mod = MODULE_BY_KEY.get("faction")!;

  it("用户点名的四样都在：人物 / 宗旨 / 活动区域 / 特殊之处", () => {
    const labels = mod.fields.map((f) => f.label);
    expect(labels).toContain("主要人物");
    expect(labels).toContain("宗旨");
    expect(labels).toContain("活动区域");
    expect(labels).toContain("特殊之处");
    // 只有四项是不够写清一个势力的（那正是改造前的样子）
    expect(mod.fields.length).toBeGreaterThanOrEqual(7);
  });

  it("类型 · 宗旨 · 区域 排在最前——提示词每条只截前 80 字", () => {
    expect(mod.fields.slice(0, 3).map((f) => f.label)).toEqual(["类型", "宗旨", "活动区域"]);
  });

  it("综述卡（九宗四家）有「包含哪些势力」，单个势力可以留空", () => {
    expect(mod.fields.map((f) => f.label)).toContain("包含哪些势力");
  });

  it("按字段拼出来的正文带【主要人物】行，界面据此才点得开人物卡", () => {
    const content = buildCardContent(mod.fields, {
      type: "宗门",
      creed: "以剑证道",
      territory: "北境照夜山",
      figures: "裴烬、苏问渠",
    });
    expect(content).toContain("【类型】宗门");
    expect(content).toContain("【主要人物】裴烬、苏问渠");
    expect(factionFigures(content)).toEqual(["裴烬", "苏问渠"]);
  });

  it("老卡（一整段、没有分栏）不会凭空冒出人名", () => {
    expect(factionFigures("天机阁是中立情报组织，阁主无人见过真容。")).toEqual([]);
  });

  it("同一个名字不重复列，过短/过长的碎片剔掉", () => {
    expect(factionFigures("【主要人物】裴烬、裴烬、甲、这个名字明显太长不像人名了吧")).toEqual(["裴烬"]);
  });
});

describe("正文上限：500 → 1200", () => {
  it("势力要写七段，500 字写不下", () => {
    expect(CARD_CONTENT_CAP).toBeGreaterThanOrEqual(1000);
  });

  it("800 字的势力卡存进去不丢字（提示词侧仍只取前 80 字）", () => {
    const long = "宗".repeat(800);
    const created = registerCard([], { title: "照夜剑宗", category: "faction", content: long, source: "player", round: 1 });
    const card = created.added as SagaWorldCard;
    expect(card.content.length).toBe(800);
    const patched = patchCard(created.cards, card.id, { content: "剑".repeat(1100) });
    expect(patched[0].content.length).toBe(1100);
  });
});

describe("抽屉里不再有骗子页签", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("没有「势力」页签——它读的实体表实测永远空", () => {
    expect(page).not.toContain('key: "factions"');
    expect(page).not.toContain("涉及势力");
  });

  it("伏笔抽屉能直接记录、追查、生成线和销账，不再只是说明页", () => {
    const causal = read("src/components/game/saga/CausalityDrawerPanel.tsx");
    expect(page).toContain("<CausalityDrawerPanel");
    expect(page).toContain("onPursue={(item)");
    expect(causal).toContain("记录伏笔");
    expect(causal).toContain("接着查");
    expect(causal).toContain("生成故事线");
    expect(causal).toContain("标记已了");
    expect(causal).toContain('action: "addSeed"');
    expect(causal).toContain('action: "closeSeed"');
    expect(page).not.toContain("已了 · 回响的果");
    expect(page).not.toContain("zm-cause-active");
  });

  it("点入口落在工作台的因果页签（不是先落到总纲让人自己找）", () => {
    expect(page).toContain('setStoryTab("causal")');
    expect(page).toContain("initialTab={storyTab}");
  });
});
