import { describe, expect, it } from "vitest";
import {
  EXPLORE_STAGES,
  PRODUCE_EVERY_DEFAULT,
  claimPlace,
  describeAsset,
  exploreStep,
  findAsset,
  isAt,
  isNameablePlace,
  makeSecretPlace,
  normalizeAssets,
  settleProduction,
  upsertAsset,
  type PlaceAsset,
} from "./world-places";

const asset = (o: Partial<PlaceAsset> = {}): PlaceAsset => ({
  name: "落星涧", kind: "secret", danger: 2, progress: 0,
  yield: { name: "半枚铜印", kind: "item" }, origin: "generated", createdRound: 3,
  ...o,
});

describe("isNameablePlace —— 没名字的地方不许建资产", () => {
  it("泛称一律拒（这些词做地名等于没名字）", () => {
    for (const w of ["一处山谷", "密林", "某地", "那个山洞", "废墟", "秘境", "城里", "山谷"]) {
      expect(isNameablePlace(w)).toBe(false);
    }
  });

  it("真名通过", () => {
    for (const w of ["落星涧", "断魂窑", "清河宗", "三更酒馆"]) {
      expect(isNameablePlace(w)).toBe(true);
    }
  });

  it("太短太长都不行", () => {
    expect(isNameablePlace("涧")).toBe(false);
    expect(isNameablePlace("一".repeat(13))).toBe(false);
  });
});

describe("makeSecretPlace —— 零模型、确定性、必须有名字", () => {
  it("同种子同轮 → 同一个名字（读档能复现）", () => {
    const a = makeSecretPlace({ seed: 7, round: 3 });
    const b = makeSecretPlace({ seed: 7, round: 3 });
    expect(a.name).toBe(b.name);
    expect(a.yield?.name).toBe(b.yield?.name);
  });

  it("名字像地名，不是「秘境A」", () => {
    const a = makeSecretPlace({ seed: 11, round: 2 });
    expect(isNameablePlace(a.name)).toBe(true);
    expect(a.name.length).toBeGreaterThanOrEqual(2);
    expect(a.name).not.toMatch(/^秘境|^废墟|^地点/);
  });

  it("撞名会让位（两个落星涧会让玩家以为走错了）", () => {
    const first = makeSecretPlace({ seed: 5, round: 1 });
    const second = makeSecretPlace({ seed: 5, round: 1, taken: [first.name] });
    expect(second.name).not.toBe(first.name);
  });

  it("生成时就把战利品定好了（探到底才知道是什么）", () => {
    const a = makeSecretPlace({ seed: 9, round: 4 });
    expect(a.yield?.name).toBeTruthy();
    expect(a.progress).toBe(0);
    expect(a.danger).toBeGreaterThanOrEqual(1);
  });

  it("废墟比秘境浅一点危险、名字也不一样", () => {
    const s = makeSecretPlace({ seed: 21, round: 2, kind: "secret" });
    const r = makeSecretPlace({ seed: 21, round: 2, kind: "ruin" });
    expect(s.danger).toBe(2);
    expect(r.danger).toBe(1);
    expect(r.name).not.toBe(s.name);
  });
});

describe("normalizeAssets —— 脏存档不能让整局打不开", () => {
  it("泛称、无名、重复都过滤掉", () => {
    const got = normalizeAssets([
      { name: "落星涧", kind: "secret" },
      { name: "落星涧", kind: "secret" },
      { name: "一处山谷", kind: "secret" },
      { name: "", kind: "secret" },
      null,
      "坏数据",
    ]);
    expect(got).toHaveLength(1);
    expect(got[0].name).toBe("落星涧");
  });

  it("数值越界会被夹回来", () => {
    const [a] = normalizeAssets([{ name: "断魂窑", danger: 99, progress: 88 }]);
    expect(a.danger).toBe(3);
    expect(a.progress).toBe(EXPLORE_STAGES);
  });

  it("上限 40（再多也不开新表）", () => {
    const raw = Array.from({ length: 60 }, (_, i) => ({ name: `地方${i}号` }));
    expect(normalizeAssets(raw).length).toBe(40);
  });
});

describe("exploreStep —— 三段，第三段见分晓", () => {
  it("前两段只推进，不结算", () => {
    const r1 = exploreStep(asset(), { seed: 3, round: 5, player: "林舟" });
    expect(r1.outcome).toBe("step");
    expect(r1.asset.progress).toBe(1);
    const r2 = exploreStep(r1.asset, { seed: 3, round: 5, player: "林舟" });
    expect(r2.outcome).toBe("step");
    expect(r2.asset.progress).toBe(2);
  });

  it("第三段要么拿到东西、要么带伤回来（两个都得能出现）", () => {
    const outcomes = new Set<string>();
    for (let seed = 0; seed < 60; seed += 1) {
      const a = asset({ progress: 2 });
      const r = exploreStep(a, { seed, round: 6, player: "林舟" });
      outcomes.add(r.outcome);
    }
    expect(outcomes.has("found")).toBe(true);
    expect(outcomes.has("hurt")).toBe(true);
  });

  it("找到东西：名字具体，地方标为已探空", () => {
    let got = null as ReturnType<typeof exploreStep> | null;
    for (let seed = 0; seed < 60 && !got; seed += 1) {
      const r = exploreStep(asset({ danger: 0, progress: 2 }), { seed, round: 6, player: "林舟" });
      if (r.outcome === "found") got = r;
    }
    expect(got).toBeTruthy();
    expect(got!.loot?.name).toBeTruthy();
    expect(got!.asset.exhausted).toBe(true);
    expect(got!.note).toContain("落星涧");
  });

  it("受伤：掉血、退一段，但不卡死（还能再探）", () => {
    let got = null as ReturnType<typeof exploreStep> | null;
    for (let seed = 0; seed < 80 && !got; seed += 1) {
      const r = exploreStep(asset({ danger: 3, progress: 2 }), { seed, round: 6, player: "林舟" });
      if (r.outcome === "hurt") got = r;
    }
    expect(got).toBeTruthy();
    expect(got!.hurt).toBeGreaterThan(0);
    expect(got!.asset.progress).toBe(EXPLORE_STAGES - 1);
    expect(got!.asset.exhausted).toBeFalsy();
  });

  it("探空之后再探也没用", () => {
    const r = exploreStep(asset({ progress: 3, exhausted: true }), { seed: 1, round: 9, player: "林舟" });
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe("done");
  });

  it("同种子同轮同地 → 同一结果（不是 Math.random）", () => {
    const a = asset({ danger: 1, progress: 2 });
    const r1 = exploreStep(a, { seed: 42, round: 8, player: "林舟" });
    const r2 = exploreStep(a, { seed: 42, round: 8, player: "林舟" });
    expect(r1.outcome).toBe(r2.outcome);
    expect(r1.hurt).toBe(r2.hurt);
  });
});

