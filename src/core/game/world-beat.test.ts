import { describe, it, expect } from "vitest";
import { describeWorldBeat, scoreWorldBeat } from "./world-beat";
import type { WorldEvent } from "./world-events";

const ev = (over: Partial<WorldEvent>): WorldEvent => ({
  id: "e1-abc",
  tick: 1,
  round: 3,
  scope: "local",
  place: "临江渡",
  text: "临江渡的漕帮换了当家人",
  importance: "notable",
  knownBy: [],
  source: "test",
  ...over,
});

/**
 * 「与此同时」（2026-11-27）。
 *
 * 用户定调「即时演算」：世界每一拍都在算。可算出来的事原本只进事件簿，
 * 正文里模型未必引用——玩家跑五轮，世界换了三次当家人他一次都不知道。
 * 这一条就是把"算过"变成"看见"，所以挑选规则必须稳、可测、不打扰。
 */
describe("scoreWorldBeat：该不该让玩家看见", () => {
  it("在自己脚下发生的事最该看见", () => {
    const s = scoreWorldBeat(ev({ place: "临江渡" }), { place: "临江渡", people: [] });
    expect(s).toBeGreaterThanOrEqual(3);
  });

  it("牵涉到认识的人，也该看见（哪怕地方没听过）", () => {
    const s = scoreWorldBeat(ev({ place: "别处", knownBy: ["苏问渠"] }), {
      place: "临江渡",
      people: ["苏问渠"],
    });
    expect(s).toBeGreaterThanOrEqual(2);
  });

  it("天下大事算一格（但光靠它不够，仍需别的理由）", () => {
    const globalOnly = scoreWorldBeat(ev({ scope: "global", place: "", importance: "notable" }), {
      place: "临江渡",
    });
    expect(globalOnly).toBe(1);
  });

  it("又远又跟自己无关的地方小事，不算", () => {
    expect(scoreWorldBeat(ev({ place: "别处" }), { place: "临江渡", people: ["苏问渠"] })).toBe(0);
  });
});

describe("describeWorldBeat：每轮最多一条，且只在够格时出现", () => {
  it("同地的优先于只在名单里的", () => {
    const got = describeWorldBeat(
      [
        ev({ id: "a", text: "别处的事", place: "别处", knownBy: ["苏问渠"] }),
        ev({ id: "b", text: "渡口的事", place: "临江渡" }),
      ],
      { place: "临江渡", people: ["苏问渠"] }
    );
    expect(got).toEqual(["渡口的事"]);
  });

  it("没有够格的事就返回空（不硬凑一句）", () => {
    const got = describeWorldBeat([ev({ place: "别处" })], { place: "临江渡", people: [] });
    expect(got).toEqual([]);
  });

  it("limit=0 是关，不是默认一条", () => {
    expect(
      describeWorldBeat([ev({})], { place: "临江渡", people: [], limit: 0 })
    ).toEqual([]);
  });

  it("本轮正文在场的人，其异地状态旁白不得与正文同屏矛盾", () => {
    const got = describeWorldBeat([
      ev({ id: "zhou", text: "周捕头在矿道闭门不出，谁也不见", place: "矿道", knownBy: ["周捕头"] }),
    ], { place: "药庐", people: ["周捕头"], presentNames: ["周捕头"] });
    expect(got).toEqual([]);
  });

  it("没有点名在场时，熟人的异地事件仍可正常播报", () => {
    const got = describeWorldBeat([
      ev({ id: "zhou", text: "周捕头在矿道闭门不出，谁也不见", place: "矿道", knownBy: ["周捕头"] }),
    ], { place: "药庐", people: ["周捕头"], presentNames: [] });
    expect(got).toHaveLength(1);
  });

  it("确定性：同一批事件同一顺序，跑两次结果一致", () => {
    const input = [
      ev({ id: "a", text: "甲", place: "临江渡", round: 3 }),
      ev({ id: "b", text: "乙", place: "临江渡", round: 3 }),
    ];
    expect(describeWorldBeat(input, { place: "临江渡" })).toEqual(
      describeWorldBeat(input, { place: "临江渡" })
    );
  });
});
