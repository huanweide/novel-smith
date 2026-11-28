import { describe, it, expect } from "vitest";
import { EMPTY_TREE, getAtPath, hashTree } from "./world-tree";
import { validateDelta, applyDelta, applyDeltas, ruleGate, checkEnding, type WorldRule, type StateDelta } from "./world-pdva";

/**
 * 野心内核 F2+F8 判别测试：PDVA 三关 + 玩家法则终局。
 * 核心判据："Invalid deltas are rejected before any state change"——任一关不过，树原样返回。
 */

const d = (over: Partial<StateDelta>): StateDelta => ({
  path: "player.位置", op: "set", value: "东市", actor: "player", round: 5, ...over,
});

describe("PDVA 三关", () => {
  it("SchemaOK：空路径 / set 无值 / 坏操作 全拒", () => {
    expect(validateDelta(d({ path: "" }))[0].ok).toBe(false);
    expect(validateDelta(d({ value: undefined }))[0].ok).toBe(false);
    expect(validateDelta(d({ op: "patch" as unknown as "set" }))[0].ok).toBe(false);
  });

  it("PermOK：player 不能写世界，npc 只能写自己名下", () => {
    const r1 = validateDelta(d({ path: "world.天气", value: "雨" }))[1];
    expect(r1.ok).toBe(false);
    expect(r1.reason).toContain("不能写");

    const r2 = validateDelta(d({ actor: "npc.苏绾", path: "npc.苏绾.place", value: "北渡口" }))[1];
    expect(r2.ok).toBe(true);

    const r3 = validateDelta(d({ actor: "npc.苏绾", path: "npc.陈伯.place", value: "北渡口" }))[1];
    expect(r3.ok).toBe(false);

    const r4 = validateDelta(d({ actor: "world", path: "world.任何", value: 1 }))[1];
    expect(r4.ok).toBe(true);
  });

  it("RuleOK：forbid 法则命中路径或值文本即拒", () => {
    const rules: WorldRule[] = [{ id: "r1", text: "这局没有飞剑", scope: "forbid", pattern: "飞剑" }];
    expect(ruleGate(rules, d({ value: "他祭出一柄飞剑" })).ok).toBe(false);
    expect(ruleGate(rules, d({ value: "他提刀上前" })).ok).toBe(true);
  });

  it("applyDelta：任一关不过树原样返回（rejected before any state change）", () => {
    const rules: WorldRule[] = [{ id: "r1", text: "无飞剑", scope: "forbid", pattern: "飞剑" }];
    const t0 = setPath(EMPTY_TREE);
    const r = applyDelta(t0, d({ value: "飞剑出鞘" }), rules);
    expect(r.ok).toBe(false);
    expect(r.tree).toEqual(t0);
    expect(r.gates.find((g) => g.gate === "RuleOK")!.ok).toBe(false);
  });

  it("applyDelta：三关全过才落树，节点带出处", () => {
    const r = applyDelta(EMPTY_TREE, d({}));
    expect(r.ok).toBe(true);
    expect(getAtPath(r.tree, "player.位置")).toBe("东市");
    expect(r.tree.nodes["player.位置"].updatedBy).toBe("player");
    expect(r.tree.nodes["player.位置"].updatedRound).toBe(5);
  });

  it("applyDeltas 原子：一条坏整批不动", () => {
    const t0 = setPath(EMPTY_TREE);
    const r = applyDeltas(t0, [d({ path: "player.位置", value: "北渡口" }), d({ actor: "npc.苏绾", path: "world.天气", value: "雨" })]);
    expect(r.ok).toBe(false);
    expect(r.tree).toEqual(t0);
  });
});

describe("F8 玩家法则终局", () => {
  it("win 法则的 pattern 出现在树内容里 → 赢", () => {
    const rules: WorldRule[] = [{ id: "w1", text: "成为剑仙算赢", scope: "win", pattern: "剑仙" }];
    const tree = applyDelta(EMPTY_TREE, d({ path: "player.境界", value: "剑仙", actor: "world" })).tree;
    const v = checkEnding(rules, tree);
    expect(v.ended).toBe(true);
    expect(v.verdict).toBe("win");
    expect(v.rule?.id).toBe("w1");
  });

  it("lose 法则先判 win 后判 lose；没命中不终局", () => {
    const rules: WorldRule[] = [
      { id: "l1", text: "身死算输", scope: "lose", pattern: "气绝" },
    ];
    const empty = checkEnding(rules, EMPTY_TREE);
    expect(empty.ended).toBe(false);
    const tree = applyDelta(EMPTY_TREE, d({ path: "player.状态", value: "气绝身亡", actor: "world" })).tree;
    expect(checkEnding(rules, tree).verdict).toBe("lose");
  });
});

function setPath(t: typeof EMPTY_TREE) {
  return applyDelta(t, d({ path: "seed.存在", value: true, actor: "world" })).tree;
}
