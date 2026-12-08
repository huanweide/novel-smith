import { describe, expect, it } from "vitest";
import { expireOffers, makeOffer, markOfferOutcome, matchFulfilledOffers, normalizeOffers } from "./world-offer";
import { applyChatDelta } from "./chat-delta";
import type { GameItem } from "./types";

describe("Phase 5: world-offer & chat-delta offer", () => {
  const items: GameItem[] = [
    { name: "青锋剑", quantity: 1, category: "equipment", source: "随身", acquiredRound: 1, owner: "林舟" },
    { name: "玄铁令", quantity: 1, category: "quest", source: "拾取", acquiredRound: 2, owner: "主角" },
  ];

  it("makeOffer 校验真持有：防空手套，真持有才入意图账", () => {
    const fake = makeOffer({ npc: "林舟", dir: "give", item: "屠龙刀", round: 3, seed: 1, items, playerName: "主角" });
    expect(fake.offer).toBeNull();
    expect(fake.reason).toContain("并没有");

    const okGive = makeOffer({ npc: "林舟", dir: "give", item: "青锋剑", note: "赠予防身", round: 3, seed: 1, items, playerName: "主角" });
    expect(okGive.offer?.status).toBe("pending");
    expect(okGive.offer?.expireRound).toBe(6);

    const okWant = makeOffer({ npc: "林舟", dir: "want", item: "玄铁令", round: 3, seed: 1, items, playerName: "主角" });
    expect(okWant.offer?.dir).toBe("want");
  });

  it("chat-delta offer 只落意图账，绝不改背包，且拒绝泛称", () => {
    const res = applyChatDelta({
      delta: { mood: "慷慨", toward: 3, offer: { item: "青锋剑", dir: "give", note: "送你" } },
      speaker: "林舟",
      viewer: "主角",
      round: 4,
      seed: 1,
      items,
    });
    expect(res.offers).toHaveLength(1);
    expect(res.offers[0].item).toBe("青锋剑");
    expect(res.notes.some((n) => n.includes("青锋剑"))).toBe(true);

    const bad = applyChatDelta({
      delta: { mood: "平静", toward: 1, offer: { item: "一把刀", dir: "give" } },
      speaker: "林舟",
      viewer: "主角",
      round: 4,
      seed: 1,
      items,
    });
    expect(bad.offers).toHaveLength(0);
    expect(bad.rejected.some((r) => r.item.startsWith("offer:"))).toBe(true);
  });

  it("expireOffers / markOfferOutcome / matchFulfilledOffers 六态流转", () => {
    const o1 = makeOffer({ npc: "林舟", dir: "give", item: "青锋剑", round: 3, seed: 1, items })!.offer!;
    const o2 = makeOffer({ npc: "苏绾", dir: "want", item: "玄铁令", round: 2, seed: 2, items })!.offer!;

    const matched = matchFulfilledOffers(
      [o1, o2],
      [{ operation: "gain", name: "青锋剑", quantity: 1, owner: "主角" }],
      "主角"
    );
    expect(matched.fulfilled).toHaveLength(1);
    expect(matched.offers.find((x) => x.id === o1.id)?.status).toBe("fulfilled");

    const declined = markOfferOutcome(matched.offers, { id: o2.id, status: "declined" });
    expect(declined.find((x) => x.id === o2.id)?.status).toBe("declined");

    const o3 = makeOffer({ npc: "老黄", dir: "give", item: "残图", round: 1, seed: 3 })!.offer!;
    const expired = expireOffers([o3], 5);
    expect(expired[0].status).toBe("expired");
    expect(normalizeOffers(expired)).toHaveLength(1);
  });
});
