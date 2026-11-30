import { describe, it, expect } from "vitest";
import { collectThreads, splitCausality } from "./session-threads";

/**
 * 本程线索 / 伏笔回收（第 18、22 项）。
 * 这里只测判据本身：谁的、够不够重、算不算本程、空的时候闭嘴。
 */

describe("collectThreads：物品只算玩家的", () => {
  it("owner 为空、「主角」、playerName 都算玩家；别人身上的不算", () => {
    const t = collectThreads({
      playerName: "沈砚",
      items: [
        { name: "归字铜牌", owner: "主角" },
        { name: "火折", owner: "" },
        { name: "旧信", owner: "沈砚" },
        { name: "掌柜的账本", owner: "钱掌柜" },
      ],
    });
    expect(t.items.map((i) => i.text)).toEqual(["归字铜牌", "火折", "旧信"]);
    expect(t.total).toBe(3);
  });

  it("数量大于 1 才写出来，脏名字跳过", () => {
    const t = collectThreads({
      playerName: "沈砚",
      items: [
        { name: "铜钱", quantity: 30, owner: "主角" },
        { name: "伤药", quantity: 1 },
        { name: "  ", quantity: 2 },
      ],
    });
    expect(t.items.map((i) => i.text)).toEqual(["铜钱 ×30", "伤药"]);
  });

  it("早于 sinceRound 拿到的不算本程；没有轮次的按本程算", () => {
    const t = collectThreads({
      playerName: "沈砚",
      sinceRound: 3,
      items: [
        { name: "上一章的地图", acquiredRound: 1 },
        { name: "本章的钥匙", acquiredRound: 3 },
        { name: "后来的信物", acquiredRound: 5 },
        { name: "无轮次旧物" },
      ],
    });
    expect(t.items.map((i) => i.text)).toEqual(["本章的钥匙", "后来的信物", "无轮次旧物"]);
  });
});

describe("collectThreads：关系要够重、且涉及玩家", () => {
  it("|level| >= 10 才算；9 分的点头之交不记", () => {
    const t = collectThreads({
      playerName: "沈砚",
      relations: [
        { a: "沈砚", b: "阿蛮", level: 30 },
        { a: "阿蛮", b: "沈砚", level: -12 },
        { a: "沈砚", b: "路人甲", level: 9 },
      ],
    });
    expect(t.relations.map((r) => r.text)).toEqual(["与阿蛮：+30", "与阿蛮：-12"]);
  });

  it("不涉及玩家的关系一律不算", () => {
    const t = collectThreads({
      playerName: "沈砚",
      relations: [{ a: "阿蛮", b: "钱掌柜", level: 88 }],
    });
    expect(t.relations).toEqual([]);
    expect(t.total).toBe(0);
  });
});

describe("collectThreads：地点去重", () => {
  it("visited 去重、空名忽略，current 不算新地点", () => {
    const t = collectThreads({
      playerName: "沈砚",
      places: { visited: ["东市", "东市", " 渡口 ", "", "东市"], current: "西巷" },
    });
    expect(t.places.map((p) => p.text)).toEqual(["东市", "渡口"]);
    expect(t.total).toBe(2);
  });
});

describe("collectThreads：事实只收 major / notable", () => {
  it("minor 与无重要性的事件不进清单", () => {
    const t = collectThreads({
      playerName: "沈砚",
      events: [
        { text: "清河宗被屠", round: 2, importance: "major" },
        { text: "渡口封了", round: 3, importance: "notable" },
        { text: "村口老人死了", round: 3, importance: "minor" },
        { text: "你吃了碗面", round: 3 },
      ],
    });
    expect(t.facts.map((f) => f.text)).toEqual(["清河宗被屠", "渡口封了"]);
  });

  it("早于 sinceRound 的大事不算本程", () => {
    const t = collectThreads({
      playerName: "沈砚",
      sinceRound: 4,
      events: [
        { text: "旧章旧事", round: 2, importance: "major" },
        { text: "本程大事", round: 4, importance: "notable" },
      ],
    });
    expect(t.facts.map((f) => f.text)).toEqual(["本程大事"]);
  });
});

describe("collectThreads：摘要与空态", () => {
  it("一条都没有时全部为空、line 为空串", () => {
    const t = collectThreads({ playerName: "沈砚" });
    expect(t).toEqual({
      items: [],
      relations: [],
      places: [],
      facts: [],
      total: 0,
      line: "",
    });
  });

  it("line 按已有条目拼接，不写 0 项", () => {
    const t = collectThreads({
      playerName: "沈砚",
      items: [{ name: "铜牌" }, { name: "伤药" }],
      relations: [{ a: "沈砚", b: "阿蛮", level: 20 }],
      places: { visited: ["东市", "东市", "渡口"] },
    });
    expect(t.line).toBe("本程留下 2 样东西、1 段关系、2 个地方");
    expect(t.total).toBe(5);
  });

  it("只有事实时也能拼出人话", () => {
    const t = collectThreads({
      playerName: "沈砚",
      events: [{ text: "渡口封了", round: 1, importance: "major" }],
    });
    expect(t.line).toBe("本程留下 1 条记下的事");
  });
});

describe("splitCausality：埋着 / 已经回响", () => {
  it("未触发的进 planted，并在缺 description 时兜底空串", () => {
    const { planted, paid } = splitCausality([
      { subject: "欠阿蛮一条命", description: "她会来讨", plantedRound: 2 },
      { subject: "无名之债", plantedRound: 4 },
    ]);
    expect(planted).toEqual([
      { subject: "欠阿蛮一条命", description: "她会来讨", plantedRound: 2 },
      { subject: "无名之债", description: "", plantedRound: 4 },
    ]);
    expect(paid).toEqual([]);
  });

  it("已触发的进 paid；空数组两组都空", () => {
    const { planted, paid } = splitCausality([
      { subject: "旧债", description: "已经还了", plantedRound: 1, triggered: true },
      { subject: "新债", triggered: false },
    ]);
    expect(paid).toEqual([{ subject: "旧债", description: "已经还了", plantedRound: 1 }]);
    expect(planted).toEqual([{ subject: "新债", description: "" }]);

    const empty = splitCausality([]);
    expect(empty.planted).toEqual([]);
    expect(empty.paid).toEqual([]);
  });
});
