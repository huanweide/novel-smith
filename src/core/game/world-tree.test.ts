import { describe, it, expect } from "vitest";
import {
  EMPTY_TREE, getAtPath, setAtPath, listPaths, hashTree,
  appendEvent, replay, verifyJournal, forkJournal,
} from "./world-tree";

/**
 * 野心内核 F1+F3 判别测试：状态树 + 事件溯源。
 * 判据来自野心企划：状态在模型外、哈希链可校验、全部状态可回放、日志可分叉。
 */

describe("world-tree 状态树（F1）", () => {
  it("setAtPath 不可变：返回新树，原树不动", () => {
    const t0 = EMPTY_TREE;
    const t1 = setAtPath(t0, "npc.苏绾.place", "东市", 3, "gm");
    expect(getAtPath(t1, "npc.苏绾.place")).toBe("东市");
    expect(getAtPath(t0, "npc.苏绾.place")).toBeUndefined();
    expect(t1.version).toBe(1);
  });

  it("每个节点带出处：谁写的、第几轮", () => {
    const t1 = setAtPath(EMPTY_TREE, "player.位置", "三更酒馆", 7, "player");
    expect(t1.nodes["player.位置"]).toEqual({ value: "三更酒馆", updatedRound: 7, updatedBy: "player" });
  });

  it("set undefined 等价删除；listPaths 按前缀过滤且有序", () => {
    let t = setAtPath(EMPTY_TREE, "a.b", 1, 1, "world");
    t = setAtPath(t, "a.c", 2, 1, "world");
    t = setAtPath(t, "a.b", undefined, 2, "world");
    expect(getAtPath(t, "a.b")).toBeUndefined();
    expect(listPaths(t, "a.")).toEqual(["a.c"]);
    expect(listPaths(t)).toEqual(["a.c"]);
  });
});

describe("world-tree 内容哈希", () => {
  it("同内容同哈希：插入序不同不影响指纹", () => {
    const a = setAtPath(setAtPath(EMPTY_TREE, "x", 1, 1, "world"), "y", 2, 1, "world");
    const b = setAtPath(setAtPath(EMPTY_TREE, "y", 2, 1, "world"), "x", 1, 1, "world");
    expect(hashTree(a)).toBe(hashTree(b));
  });

  it("内容不同哈希不同", () => {
    const a = setAtPath(EMPTY_TREE, "x", 1, 1, "world");
    const b = setAtPath(EMPTY_TREE, "x", 2, 1, "world");
    expect(hashTree(a)).not.toBe(hashTree(b));
  });
});

describe("world-tree 事件溯源（F3）", () => {
  it("追加事件链自洽：prevHash 接续、replay 与逐次应用逐字段全等", () => {
    let journal: ReturnType<typeof appendEvent>["journal"] = [];
    let tree = EMPTY_TREE;
    const steps: Array<[string, unknown, number, string]> = [
      ["npc.苏绾.place", "东市", 1, "gm"],
      ["player.位置", "三更酒馆", 2, "player"],
      ["npc.苏绾.place", undefined, 3, "gm"],
    ];
    for (const [path, value, round, actor] of steps) {
      const r = appendEvent(journal, tree, {
        round, actor, kind: "delta", path,
        delta: { op: value === undefined ? "delete" : "set", value },
      });
      expect(r.ok).toBe(true);
      journal = r.journal;
      tree = r.tree;
    }
    const replayed = replay(journal);
    expect(replayed).toEqual(tree);
    expect(verifyJournal(journal).ok).toBe(true);
  });

  it("改历史立刻断链：verifyJournal 报出断点", () => {
    let journal: ReturnType<typeof appendEvent>["journal"] = [];
    let tree = EMPTY_TREE;
    for (const [path, value] of [["a", 1], ["b", 2]] as const) {
      const r = appendEvent(journal, tree, { round: 1, actor: "world", kind: "delta", path, delta: { op: "set", value } });
      journal = r.journal;
      tree = r.tree;
    }
    const tampered = journal.map((e, i) => (i === 0 ? { ...e, delta: { op: "set" as const, value: 999 } } : e));
    const v = verifyJournal(tampered);
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(0);
  });

  it("forkJournal 分支宇宙：截断后可独立演化，哈希链仍自洽", () => {
    let journal: ReturnType<typeof appendEvent>["journal"] = [];
    let tree = EMPTY_TREE;
    for (let i = 0; i < 3; i += 1) {
      const r = appendEvent(journal, tree, { round: i + 1, actor: "world", kind: "delta", path: `k${i}`, delta: { op: "set", value: i } });
      journal = r.journal;
      tree = r.tree;
    }
    const forked = forkJournal(journal, 2);
    expect(forked).toHaveLength(2);
    expect(verifyJournal(forked).ok).toBe(true);
    // 分支继续演化：在「重放到分叉点」的树上追加，哈希链才接得上
    const grown = appendEvent(forked, replay(forked), { round: 9, actor: "world", kind: "delta", path: "k9", delta: { op: "set", value: 9 } });
    expect(grown.ok).toBe(true);
    expect(verifyJournal(grown.journal).ok).toBe(true);
  });
});
