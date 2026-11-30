import { describe, it, expect } from "vitest";
import { unseenHiddenPicks, mergeSeen } from "./item-visibility";

/**
 * 「你看见过」才在你那儿（2026-11-27 用户定）。
 *
 * 语义物品：不是靠界面翻他的背包，是**正文里写到的那件东西**才算数。
 * 探查按钮只是掷骰，成不成不一定——所以它不能是唯一入口。
 */
describe("item-visibility · 正文里点到才算看见", () => {
  const items = [
    { name: "短刀", owner: "老陈", hidden: false },        // 摆在砧上，谁都看得见
    { name: "半截玉簪", owner: "老陈", hidden: true },      // 藏在怀里
    { name: "带血的帕子", owner: "疤脸汉子", hidden: true },
  ];

  it("正文里写到了那件藏着的东西 → 算看见", () => {
    const r = unseenHiddenPicks({
      narrative: "他抬手时，怀里露出半截玉簪，很快又塞了回去。",
      items,
      playerName: "沈砚",
    });
    expect(r).toEqual([{ owner: "老陈", name: "半截玉簪" }]);
  });

  it("正文里没写到 → 不算看见（连提示都不给）", () => {
    const r = unseenHiddenPicks({
      narrative: "他坐在那儿，一直没说话。",
      items,
      playerName: "沈砚",
    });
    expect(r).toEqual([]);
  });

  it("明面上的东西不需要解锁（它本来就在卡上）", () => {
    const r = unseenHiddenPicks({
      narrative: "他把短刀搁在砧上，刀身还冒着白汽。",
      items,
      playerName: "沈砚",
    });
    expect(r).toEqual([]);
  });

  it("已经在「你已知」里的不重复记", () => {
    const r = unseenHiddenPicks({
      narrative: "他又摸了摸那半截玉簪。",
      items,
      playerName: "沈砚",
      known: { 老陈: ["半截玉簪"] },
    });
    expect(r).toEqual([]);
  });

  it("玩家自己身上的东西不算发现", () => {
    const r = unseenHiddenPicks({
      narrative: "你摸了摸自己怀里的半截玉簪。",
      items: [{ name: "半截玉簪", owner: "沈砚", hidden: true }],
      playerName: "沈砚",
    });
    expect(r).toEqual([]);
  });

  it("一个人一件事：两个 owner 同时被写到，各记各的", () => {
    const r = unseenHiddenPicks({
      narrative: "老陈怀里露出半截玉簪；另一边，疤脸汉子袖口掉了块带血的帕子。",
      items,
      playerName: "沈砚",
    });
    expect(r.map((x) => `${x.owner}:${x.name}`).sort()).toEqual([
      "疤脸汉子:带血的帕子",
      "老陈:半截玉簪",
    ]);
  });

  it("太短的名字不认（「刀」这种字在正文里到处都是）", () => {
    const r = unseenHiddenPicks({
      narrative: "他把刀递过来。",
      items: [{ name: "刀", owner: "老陈", hidden: true }],
      playerName: "沈砚",
    });
    expect(r).toEqual([]);
  });

  it("空正文 → 什么也没看见", () => {
    expect(unseenHiddenPicks({ narrative: "", items, playerName: "沈砚" })).toEqual([]);
  });
});

describe("item-visibility · 记进「你已知」", () => {
  it("按 owner 分组、去重", () => {
    const next = mergeSeen({ 老陈: ["短刀"] }, [
      { owner: "老陈", name: "短刀" },
      { owner: "老陈", name: "半截玉簪" },
    ]);
    expect(next["老陈"]).toEqual(["短刀", "半截玉簪"]);
  });

  it("从没记过的人也能新增", () => {
    expect(mergeSeen(undefined, [{ owner: "疤脸汉子", name: "带血的帕子" }])["疤脸汉子"]).toEqual([
      "带血的帕子",
    ]);
  });

  it("每人不留超过 20 条（卡不是无底洞）", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ owner: "老陈", name: `物品${i}` }));
    const next = mergeSeen({ 老陈: [] }, many);
    expect(next["老陈"].length).toBe(20);
    expect(next["老陈"][19]).toBe("物品29");
  });
});
