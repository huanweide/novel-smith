import { describe, it, expect } from "vitest";
import { EMPTY_SIM, tickWorld, seedIntent, seedConsequence, setRelation, canKnow, audienceOf, type WorldSimState } from "./world-sim";

/**
 * 野心内核 F4+F5+F7 判别测试：确定性 tick + 知情数据层。
 * 核心判据：同 seed 同状态 → 同结果（可回放）；后果不再靠模型记得；不知道就是不看见。
 */

const base: WorldSimState = {
  tick: 0,
  factions: [],
  consequences: [
    { id: "c1", dueTick: 2, text: "赌坊打手在巷口堵人", place: "三更酒馆", audience: ["苏绾"] },
    { id: "c2", dueTick: 2, text: "北渡口的信使终于回话", place: "北渡口", audience: [] },
    { id: "c3", dueTick: 3, text: "三条之后才到的因", place: "东市", audience: [] },
  ],
  relations: [{ a: "苏绾", b: "陈伯", level: 4 }],
};

describe("确定性（F4）", () => {
  it("同 seed 同状态 → 同结果（逐字段全等）", () => {
    const a = tickWorld(base, 42, { intentThreshold: 999 });
    const b = tickWorld(base, 42, { intentThreshold: 999 });
    expect(a).toEqual(b);
  });

  it("不同阈值改变结果：阈值 0 必推进、999 必不推进（seed 影响的是概率那一档）", () => {
    const s0 = seedIntent(EMPTY_SIM, { faction: "漕帮", place: "北渡口", want: "夺船", intensity: 80, sinceTick: 0 });
    const forced = tickWorld(s0, 7, { intentThreshold: 0 });
    expect(forced.events.some((e) => e.source === "intent:漕帮")).toBe(true);
    const held = tickWorld(s0, 7, { intentThreshold: 999 });
    expect(held.events.some((e) => e.source === "intent:漕帮")).toBe(false);
    expect(held.state.factions[0].intensity).toBe(79);
  });
});

describe("tickWorld 三结算（F5）", () => {
  it("tick+1；到期后果出事件并离队；上限内最多出 maxConsequencesPerTick 条", () => {
    const { state, events } = tickWorld(base, 42, { maxConsequencesPerTick: 2, intentThreshold: 999 });
    expect(state.tick).toBe(1);
    // 第 1 拍：dueTick<=1 的没有；tick 推到 1 时 due<=1? dueTick=2 的还不到
    // 注意：dueTick <= tick（tick 已 +1）——第 1 拍后 tick=1，due 2 不出。再走一拍。
    const again = tickWorld(state, 42, { maxConsequencesPerTick: 2, intentThreshold: 999 });
    expect(again.state.tick).toBe(2);
    expect(again.events.filter((e) => e.source.startsWith("consequence:")).map((e) => e.source)).toEqual(["consequence:c1", "consequence:c2"]);
    expect(again.state.consequences.map((c) => c.id)).toEqual(["c3"]);
  });

  it("强意图按 seed 概率推进成事件（source 可指到意图），弱意图每拍衰减", () => {
    const s0 = seedIntent(EMPTY_SIM, { faction: "漕帮", place: "北渡口", want: "夺船", intensity: 80, sinceTick: 0 });
    const r1 = tickWorld(s0, 7);
    const promoted = r1.events.find((e) => e.source === "intent:漕帮");
    if (promoted) {
      expect(r1.state.factions).toHaveLength(0); // 兑现后离场
    } else {
      expect(r1.state.factions[0].intensity).toBe(79); // 没兑现就衰减 1
    }
  });

  it("intensity 到 0 消散，不为世界养永动机", () => {
    let s = seedIntent(EMPTY_SIM, { faction: "散修", place: "", want: "闲逛", intensity: 2, sinceTick: 0 });
    const th = { intentThreshold: 999 }; // 永不推进
    s = tickWorld(s, 42, th).state;
    s = tickWorld(s, 42, th).state;
    s = tickWorld(s, 42, th).state;
    expect(s.factions).toHaveLength(0);
  });

  it("关系每拍向 0 衰减，归零后移除（Relationship Graph that decays over time）", () => {
    const r1 = tickWorld(base, 42, { intentThreshold: 999 });
    expect(r1.state.relations[0].level).toBe(3);
    let s = base;
    for (let i = 0; i < 5; i += 1) s = tickWorld(s, 42, { intentThreshold: 999 }).state;
    expect(s.relations).toHaveLength(0);
  });

  it("setRelation 覆盖旧值，置 0 即删", () => {
    let s = setRelation(EMPTY_SIM, "a", "b", 5);
    expect(s.relations).toEqual([{ a: "a", b: "b", level: 5 }]);
    s = setRelation(s, "b", "a", 2); // 反向写也是同一条
    expect(s.relations).toEqual([{ a: "a", b: "b", level: 2 }]);
    s = setRelation(s, "a", "b", 0);
    expect(s.relations).toHaveLength(0);
  });
});

