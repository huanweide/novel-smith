import { describe, it, expect } from "vitest";
import {
  scoreFocus,
  pickFocusCandidates,
  focusCandidateFromPursuit,
  reconcileScene,
  type FocusCandidate,
} from "./npc-scene";
import { seedPursuit } from "./npc-line";

/**
 * 「镜头给谁」与「和我对上」（2026-11-27）。
 *
 * 这两条都是纯函数：同样的存档每轮跑出来的结果必须一样，
 * 否则玩家读档回来会发现"追他的那个人换成了别人"。
 */

const ctx = { playerPlace: "西市", round: 10 };

/** 只填必填字段，其余按需覆盖——测试里一眼能看出这条在加哪一项分。 */
function cand(name: string, patch: Partial<FocusCandidate> = {}): FocusCandidate {
  return { name, step: 0, of: 0, lastChapterRound: 10, ...patch };
}

describe("scoreFocus · 镜头为什么给他", () => {
  it("同处一地 +3：人在眼前，这一拍必须拍", () => {
    expect(scoreFocus(cand("老陈", { place: "西市" }), ctx)).toBe(3);
    // 地名前后空格不算"在别处"
    expect(scoreFocus(cand("老陈", { place: " 西市 " }), ctx)).toBe(3);
  });

  it("不同地不给分；玩家不知道在哪时也不给分（不猜）", () => {
    expect(scoreFocus(cand("老陈", { place: "南街" }), ctx)).toBe(0);
    expect(scoreFocus(cand("老陈", { place: "西市" }), { round: 10 })).toBe(0);
  });

  it("approaching 就是 +3，和同地并列最高", () => {
    expect(scoreFocus(cand("疤脸", { approaching: true }), ctx)).toBe(3);
    expect(scoreFocus(cand("疤脸", { approaching: false }), ctx)).toBe(0);
  });

  it("同地又朝这边来：两项叠加成 6，明显高于其他人", () => {
    expect(scoreFocus(cand("疤脸", { place: "西市", approaching: true }), ctx)).toBe(6);
  });

  it("跟玩家有关系：|tie| / 30，封顶 2；仇和亲一样值钱", () => {
    expect(scoreFocus(cand("甲", { tie: 30 }), ctx)).toBeCloseTo(1, 5);
    expect(scoreFocus(cand("甲", { tie: 15 }), ctx)).toBeCloseTo(0.5, 5);
    expect(scoreFocus(cand("甲", { tie: -60 }), ctx)).toBe(2);
    expect(scoreFocus(cand("甲", { tie: 0 }), ctx)).toBe(0);
  });

  it("事情快办成：(step / of) * 2，办过头也只算办成", () => {
    expect(scoreFocus(cand("甲", { step: 3, of: 4 }), ctx)).toBeCloseTo(1.5, 5);
    expect(scoreFocus(cand("甲", { step: 4, of: 4 }), ctx)).toBeCloseTo(2, 5);
    expect(scoreFocus(cand("甲", { step: 9, of: 4 }), ctx)).toBeCloseTo(2, 5);
    // of = 0 表示他手上没事，不能除出 Infinity
    expect(scoreFocus(cand("甲", { step: 2, of: 0 }), ctx)).toBe(0);
  });

  it("久未拍：每满 3 轮 +0.5，最多 +2", () => {
    expect(scoreFocus(cand("甲", { lastChapterRound: 9 }), ctx)).toBe(0); // 差 1 轮，正常轮转
    expect(scoreFocus(cand("甲", { lastChapterRound: 7 }), ctx)).toBeCloseTo(0.5, 5); // 差 3 轮
    expect(scoreFocus(cand("甲", { lastChapterRound: 4 }), ctx)).toBeCloseTo(1, 5); // 差 6 轮
    expect(scoreFocus(cand("甲", { lastChapterRound: 1 }), ctx)).toBeCloseTo(1.5, 5); // 差 9 轮
    // 差 19 轮本应 +3，封顶在 +2
    expect(scoreFocus(cand("甲", { lastChapterRound: 1 }), { round: 20 })).toBe(2);
  });

  it("从没被拍过的人按最久没拍算：新面孔不能被熟人永远挤掉", () => {
    expect(scoreFocus(cand("新人", { lastChapterRound: undefined }), ctx)).toBe(2);
  });
});

