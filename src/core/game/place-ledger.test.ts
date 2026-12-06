import { describe, it, expect } from "vitest";
import {
  EMPTY_PLACES,
  cleanPlaceName,
  describePlaces,
  normalizePlaces,
  detectTravelIntent,
  registerPlace,
  resolvePlaceName,
  travelTo,
  type PlaceState,
} from "./place-ledger";

describe("cleanPlaceName", () => {
  it("从玩家自己的话里剥出地名，不猜不通的写法", () => {
    expect(cleanPlaceName("前往三更酒馆")).toBe("三更酒馆");
    expect(cleanPlaceName("来到「城西破庙」")).toBe("城西破庙");
    expect(cleanPlaceName("  。  ")).toBe("");
    expect(cleanPlaceName(null)).toBe("");
  });
});

describe("travelTo · 位置是字段，移动就是改字段", () => {
  it("第一次去：current 改了、地点进清单、访问次数 +1、标为新地方", () => {
    const r = travelTo(EMPTY_PLACES, "前往三更酒馆", 3);
    expect(r.moved).toBe(true);
    expect(r.isNew).toBe(true);
    expect(r.next.current).toBe("三更酒馆");
    expect(r.next.known).toContain("三更酒馆");
    expect(r.next.visits["三更酒馆"]).toBe(1);
    expect(r.next.lastRound).toBe(3);
  });

  it("隔几轮回去还认得：不是新地方，访问次数累加", () => {
    const first = travelTo(EMPTY_PLACES, "城西破庙", 2).next;
    const away = travelTo(first, "东市", 5).next;
    const back = travelTo(away, "城西破庙", 9);
    expect(back.isNew).toBe(false);
    expect(back.moved).toBe(true);
    expect(back.next.visits["城西破庙"]).toBe(2);
    expect(back.next.known).toEqual(expect.arrayContaining(["城西破庙", "东市"]));
  });

  it("去同一个地方不算移动（不谎报世界变了）", () => {
    const once = travelTo(EMPTY_PLACES, "东市", 1).next;
    expect(travelTo(once, "东市", 2).moved).toBe(false);
  });

  it("空名字不动状态，不把玩家挪到 undefined", () => {
    const r = travelTo(EMPTY_PLACES, "  ", 1);
    expect(r.moved).toBe(false);
    expect(r.next).toEqual(normalizePlaces(EMPTY_PLACES));
  });
});

describe("registerPlace / normalizePlaces", () => {
  it("听说了不等于去过：只进清单，不改当前位置", () => {
    const p = registerPlace(EMPTY_PLACES, "听人提起过「鬼市」");
    expect(p.current).toBe("");
    expect(p.known.length).toBe(1);
  });

  it("重复登记不产生重复格子", () => {
    const p = registerPlace(registerPlace(EMPTY_PLACES, "鬼市"), "鬼市");
    expect(p.known).toHaveLength(1);
  });

  it("当前所在地一定在「可去」清单里（否则地图画得出人画不出格）", () => {
    const p = normalizePlaces({ current: "鬼市", known: [], visits: {} });
    expect(p.known[0]).toBe("鬼市");
  });

  it("脏存档容错：字符串、数组、坏 visits 都不抛", () => {
    expect(() => normalizePlaces("鬼市")).not.toThrow();
    expect(() => normalizePlaces({ known: [1, null, "东市"], visits: { 东市: "3", "": 5 } })).not.toThrow();
    expect(normalizePlaces({ known: [1, null, "东市"], visits: { 东市: "3" } }).visits["东市"]).toBe(3);
  });

  it("清单有上限，长会话不会无限膨胀", () => {
    let p = EMPTY_PLACES;
    for (let i = 0; i < 60; i += 1) p = registerPlace(p, `地方${i}`);
    expect(p.known.length).toBeLessThanOrEqual(24);
  });

  it("describePlaces 只陈述已知事实，不写世界常识", () => {
    const p = travelTo(registerPlace(EMPTY_PLACES, "东市"), "鬼市", 1).next;
    const s = describePlaces(p);
    expect(s).toContain("「鬼市」");
    expect(s).toContain("「东市」");
    expect(s).not.toContain("关门");
    expect(s).not.toContain("要半天");
  });
});

/**
 * 同一地方的简写归一（2026-11-27）。
 *
 * 真机（主链冒烟）：地点流水「三更茶楼 → 三更茶楼 → 茶楼」——同一家店，
 * 正文先写全名、后写简称，账上就多出一格。判据只用后缀，且恰有一个候选才认。
 */
