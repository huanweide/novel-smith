import { describe, expect, it } from "vitest";
import { equippedAtkBonus, establishRumor, noteRumor, promotableRumors } from "./world-rumor";
import { applyChatDelta } from "./chat-delta";
import { parseItemCardAnswer, upsertItemCard } from "./item-cards";
import { emptyExtensions, inheritCrossChapterMemory, parseExtensions, serializeExtensions } from "./session-extensions";

describe("Phase 6: world-rumor, item aura/effect & legacy save safety", () => {
  it("noteRumor 拒泛称与防刷；promotableRumors 软判断与每章 2 件安全阀", () => {
    const bad = noteRumor([], { item: "一把剑", what: "听说很强", from: "甲", round: 1 });
    expect(bad.entry).toBeNull();

    let list = noteRumor([], { item: "寒玉佩", what: "能镇压寒毒", from: "甲", round: 1, credence: "high" }).list;
    list = noteRumor(list, { item: "寒玉佩", what: "在甲身上", from: "乙", round: 2 }).list;
    expect(list[0].mentions).toBe(2);
    expect(list[0].credence).toBe("high");

    // 软判断：credence=high 且 mentions>=2 即可升格
    expect(promotableRumors(list, { chapterEstablished: 0, capPerChapter: 2, capPerTick: 1 })).toHaveLength(1);
    // 安全阀：本章已升格 2 件则拦截
    expect(promotableRumors(list, { chapterEstablished: 2, capPerChapter: 2, capPerTick: 1 })).toHaveLength(0);
  });

  it("chat-delta rumor 落地 itemRumors；establishRumor 幂等落据说体卡与 NPC hidden 背包", () => {
    const d1 = applyChatDelta({
      delta: { mood: "神秘", toward: 1, rumor: { item: "玄冥印", what: "据说藏在北境古墓", credence: "high" } },
      speaker: "沈青",
      viewer: "主角",
      round: 3,
      seed: 1,
    });
    expect(d1.itemRumors).toHaveLength(1);
    expect(d1.notes).toContain("他提起：玄冥印");

    const est1 = establishRumor({
      rumor: d1.itemRumors[0],
      worldCards: [],
      items: [],
      worldEvents: [],
      round: 4,
    });
    expect(est1.rumor.stage).toBe("established");
    expect(est1.worldCards[0].title).toBe("玄冥印");
    expect(est1.worldCards[0].aura).toBeUndefined(); // 初期不带 buff
    expect(est1.items[0]).toMatchObject({ name: "玄冥印", owner: "沈青", hidden: true, source: "传闻" });
    expect(est1.worldEvents).toHaveLength(1);

    // 幂等：重复执行不重复加背包
    const est2 = establishRumor({
      rumor: est1.rumor,
      worldCards: est1.worldCards,
      items: est1.items,
      worldEvents: est1.worldEvents,
      round: 5,
    });
    expect(est2.items).toHaveLength(1);
  });

  it("item-cards 解析 AURA / EFFECT 并写入 card.aura；equippedAtkBonus 汇总装备攻击加成", () => {
    const parsed = parseItemCardAnswer(
      [
        "WORTH|YES",
        "APPEARANCE|长剑|玄铁|幽蓝|古篆|完好",
        "VITAL|YES",
        "REPLACES|",
        "CONTENT|一柄极寒之剑",
        "AURA|不可丢弃，持有者易招惹北境妖修",
        "EFFECT|atk:+5",
      ].join("\n")
    );
    expect(parsed.aura).toContain("不可丢弃");
    expect(parsed.bound).toBe("不可丢弃");
    expect(parsed.effectAtk).toBe(5);

    const up = upsertItemCard([], {
      name: "寒渊剑",
      owner: "主角",
      content: parsed.content,
      appearance: parsed.appearance,
      vital: parsed.vital,
      aura: parsed.aura,
      round: 6,
    });
    expect(up.card.aura).toBe(parsed.aura);
    expect(up.card.content).toContain("不可丢弃");

    const atk = equippedAtkBonus(
      [
        { name: "寒渊剑", quantity: 1, category: "equipment", source: "拾取", acquiredRound: 6, owner: "主角", equipped: true, effect: { atk: 5 } },
        { name: "未装备匕首", quantity: 1, category: "equipment", source: "拾取", acquiredRound: 6, owner: "主角", equipped: false, effect: { atk: 3 } },
      ],
      "主角"
    );
    expect(atk).toBe(5);
  });

  it("老存档无新键时 parseExtensions / serializeExtensions 零破坏", () => {
    const legacy = parseExtensions({ causality: [], declaredFacts: [], goals: [] });
    expect(legacy).toEqual(emptyExtensions());
    expect(serializeExtensions(legacy)).toEqual(emptyExtensions());

    const carried = inheritCrossChapterMemory({
      itemRumors: [
        { name: "玄冥印", saidBy: ["沈青"], details: ["北境古墓"], mentions: 2, firstRound: 1, lastRound: 2, stage: "whisper" },
      ],
      rumorPromotedChapter: 2,
    });
    expect(carried.itemRumors).toHaveLength(1);
    expect(carried.rumorPromotedChapter).toBeUndefined();
  });
});
