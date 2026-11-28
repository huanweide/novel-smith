import { describe, expect, it } from "vitest";
import { affinityLabel, canClearAffinity, canDissolve, dissolveEffect } from "./bond-law";

describe("canDissolve：什么名分能废", () => {
  it("结义可以废（用户原例：兄弟可以解除）", () => {
    expect(canDissolve("sworn").ok).toBe(true);
  });

  it("师门/道侣/盟友/战友也能废", () => {
    for (const b of ["master", "disciple", "peer", "lover", "ally", "comrade"] as const) {
      expect(canDissolve(b).ok).toBe(true);
    }
  });

  it("血亲废不掉，理由要说清是「事实」不是「约定」", () => {
    const g = canDissolve("kin");
    expect(g.ok).toBe(false);
    expect(g.reason).toContain("血亲");
  });

  it("仇敌不是名分，不能「解除」（用户原例）", () => {
    for (const b of ["enemy", "rival"] as const) {
      const g = canDissolve(b);
      expect(g.ok).toBe(false);
      expect(g.reason).toContain("亲密度");
    }
  });

  it("相识不是约定，没得废；空值同理", () => {
    expect(canDissolve("acquaintance").ok).toBe(false);
    expect(canDissolve(null).ok).toBe(false);
    expect(canDissolve(undefined).ok).toBe(false);
  });
});

describe("dissolveEffect：废名分的客观后果", () => {
  it("当面说跌 40，发帖跌 55——知道的人越多越狠", () => {
    expect(dissolveEffect({ bond: "sworn", affinity: 30, via: "face" }).affinityDelta).toBe(-40);
    expect(dissolveEffect({ bond: "sworn", affinity: 30, via: "post" }).affinityDelta).toBe(-55);
  });

  it("名分废掉之后只剩相识", () => {
    expect(dissolveEffect({ bond: "sworn", affinity: 10, via: "face" }).bond).toBe("acquaintance");
  });

  it("跌穿 -60 就滑成仇敌——发帖更容易跌穿", () => {
    const face = dissolveEffect({ bond: "sworn", affinity: 0, via: "face" }); // -40
    expect(face.becomesEnemy).toBe(false);
    const post = dissolveEffect({ bond: "sworn", affinity: 0, via: "post" }); // -55
    expect(post.becomesEnemy).toBe(false);
    // 本来就冷（-10），再发帖声明断义 → -65，越过仇敌线
    const deep = dissolveEffect({ bond: "sworn", affinity: -10, via: "post" });
    expect(deep.becomesEnemy).toBe(true);
  });

  it("亲密度夹在 -100..100，不会越界", () => {
    expect(dissolveEffect({ bond: "sworn", affinity: -90, via: "post" }).affinityDelta).toBe(-55);
    const r = dissolveEffect({ bond: "sworn", affinity: -95, via: "post" });
    expect(r.becomesEnemy).toBe(true);
  });

  it("两条路给的话不一样（这是给玩家看的事实描述）", () => {
    const face = dissolveEffect({ bond: "peer", affinity: 20, via: "face" }).note;
    const post = dissolveEffect({ bond: "peer", affinity: 20, via: "post" }).note;
    expect(face).not.toBe(post);
    expect(post).toContain("大家都知道");
  });
});

describe("affinityLabel：仇敌是读数，不是状态", () => {
  it("边界读得出来", () => {
    expect(affinityLabel(-60)).toBe("仇敌");
    expect(affinityLabel(-59)).toBe("敌意");
    expect(affinityLabel(-1)).toBe("冷淡");
    expect(affinityLabel(0)).toBe("相识");
    expect(affinityLabel(45)).toBe("交厚");
    expect(affinityLabel(100)).toBe("生死之交");
  });

  it("亲密度永远不能被「清空」——接口本身就是 false", () => {
    expect(canClearAffinity()).toBe(false);
  });
});