describe("resolvePlaceName：简称归到全名", () => {
  const withShop = { ...EMPTY_PLACES, known: ["三更茶楼"], current: "三更茶楼", visits: { 三更茶楼: 2 } };

  it("已知全名，来简称 → 认全名", () => {
    expect(resolvePlaceName(withShop, "茶楼")).toEqual({ name: "三更茶楼", replace: null });
  });

  it("已知简称，来全名 → 升级（replace 旧名）", () => {
    const prev = { ...EMPTY_PLACES, known: ["茶楼"], current: "茶楼", visits: { 茶楼: 1 } };
    expect(resolvePlaceName(prev, "三更茶楼")).toEqual({ name: "三更茶楼", replace: "茶楼" });
  });

  it("两个候选时不猜，原样登记", () => {
    const prev = { ...EMPTY_PLACES, known: ["三更茶楼", "望江茶楼"], current: "三更茶楼", visits: {} };
    expect(resolvePlaceName(prev, "茶楼")).toEqual({ name: "茶楼", replace: null });
  });

  it("毫不相干的短名不硬凑", () => {
    expect(resolvePlaceName(withShop, "鬼市")).toEqual({ name: "鬼市", replace: null });
  });
});

describe("registerPlace / travelTo：不给自己长重复格子", () => {
  it("登记简称时不新增，也不改当前位置", () => {
    const prev = { ...EMPTY_PLACES, known: ["三更茶楼"], current: "三更茶楼", visits: { 三更茶楼: 2 } };
    const next = registerPlace(prev, "茶楼");
    expect(next.known).toEqual(["三更茶楼"]);
    expect(next.current).toBe("三更茶楼");
  });

  it("登记全名时把旧简称升级掉：清单只留长名，访问次数并过去，current 跟着改", () => {
    const prev = { ...EMPTY_PLACES, known: ["茶楼"], current: "茶楼", visits: { 茶楼: 3 } };
    const next = registerPlace(prev, "三更茶楼");
    expect(next.known).toEqual(["三更茶楼"]);
    expect(next.current).toBe("三更茶楼");
    expect(next.visits).toEqual({ 三更茶楼: 3 });
    expect(next.visits["茶楼"]).toBeUndefined();
  });

  it("走到简称时认全名：不新增格子，isNew=false，全名的访问次数 +1", () => {
    const prev = { ...EMPTY_PLACES, known: ["三更茶楼"], current: "", visits: { 三更茶楼: 1 } };
    const r = travelTo(prev, "茶楼", 3);
    expect(r.to).toBe("三更茶楼");
    expect(r.isNew).toBe(false);
    expect(r.next.known).toEqual(["三更茶楼"]);
    expect(r.next.visits["三更茶楼"]).toBe(2);
  });
});

/**
 * 「往 X 走」也算出发（2026-11-27 真机）。
 *
 * 玩家写「我出门往三更茶楼走，想打听漕帮的事」，`extractDestination` 只认
 * 「去 / 前往 / 赶往」，不认「往 … 走」；正文兜底又只在 current 空着时才设。
 * 结果说了要去，账上一动不动，一直停在上一处——开放世界的"我在哪"不跟随，
 * 同地事件、探索、据点全跟着错位。
 */
describe("detectTravelIntent：说得出口的地名就该走得到", () => {
  const names = ["三更茶楼", "茶楼", "临江渡", "漕帮码头"];

  it("「往三更茶楼走」→ 认全名（不让简称抢先）", () => {
    expect(detectTravelIntent("我出门往三更茶楼走，想打听漕帮的事", names, "临江渡")).toBe("三更茶楼");
  });

  it("「去码头」这种简称也认，只要候选里有", () => {
    expect(detectTravelIntent("我去漕帮码头看看", names, "临江渡")).toBe("漕帮码头");
  });

  it("否定句不算：说了不去就是不去", () => {
    expect(detectTravelIntent("我不去三更茶楼，就在这儿等着", names, "临江渡")).toBe("");
    expect(detectTravelIntent("别去茶楼", names, "临江渡")).toBe("");
  });

  it("未来计划不算已经抵达：等天黑再去矿洞时不能瞬移", () => {
    expect(detectTravelIntent("等天黑后，我要去漕帮码头找师父", names, "临江渡")).toBe("");
    expect(detectTravelIntent("打算明天去三更茶楼", names, "临江渡")).toBe("");
    expect(detectTravelIntent("我准备前往漕帮码头", names, "临江渡")).toBe("");
  });

  it("明确已经出发的句子仍然算移动", () => {
    expect(detectTravelIntent("我要去漕帮码头，现在就动身", names, "临江渡")).toBe("漕帮码头");
  });

  it("没有移动动词不算（坐着说话不动地方）", () => {
    expect(detectTravelIntent("我在三更茶楼坐下，听旁边桌上的人说话", names, "临江渡")).toBe("");
  });

  it("已经在那儿了就不算移动", () => {
    expect(detectTravelIntent("我在三更茶楼里走了一圈", names, "三更茶楼")).toBe("");
  });
});

