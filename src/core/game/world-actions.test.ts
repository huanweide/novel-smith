import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACTION_LABEL, BASE_RISK, MIN_ROUNDS, advanceActions, describeAction,
  normalizeActions, pendingOnly, planAction, resolveAction, settledSince, type PendingAction,
} from "./world-actions";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// ── 一、不能虚空成功：根本没有"立刻成功"这条路径 ───────────────────────────

describe("行动不能虚空成功", () => {
  it("立刻做完是拿不到的：planAction 只返回 waiting", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1 });
    expect(a.status).toBe("waiting");
    expect(a.outcome).toBeUndefined();
    // 到点也在将来，不是当前轮
    expect(a.dueRound).toBeGreaterThan(a.startedRound);
  });

  it("杀人至少两回合：第一回合只能摸时机（用户举的那个例子）", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1 });
    expect(a.requireRounds).toBeGreaterThanOrEqual(2);
    expect(a.note).toContain("落单");
    // 即使调用方想压到 1 回合，也会被下限挡住
    const forced = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1, requireRounds: 1 });
    expect(forced.requireRounds).toBe(2);
    expect(forced.dueRound).toBe(7);
  });

  it("没到点绝不结算：连掷骰都不掷（状态原样）", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1 });
    const r = resolveAction(a, { round: 6, seed: 1 });
    expect(r.status).toBe("waiting");
    expect(r.outcome).toBeUndefined();
  });

  it("到点才结算，而且可能失败——不是「点了就成」", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1 });
    const r = resolveAction(a, { round: 7, seed: 1 });
    expect(["done", "failed"]).toContain(r.status);
    expect(r.outcome && r.outcome.length).toBeGreaterThan(0);
  });

  it("风险高的行动，在不同种子上确实会出现失败（不是永远成功）", () => {
    const results = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 1, seed });
      results.add(resolveAction(a, { round: 3, seed }).status);
    }
    expect(results.has("done")).toBe(true);
    expect(results.has("failed")).toBe(true);
  });

  it("便宜的事也会失败（偷盗有 45 风险）", () => {
    expect(BASE_RISK.steal).toBeGreaterThan(20);
    const statuses = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const a = planAction({ actor: "阿七", kind: "steal", target: "药铺", round: 1, seed });
      statuses.add(resolveAction(a, { round: 2, seed }).status);
    }
    expect(statuses.size).toBe(2);
  });

  it("人不在那儿 → 放弃，不硬凑成功", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", place: "东市", round: 5, seed: 1 });
    const r = resolveAction(a, { round: 7, seed: 1, conditions: { coLocated: false } });
    expect(r.status).toBe("aborted");
    expect(r.outcome).toContain("不在");
  });

  it("手上没东西 → 放弃（送礼/交接类）", () => {
    const a = planAction({ actor: "阿七", kind: "gift", target: "苏绾", round: 3, seed: 2 });
    const r = resolveAction(a, { round: 4, seed: 2, conditions: { hasItem: false } });
    expect(r.status).toBe("aborted");
  });

  it("对方有防备 → 风险加 25（成功更少，但不是必败）", () => {
    let okGuarded = 0;
    let okFree = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 1, seed });
      if (resolveAction(a, { round: 3, seed }).status === "done") okFree += 1;
      if (resolveAction(a, { round: 3, seed, conditions: { guarded: true } }).status === "done") okGuarded += 1;
    }
    expect(okGuarded).toBeLessThan(okFree);
    expect(okGuarded).toBeGreaterThan(0);
  });

  it("已经结束的行动不会被重新结算（防重复生效）", () => {
    const a = planAction({ actor: "苏绾", kind: "travel", place: "码头", round: 1, seed: 1 });
    const once = resolveAction(a, { round: 2, seed: 1 });
    const twice = resolveAction(once, { round: 9, seed: 99 });
    expect(twice).toEqual(once);
  });
});

// ── 二、做事需要时间：时长下限是硬编码，不是建议 ─────────────────────────