describe("claimPlace —— 占下来才算你的", () => {
  it("无主的地方可以占，占完变成据点并定下产出节奏", () => {
    const r = claimPlace(asset({ kind: "wild" }), { by: "林舟", round: 10 });
    expect(r.ok).toBe(true);
    expect(r.asset.owner).toBe("林舟");
    expect(r.asset.kind).toBe("home");
    expect(r.asset.produceEvery).toBe(PRODUCE_EVERY_DEFAULT);
    expect(r.asset.lastProduceRound).toBe(10);
  });

  it("有主的地方占不了（要说清是谁的）", () => {
    const r = claimPlace(asset({ owner: "苏绾" }), { by: "林舟", round: 10 });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("苏绾");
  });

  it("已经被搬空的秘境，占了也是空地", () => {
    const r = claimPlace(asset({ kind: "secret", exhausted: true }), { by: "林舟", round: 10 });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("空地");
  });
});

describe("settleProduction —— 到点才出，产出必须有名字", () => {
  it("不到 6 轮什么都不出", () => {
    const a = asset({ owner: "林舟", kind: "home", produceEvery: 6, lastProduceRound: 10 });
    const r = settleProduction([a], { round: 13, seed: 1 });
    expect(r.produced).toEqual([]);
    expect(r.assets[0].lastProduceRound).toBe(10);
  });

  it("到 6 轮出一次，并记下轮次（不会同一轮反复出）", () => {
    const a = asset({ owner: "林舟", kind: "home", produceEvery: 6, lastProduceRound: 10 });
    const r = settleProduction([a], { round: 16, seed: 1 });
    expect(r.produced).toHaveLength(1);
    expect(r.produced[0].yield.name).toBeTruthy();
    expect(r.produced[0].line).toContain("落星涧");
    expect(r.assets[0].lastProduceRound).toBe(16);
    const again = settleProduction(r.assets, { round: 16, seed: 1 });
    expect(again.produced).toEqual([]);
  });

  it("无主的地方不出东西", () => {
    const r = settleProduction([asset({ lastProduceRound: 0 })], { round: 99, seed: 1 });
    expect(r.produced).toEqual([]);
  });

  it("多块地各自按自己的节奏出", () => {
    const a = asset({ name: "落星涧", owner: "林舟", kind: "home", produceEvery: 6, lastProduceRound: 10 });
    const b = asset({ name: "断魂窑", owner: "林舟", kind: "home", produceEvery: 6, lastProduceRound: 14 });
    const r = settleProduction([a, b], { round: 16, seed: 3 });
    expect(r.produced.map((p) => p.place)).toEqual(["落星涧"]);
  });
});

describe("upsert / find / describe", () => {
  it("同名覆盖，不同名追加", () => {
    let list = upsertAsset([], asset());
    list = upsertAsset(list, asset({ progress: 2 }));
    expect(list).toHaveLength(1);
    expect(list[0].progress).toBe(2);
    list = upsertAsset(list, asset({ name: "断魂窑" }));
    expect(list).toHaveLength(2);
    expect(findAsset(list, "断魂窑")?.name).toBe("断魂窑");
  });

  it("面板一句话说得清是什么、谁的、探到哪", () => {
    expect(describeAsset(asset({ owner: "林舟", progress: 2 }))).toContain("属林舟");
    expect(describeAsset(asset({ progress: 2 }))).toContain("已探 2/3");
    expect(describeAsset(asset({ exhausted: true }))).toContain("已探空");
  });
});

// ── 在场判据：生成出来的秘境必须能被走到，否则三段探索是死路 ──────────────
describe("isAt", () => {
  it("脚下就是这个名字", () => {
    expect(isAt(asset(), "落星涧")).toBe(true);
  });

  it("挂在脚下这处旁边（near）也算在", () => {
    expect(isAt(asset({ near: "清河山" }), "清河山")).toBe(true);
  });

  it("离得远就不算（不能在地图上随手点一下通关）", () => {
    expect(isAt(asset({ near: "清河山" }), "渡口")).toBe(false);
    expect(isAt(asset(), "")).toBe(false);
  });

  it("生成时带 near，名字仍然独立", () => {
    const a = makeSecretPlace({ seed: 3, round: 2, near: "清河山" });
    expect(a.near).toBe("清河山");
    expect(a.name).not.toBe("清河山");
    expect(isAt(a, "清河山")).toBe(true);
  });
});
