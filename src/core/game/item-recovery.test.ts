import { describe, expect, it } from "vitest";
import { recoveredPlayerItemChanges } from "./item-recovery";
import type { SemanticChange } from "./narrative/semantic";

const change = (patch: Partial<SemanticChange>): SemanticChange => ({
  kind: "item",
  who: "储物袋",
  field: "持有者",
  to: "沈砚",
  evidence: "你把储物袋挂在腰间",
  ...patch,
});

describe("recoveredPlayerItemChanges —— 只补有证据的玩家到手物品", () => {
  it("持有者明确转为玩家时补一条 gain，并使用真实扮演者名", () => {
    const out = recoveredPlayerItemChanges({
      changes: [change({})],
      playerName: "沈砚",
      knownItemNames: ["储物袋", "令牌"],
    });
    expect(out).toEqual([
      { operation: "gain", name: "储物袋", quantity: 1, owner: "沈砚", category: "other" },
    ]);
  });

  it("接受“主角/我”作为玩家占位，但不把 NPC 持有算给玩家", () => {
    const mine = recoveredPlayerItemChanges({
      changes: [change({ to: "主角" })],
      playerName: "沈砚",
      knownItemNames: ["储物袋"],
    });
    const npc = recoveredPlayerItemChanges({
      changes: [change({ to: "周恒" })],
      playerName: "沈砚",
      knownItemNames: ["储物袋"],
    });
    expect(mine).toHaveLength(1);
    expect(npc).toHaveLength(0);
  });

  it("对话里提到丹方不等于到手；不是持有者字段或已存在都不补", () => {
    const mentioned = recoveredPlayerItemChanges({
      changes: [change({ who: "筑基丹方", field: "内容", to: "需要三味主药" })],
      playerName: "沈砚",
      knownItemNames: ["筑基丹方"],
    });
    const fresh = recoveredPlayerItemChanges({
      changes: [change({ who: "筑基丹方", to: "沈砚", evidence: "你把筑基丹方收进怀里" })],
      playerName: "沈砚",
      knownItemNames: [],
    });
    const existing = recoveredPlayerItemChanges({
      changes: [change({})],
      playerName: "沈砚",
      knownItemNames: ["储物袋"],
      existingNames: ["储物袋"],
    });
    expect(mentioned).toHaveLength(0);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].name).toBe("筑基丹方");
    expect(existing).toHaveLength(0);
  });

  it("被明确拦下或原文没有完成式交接证据时不补", () => {
    const blocked = recoveredPlayerItemChanges({
      changes: [change({})], playerName: "沈砚", knownItemNames: ["储物袋"], blocked: true,
    });
    const noEvidence = recoveredPlayerItemChanges({
      changes: [change({ evidence: "周恒冷笑着按住储物袋，不让你碰" })],
      playerName: "沈砚", knownItemNames: ["储物袋"],
    });
    expect(blocked).toHaveLength(0);
    expect(noEvidence).toHaveLength(0);
  });

  it("枯枝等无价值杂物不补", () => {
    const out = recoveredPlayerItemChanges({
      changes: [change({ who: "枯枝" })],
      playerName: "沈砚",
      knownItemNames: ["枯枝"],
    });
    expect(out).toHaveLength(0);
  });
});
