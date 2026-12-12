/**
 * P0-c 判别测试：玩家在正文里说要花时间的事，必须登记成 PendingAction
 * 用户原话「杀人第一轮绝不写他死了」「不能虚空成功」。
 */
import { describe, it, expect } from "vitest";
import { detectPlayerIntent, MIN_ROUNDS, normalizeActions } from "./world-actions";

const base = { actor: "林舟", round: 3, seed: 11, known: ["苏绾", "陈伯", "清河山"] };

describe("detectPlayerIntent：宁可漏报，不可误报", () => {
  it("「我去杀了苏绾」→ 登记 kill，且等待轮数不小于 MIN_ROUNDS.kill", () => {
    const a = detectPlayerIntent({ ...base, text: "我去杀了苏绾" });
    expect(a).not.toBeNull();
    expect(a!.kind).toBe("kill");
    expect(a!.target).toBe("苏绾");
    expect(a!.requireRounds).toBeGreaterThanOrEqual(MIN_ROUNDS.kill);
    expect(a!.dueRound).toBeGreaterThan(base.round);
    expect(a!.status).toBe("waiting");
  });

  it("「前往清河山」→ travel，目标取地名", () => {
    const a = detectPlayerIntent({ ...base, text: "连夜前往清河山" });
    expect(a?.kind).toBe("travel");
    expect(a?.target).toBe("清河山");
  });

  it("没有明确动作词 → 不登记（正文照旧走尝试律）", () => {
    expect(detectPlayerIntent({ ...base, text: "我看着苏绾，没说话" })).toBeNull();
  });

  it("有动作词但没有已知目标 → 不登记（不替玩家猜「那个谁」）", () => {
    expect(detectPlayerIntent({ ...base, text: "我要杀了那个人" })).toBeNull();
  });

  it("自己当目标 → 不登记", () => {
    expect(detectPlayerIntent({ ...base, text: "我杀了林舟" })).toBeNull();
  });

  it("登记的 action 经存档 normalize 后还在（刷新不丢）", () => {
    const a = detectPlayerIntent({ ...base, text: "做掉陈伯" })!;
    const restored = normalizeActions([a]);
    expect(restored).toHaveLength(1);
    expect(restored[0].kind).toBe("kill");
    expect(restored[0].target).toBe("陈伯");
  });
});

describe("接线闸门：引擎必须把玩家意图落进 actions", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(__dirname, "../../..");

  it("game-engine 调 detectPlayerIntent，并把它并进 extForWrite.actions", () => {
    const src = fs.readFileSync(path.join(root, "src/core/game/game-engine.ts"), "utf8");
    expect(src).toMatch(/detectPlayerIntent/);
    // playerIntent 必须真的并进 mergedActions，且 mergedActions 被 extForWrite 用上
    expect(src).toMatch(/mergedActions\s*=\s*playerIntent\s*\?/);
    expect(src).toMatch(/actions:\s*mergedActions/);
  });
});