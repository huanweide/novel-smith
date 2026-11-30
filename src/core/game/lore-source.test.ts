import { describe, it, expect } from "vitest";
import { pickSagaLore, SAGA_GEO_FLOOR } from "./lore-source";
import type { SagaWorldCard } from "./narrative/types";

/**
 * 游戏本「这一轮带哪几条世界设定」（2026-11-28）。
 *
 * 改造前是「项目世界书 + 账本世界卡」两路同时灌：玩家在面板上改一张卡，
 * AI 用的还是项目里那条旧的。这里的核心断言只有一句：
 * **账本有内容就只认账本，账本空才回落到素材。**
 */

const card = (p: Partial<SagaWorldCard> & { title: string }): SagaWorldCard => ({
  id: `id_${p.title}`,
  title: p.title,
  category: p.category ?? "custom",
  keys: p.keys ?? [p.title],
  content: p.content ?? "",
  depth: p.depth ?? 3,
  enabled: p.enabled ?? true,
  reviewStatus: p.reviewStatus ?? "approved",
  createdRound: 1,
  source: p.source ?? "import",
});

describe("账本是唯一来源", () => {
  it("账本有卡 → 只认账本，素材兜底被忽略", () => {
    const ledger = [card({ title: "天临城", category: "geography", depth: 2 })];
    const fallback = [card({ title: "旧版本的天临城", category: "geography", depth: 2 })];
    const r = pickSagaLore(ledger, fallback, "走进天临城");
    expect(r.from).toBe("ledger");
    expect(r.cards.map((c) => c.title)).toContain("天临城");
    expect(r.cards.map((c) => c.title)).not.toContain("旧版本的天临城");
  });

  it("账本空 → 回落到素材，并标明来源", () => {
    const fallback = [card({ title: "人族", category: "creature", depth: 2 })];
    const r = pickSagaLore([], fallback, "随便看看");
    expect(r.from).toBe("materials");
    expect(r.cards.map((c) => c.title)).toEqual(["人族"]);
  });

  it("两边都空 → 空数组，不抛错", () => {
    const r = pickSagaLore(null, undefined, "");
    expect(r.cards).toEqual([]);
    expect(r.from).toBe("materials");
  });
});

describe("地名词表兜底", () => {
  it("常驻位被占满时，geography 仍然补进来（此刻在哪不能靠运气）", () => {
    const ledger = [
      // 10 条占满常驻位的非地理设定
      ...Array.from({ length: 10 }, (_, i) => card({ title: `势力${i}`, category: "faction", depth: 2 })),
      card({ title: "临江渡", category: "geography", depth: 2 }),
    ];
    const r = pickSagaLore(ledger, [], "往东走", { max: 10, residentMax: 6, geoFloor: 3 });
    expect(r.cards.map((c) => c.title)).toContain("临江渡");
    expect(r.geoFilled).toBe(1);
  });

  it("已经选进来的地理不重复补", () => {
    const ledger = [card({ title: "临江渡", category: "geography", depth: 2 })];
    const r = pickSagaLore(ledger, [], "", { max: 10, residentMax: 6 });
    expect(r.cards.filter((c) => c.title === "临江渡")).toHaveLength(1);
    expect(r.geoFilled).toBe(0);
  });

  it("地理兜底也有上限，不会把整本地名录灌进去", () => {
    const ledger = Array.from({ length: 20 }, (_, i) =>
      card({ title: `第${i}渡`, category: "geography", depth: 3, keys: [`不会命中${i}`] }),
    );
    const r = pickSagaLore(ledger, [], "一句都不命中的话", { max: 5, residentMax: 3 });
    const geo = r.cards.filter((c) => c.category === "geography");
    expect(geo.length).toBeLessThanOrEqual(5 + SAGA_GEO_FLOOR);
  });

  it("待审 / 停用的地理不补——没确认的不该偷偷进提示词", () => {
    const ledger = [
      card({ title: "待审地名", category: "geography", depth: 3, reviewStatus: "pending", keys: ["不会命中"] }),
      card({ title: "停用地名", category: "geography", depth: 3, enabled: false, keys: ["不会命中"] }),
    ];
    const r = pickSagaLore(ledger, [], "一句都不命中的话", { max: 5 });
    expect(r.cards).toEqual([]);
    expect(r.geoFilled).toBe(0);
  });
});