/**
 * 2026-11-28 真机：世界书条目「九域三十六州地理」被当成地点写进了 extensions.places，
 * 地图第一格成了"一本书"，在场四个人全挤在书里。
 * 判据放在 cleanPlaceName（所有地名写入与读取的唯一闸口），不是堵调用方。
 */
describe("书名 / 卷名不当地点", () => {
  it("以「地理」「志」「图」「考」「录」「谱」结尾的一律清空", () => {
    expect(cleanPlaceName("九域三十六州地理")).toBe("");
    expect(cleanPlaceName("北境风物志")).toBe("");
    expect(cleanPlaceName("江湖谱")).toBe("");
  });

  it("真地名不受影响", () => {
    expect(cleanPlaceName("镇武司值房")).toBe("镇武司值房");
    expect(cleanPlaceName("临江渡")).toBe("临江渡");
    expect(cleanPlaceName("北门城楼")).toBe("北门城楼");
  });

  it("动作宾语片段不是地名：山北废弃矿洞找师", () => {
    expect(cleanPlaceName("山北废弃矿洞找师")).toBe("");
    const p = normalizePlaces({ current: "山北废弃矿洞找师", known: ["山北废弃矿洞找师", "临江渡"] });
    expect(p.current).toBe("");
    expect(p.known).toEqual(["临江渡"]);
  });

  it("存量脏值在读入时就被丢掉，不会顶替当前所在地", () => {
    const p = normalizePlaces({ current: "九域三十六州地理", known: ["断桥", "九域三十六州地理"] });
    expect(p.current).toBe("");
    expect(p.known).toEqual(["断桥"]);
  });
});

describe("travelTo 不丢别的账（2026-12-02 真机：搬家把地点图版本清零，图还在盘上却永不显示）", () => {
  it("states / avatars / parents 跟着人走：搬到哪都不能把已画好的图和此刻样子清零", () => {
    const prev: PlaceState = {
      ...EMPTY_PLACES,
      current: "临江渡",
      known: ["临江渡", "青州"],
      visits: { 临江渡: 2 },
      states: { 临江渡: { brief: "已成焦土，只剩焦木", round: 4 } },
      avatars: { 临江渡: 2, 青州: 1 },
      parents: { 临江渡: "青州" },
    };
    const r = travelTo(prev, "青州", 5);
    expect(r.next.current).toBe("青州");
    expect(r.next.states?.["临江渡"]?.brief).toBe("已成焦土，只剩焦木");
    expect(r.next.avatars).toEqual({ 临江渡: 2, 青州: 1 });
    expect(r.next.parents).toEqual({ 临江渡: "青州" });
    expect(r.next.visits["青州"]).toBe(1);
  });

  it("简称升级时全账改名：旧名在 states/avatars/parents 上的键一起换成新名", () => {
    const prev: PlaceState = {
      ...EMPTY_PLACES,
      current: "茶楼",
      known: ["茶楼"],
      visits: { 茶楼: 3 },
      states: { 茶楼: { brief: "掌柜换了人", round: 2 } },
      avatars: { 茶楼: 1 },
      parents: { 茶楼: "青州" },
    };
    const r = travelTo(prev, "三更茶楼", 3);
    expect(r.to).toBe("三更茶楼");
    expect(r.next.known).toEqual(["三更茶楼"]);
    expect(r.next.states?.["三更茶楼"]?.brief).toBe("掌柜换了人");
    expect(r.next.states?.["茶楼"]).toBeUndefined();
    expect(r.next.avatars).toEqual({ 三更茶楼: 1 });
    expect(r.next.parents).toEqual({ 三更茶楼: "青州" });
  });
});