describe("知情数据层（F7）", () => {
  it("canKnow：同地可见、异地不可见、global 谁都可见", () => {
    const p = { place: "三更酒馆", knownPeople: ["苏绾"] };
    expect(canKnow(p, { place: "三更酒馆" })).toBe(true);
    expect(canKnow(p, { place: "北渡口" })).toBe(false);
    expect(canKnow(p, { place: "北渡口", scope: "global" })).toBe(true);
  });

  it("audienceOf：在场名单，global 广而告之，空地点不编", () => {
    const ppl = { "三更酒馆": ["苏绾", "掌柜"], "北渡口": ["陈伯"] };
    expect(audienceOf(ppl, { place: "三更酒馆" })).toEqual(["苏绾", "掌柜"]);
    expect(audienceOf(ppl, { place: "东市", scope: "global" })).toEqual(["苏绾", "掌柜", "陈伯"]);
    expect(audienceOf(ppl, { place: "" })).toEqual([]);
  });
});

describe("seedConsequence", () => {
  it("种后果：到拍自动结果，不再靠模型记得", () => {
    const s = seedConsequence(EMPTY_SIM, { id: "x1", dueTick: 1, text: "有人来寻仇", place: "三更酒馆", audience: [] });
    const { events } = tickWorld(s, 42, { intentThreshold: 999 });
    expect(events.some((e) => e.text === "有人来寻仇")).toBe(true);
  });
});

/**
 * 意图句式不许荒谬（2026-11-27 真机）。
 *
 * 跑真机时看到：「陆沉舟在临江渡动手了——把门口的东西都清了」。
 * 「动手」是势力级动作，而 want 出自个人动作池；kind 这个派生标签一旦在
 * 补池/读档路径上丢了，句式就退回势力版，长出一句既不像中文也不像游戏的话。
 * 判据换成「动作池才是真相」：want 出自 PERSONAL_ACTS → 一定是个人行为。
 */
describe("意图句式：个人 vs 势力", () => {
  it("个人动作接在「在<地点>」后面读得通（不套「动手了」）", () => {
    let s: WorldSimState = seedIntent(EMPTY_SIM, {
      faction: "陆沉舟",
      place: "临江渡",
      want: "闭门不出，谁也不见",
      intensity: 90,
      sinceTick: 0,
      // kind 故意不给：模拟"读档丢了标签"
    });
    let texts: string[] = [];
    for (let i = 0; i < 6 && texts.length === 0; i += 1) {
      const r = tickWorld(s, 12345);
      s = r.state;
      texts = r.events.map((e) => e.text);
    }
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) {
      expect(t).toContain("陆沉舟在临江渡");
      expect(t).not.toContain("动手了");
    }
  });

  it("势力动作仍然用「动手了」，不能被个人句式吞掉", () => {
    let s: WorldSimState = seedIntent(EMPTY_SIM, {
      faction: "漕帮",
      place: "临江渡",
      want: "把码头的货扣了",
      intensity: 90,
      sinceTick: 0,
      kind: "faction",
    });
    let texts: string[] = [];
    for (let i = 0; i < 6 && texts.length === 0; i += 1) {
      const r = tickWorld(s, 777);
      s = r.state;
      texts = r.events.map((e) => e.text);
    }
    expect(texts.some((t) => t.includes("漕帮在临江渡动手了"))).toBe(true);
  });
});
