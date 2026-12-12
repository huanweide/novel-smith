import { describe, expect, it } from "vitest";
import { emptyLedger } from "./ledger";
import { playerSafeLedger, playerSafeSeeds } from "./visibility";
import type { SagaStoryline } from "./types";
import type { CausalitySeed } from "../types";

function line(id: string, visibility: "open" | "hidden"): SagaStoryline {
  return {
    id, type: "main", title: id === "dark" ? "暗线真相" : "明线", description: "",
    status: "active", order: 0, sevenElements: { origin: "", process: "", result: "" },
    events: [], createdRound: 1, updatedRound: 1, visibility,
  };
}

describe("普通视角叙事账本脱敏", () => {
  it("过滤暗线、暗线伏笔、关联历史与基于全账的导演建议", () => {
    const ledger = emptyLedger();
    ledger.storylines = [line("light", "open"), line("dark", "hidden")];
    ledger.commitments = [
      {
        id: "c-light", description: "明线伏笔", source: "player", priority: "medium", status: "pending",
        ratio: 0, closureConditions: [], entityIds: [], statusHistory: [], plantedRound: 1, lineId: "light",
      },
      {
        id: "c-dark", linkedSeedId: "seed-dark", description: "暗线阴谋", source: "causality", priority: "high",
        status: "pending", ratio: 0, closureConditions: [], entityIds: [], statusHistory: [], plantedRound: 1, lineId: "dark",
      },
    ];
    ledger.history = [
      {
        id: "h-light", title: "明线大事", detail: "", agoYears: 0, category: "main", importance: "normal",
        participants: [], source: "player", lineId: "light", createdAt: 1, updatedAt: 1,
      },
      {
        id: "h-dark", title: "暗线大事", detail: "不能让玩家看见", agoYears: 0, category: "main", importance: "major",
        participants: [], source: "player", lineId: "dark", createdAt: 1, updatedAt: 1,
      },
    ];
    ledger.director = {
      summary: "导演知道暗线阴谋", pace: "push", nextMove: "揭晓暗线真相",
      focusCommitmentIds: ["c-dark"], avoid: [], generatedAt: 1, source: "ai",
    };
    const safe = playerSafeLedger(ledger, { chapterIndex: 2, round: 2 });
    expect(safe.storylines.map((s) => s.id)).toEqual(["light"]);
    expect(safe.commitments.map((c) => c.id)).toEqual(["c-light"]);
    expect(safe.history?.map((h) => h.id)).toEqual(["h-light"]);
    expect(safe.director?.nextMove).not.toContain("暗线");
    expect(safe.director?.focusCommitmentIds).not.toContain("c-dark");
  });

  it("隐藏线的因果种子不会从旧因果段泄露", () => {
    const ledger = emptyLedger();
    ledger.storylines = [line("dark", "hidden")];
    ledger.commitments = [{
      id: "c-dark", linkedSeedId: "seed-dark", description: "暗线", source: "causality", priority: "high",
      status: "pending", ratio: 0, closureConditions: [], entityIds: [], statusHistory: [], plantedRound: 1, lineId: "dark",
    }];
    const seeds = [
      { id: "seed-dark", type: "仇怨", subject: "神秘人", description: "暗线真相", plantedRound: 1, triggered: false },
      { id: "seed-light", type: "羁绊", subject: "苏晚晴", description: "旧恩", plantedRound: 1, triggered: false },
    ] as CausalitySeed[];
    expect(playerSafeSeeds(seeds, ledger).map((s) => s.id)).toEqual(["seed-light"]);
  });
});