describe("做事需要时间", () => {
  it("每类行动都有最短耗时，且至少 1 回合", () => {
    for (const [kind, n] of Object.entries(MIN_ROUNDS)) {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(ACTION_LABEL[kind as keyof typeof ACTION_LABEL]).toBeTruthy();
    }
  });

  it("杀人 / 护送 / 布局 都要两回合以上（不是只有杀人要等）", () => {
    expect(MIN_ROUNDS.kill).toBeGreaterThanOrEqual(2);
    expect(MIN_ROUNDS.escort).toBeGreaterThanOrEqual(2);
    expect(MIN_ROUNDS.scheme).toBeGreaterThanOrEqual(2);
  });

  it("批推进：没到点的原样留着，到点的才动", () => {
    const items: PendingAction[] = [
      planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 1, seed: 1 }),   // due 3
      planAction({ actor: "阿七", kind: "steal", target: "药铺", round: 1, seed: 2 }), // due 2
    ];
    const r2 = advanceActions(items, { round: 2, seed: 1 });
    expect(r2[0].status).toBe("waiting");
    expect(["done", "failed"]).toContain(r2[1].status);
    const r3 = advanceActions(items, { round: 3, seed: 1 });
    expect(["done", "failed"]).toContain(r3[0].status);
  });

  it("「正在做什么」说得出口：不吐枚举，也不假装已经完成", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", place: "东市", round: 5, seed: 1 });
    const line = describeAction(a);
    expect(line).toContain("苏绾");
    expect(line).toContain("东市");
    expect(line).not.toContain("kill");
    expect(line).not.toContain("做成了");
  });

  it("成功了说清后果，失败了也说清后果（不糊弄）", () => {
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 1, seed: 4 });
    const done = { ...a, status: "done" as const, outcome: "陈伯死了" };
    const failed = { ...a, status: "failed" as const, outcome: "没得手" };
    expect(describeAction(done)).toContain("做成了");
    expect(describeAction(failed)).toContain("没做成");
  });

  it("只列没了的（面板只看「他正在做」）", () => {
    const items: PendingAction[] = [
      { ...planAction({ actor: "a", kind: "travel", round: 1, seed: 1 }), status: "done" },
      planAction({ actor: "b", kind: "travel", round: 1, seed: 2 }),
    ];
    expect(pendingOnly(items)).toHaveLength(1);
  });
});

// ── 三、读档容错 ───────────────────────────────────────────────────────

describe("行动账本规范化", () => {
  it("脏数据被丢掉，不抛异常", () => {
    const raw = [null, {}, { id: "x", actor: "苏绾", kind: "不存在的动作" }, { id: "y", actor: "苏绾", kind: "kill", status: "怪" }];
    const out = normalizeActions(raw);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("kill");
    expect(out[0].status).toBe("waiting");
  });

  it("读档时也把时长拉回下限（防止老存档里「一回合杀完」的脏数据继续生效）", () => {
    const out = normalizeActions([{ id: "z", actor: "苏绾", kind: "kill", requireRounds: 1 }]);
    expect(out[0].requireRounds).toBeGreaterThanOrEqual(MIN_ROUNDS.kill);
  });

  it("非数组给空账本", () => {
    expect(normalizeActions(undefined)).toEqual([]);
  });
});

/**
 * 结算后的机械后果（2026-11-27）。
 *
 * 真机踩到：送礼结算成 done，面板念「东西交到对方手上了」，包里那件东西还在，
 * 情分也没动。advanceActions 只改状态与一句话，扣物/涨情分必须由调用方
 * 按「本轮刚落定的那几条」执行——这个清单就是 settledSince。
 */
describe("settledSince：只报本轮刚落定的行动", () => {
  const mk = (over: Partial<PendingAction> = {}): PendingAction => ({
    id: "a1",
    actor: "沈砚",
    kind: "gift",
    target: "苏问渠",
    place: "三更茶楼",
    startedRound: 1,
    dueRound: 2,
    requireRounds: 1,
    status: "waiting",
    risk: 5,
    note: "东西还在手上，没交出去",
    subject: "归字铜牌",
    delta: 5,
    ...over,
  });

  it("waiting → done 才报，且把送的东西与情分带出来", () => {
    const got = settledSince([mk()], [mk({ status: "done", outcome: "东西交到苏问渠手上了" })]);
    expect(got).toEqual([
      { id: "a1", actor: "沈砚", kind: "gift", target: "苏问渠", subject: "归字铜牌", delta: 5, ok: true },
    ]);
  });

  it("失败也报，但 ok=false（调用方据此不扣东西、不涨情分）", () => {
    const got = settledSince([mk()], [mk({ status: "failed" })]);
    expect(got).toHaveLength(1);
    expect(got[0].ok).toBe(false);
  });

  it("本来就是 waiting / 早就 done 的都不报（历史不重复结算）", () => {
    expect(settledSince([mk()], [mk()])).toEqual([]);
    expect(settledSince([mk({ status: "done" })], [mk({ status: "done" })])).toEqual([]);
  });

  it("normalizeActions 读档不丢 subject / delta（刷新后还要能扣）", () => {
    const [a] = normalizeActions([mk()]);
    expect(a.subject).toBe("归字铜牌");
    expect(a.delta).toBe(5);
  });

  it("接线：引擎按这份清单扣物与记情分（不是只改一句话）", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("settledSince(extBefore.actions || [], mergedActions || [])");
    expect(engine).toContain('if (e.kind === "gift" && e.subject)');
    expect(engine).toContain("relations: socialRelations");
  });
});