describe("pickFocusCandidates · 一拍给谁镜头", () => {
  it("同地的人排在最前，哪怕事情几乎没进展", () => {
    const list = [
      cand("快办完的账房", { step: 3, of: 3, place: "南街" }),
      cand("眼前的铁匠", { step: 1, of: 4, place: "西市" }),
    ];
    expect(pickFocusCandidates(list, ctx, 1)[0].name).toBe("眼前的铁匠");
  });

  it("朝这边走的人优先于闷头干活的熟人", () => {
    const list = [
      cand("老熟人", { step: 1, of: 3, tie: 45 }),
      cand("正走过来的镖师", { approaching: true }),
    ];
    expect(pickFocusCandidates(list, ctx, 1)[0].name).toBe("正走过来的镖师");
  });

  it("同分按名字码点序，保证同输入同输出", () => {
    // 码点：张(5F20) < 李(674E) < 王(738B)
    const list = [cand("王五"), cand("李四"), cand("张三")];
    expect(pickFocusCandidates(list, ctx, 3).map((c) => c.name)).toEqual(["张三", "李四", "王五"]);
    // 连跑两次结果一致（确定性）
    expect(pickFocusCandidates(list, ctx, 3).map((c) => c.name)).toEqual(
      pickFocusCandidates(list, ctx, 3).map((c) => c.name),
    );
  });

  it("不修改传入的数组：调用方手里的顺序原样保留", () => {
    const list = [cand("王五"), cand("张三")];
    pickFocusCandidates(list, ctx, 2);
    expect(list.map((c) => c.name)).toEqual(["王五", "张三"]);
  });

  it("limit 是硬上限；0 / 负数 / 非数一律给空", () => {
    const list = [cand("甲"), cand("乙"), cand("丙"), cand("丁")];
    expect(pickFocusCandidates(list, ctx, 2)).toHaveLength(2);
    expect(pickFocusCandidates(list, ctx, 99)).toHaveLength(4);
    expect(pickFocusCandidates(list, ctx, 0)).toEqual([]);
    expect(pickFocusCandidates(list, ctx, -3)).toEqual([]);
    expect(pickFocusCandidates(list, ctx, Number.NaN)).toEqual([]);
  });

  it("空名单就是空结果，不报错", () => {
    expect(pickFocusCandidates([], ctx, 3)).toEqual([]);
  });
});

describe("focusCandidateFromPursuit · 别让调用方手抄 step/of", () => {
  it("从 Pursuit 直接折出候选，place 以引擎记的为准", () => {
    const p = seedPursuit({ name: "老陈", role: "铁匠", round: 1, place: "炉边" })!;
    const c = focusCandidateFromPursuit({ name: "老陈", pursuit: p, place: "西市", tie: 45, lastChapterRound: 2 });
    expect(c.step).toBe(p.step);
    expect(c.of).toBe(p.of);
    expect(c.place).toBe("西市");
    expect(c.tie).toBe(45);
  });

  it("手上没事的人也能进候选：step/of 归零，不编一件事", () => {
    const c = focusCandidateFromPursuit({ name: "闲人", pursuit: null });
    expect(c.step).toBe(0);
    expect(c.of).toBe(0);
    expect(c.place).toBeUndefined();
  });
});

describe("reconcileScene · 他章里说的和账上对不对得上", () => {
  const truth = { time: "戌时", items: ["一把柴刀"], relations: ["老陈"], place: "西市" };

  it("全对上就 ok，且不给补救提示", () => {
    const r = reconcileScene(
      { time: "戌时", carries: ["一把柴刀"], knows: ["老陈"], doing: "蹲在门口磨刀" },
      truth,
    );
    expect(r.ok).toBe(true);
    expect(r.gaps).toEqual([]);
    expect(r.repairHint).toBe("");
  });

  it("他手上多出账上没有的东西：一条 gap", () => {
    const r = reconcileScene({ carries: ["半张残页"] }, truth);
    expect(r.ok).toBe(false);
    expect(r.gaps).toHaveLength(1);
    expect(r.gaps[0]).toContain("半张残页");
    expect(r.gaps[0]).toContain("账上没有");
  });

  it("账上有、他章里没提 —— 不算 gap（一章不必念家当）", () => {
    const r = reconcileScene({ carries: [] }, truth);
    expect(r.ok).toBe(true);
  });

  it("他说认识关系账上没有的人：一条 gap", () => {
    const r = reconcileScene({ knows: ["苏问渠"] }, truth);
    expect(r.ok).toBe(false);
    expect(r.gaps[0]).toContain("苏问渠");
    expect(r.gaps[0]).toContain("关系账");
  });

  it("时刻两边都写了且不等才是矛盾；一边没写就不判", () => {
    const bad = reconcileScene({ time: "亥时" }, truth);
    expect(bad.gaps).toHaveLength(1);
    expect(bad.gaps[0]).toContain("亥时");
    expect(bad.gaps[0]).toContain("戌时");

    expect(reconcileScene({}, truth).ok).toBe(true);
    expect(reconcileScene({ time: "亥时" }, { items: [] }).ok).toBe(true);
  });

  it("几处一起错：每条一句话，条数等于错处数", () => {
    const r = reconcileScene({ time: "亥时", carries: ["短刀"], knows: ["苏问渠"] }, truth);
    expect(r.gaps).toHaveLength(3);
    expect(r.ok).toBe(false);
  });

  it("重复与空白不算两笔账（同名只报一次）", () => {
    const r = reconcileScene({ carries: ["短刀", "短刀", "  "] }, truth);
    expect(r.gaps).toHaveLength(1);

    const spaced = reconcileScene({ carries: [" 一把柴刀 "], knows: [" 老陈 "] }, truth);
    expect(spaced.ok).toBe(true);
  });

  it("repairHint 是能照着改的动作，不是「请修改」", () => {
    const r = reconcileScene({ time: "亥时", carries: ["短刀"], knows: ["苏问渠"] }, truth);
    expect(r.repairHint).not.toContain("请修改");
    expect(r.repairHint).toContain("早两个时辰");
    expect(r.repairHint).toContain("西市"); // 具体到地点，不是空话
    expect(r.repairHint).toContain("短刀");
    expect(r.repairHint).toContain("苏问渠");
    expect(r.repairHint).toContain("不要让");
  });

  it("没地点时提示也不空着——仍然给出「早到、在门外等过」", () => {
    const r = reconcileScene({ carries: ["短刀"] }, { items: [] });
    expect(r.repairHint).toContain("门外等过");
  });
});
