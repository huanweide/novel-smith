import { describe, it, expect } from "vitest";
import { buildPlaceTree, breadcrumbOf, levelOf, childrenOf, siblingsOf, addressOf } from "./place-tree";

/**
 * 地点树（2026-11-28）。
 *
 * 用户要的嵌套地图：斗界 › 西域 › 青州 › 天临城 › 北门城楼。
 * 关系从哪来——**字面包含**（「天临城北宅」确实在天临城里），
 * 加上存档里显式记过的父子。不用模型、不读正文猜。
 */

const T = (names: string[], parents?: Record<string, string>) => buildPlaceTree(names, parents);

describe("建树：字面包含", () => {
  it("「天临城北宅」挂在「天临城」下面", () => {
    const tree = T(["天临城", "天临城北宅", "北门城楼"]);
    expect(tree.nodes["天临城北宅"].parent).toBe("天临城");
    // 城楼不包含城名，不会挂进去——它是城里的地方，但字面上没有宿主
    expect(tree.nodes["北门城楼"].parent).toBe("");
    expect(tree.roots).toContain("天临城");
  });

  it("候选有多个时取最长（最近的那个宿主）", () => {
    const tree = T(["青州", "天临城", "天临城北宅"]);
    expect(tree.nodes["天临城北宅"].parent).toBe("天临城");
  });

  it("同层不能互为父子：两个茶楼是邻居", () => {
    const tree = T(["三更茶楼", "望江茶楼"]);
    expect(tree.nodes["望江茶楼"].parent).toBe("");
    expect(tree.roots).toEqual(["三更茶楼", "望江茶楼"]);
  });

  it("名字包含但同层也不挂：白石楼不是石楼的上级", () => {
    const tree = T(["石楼", "白石楼"]);
    expect(tree.nodes["白石楼"].parent).toBe("");
  });

  it("茶楼的后院在茶楼里——微处挂得上", () => {
    const tree = T(["三更茶楼", "三更茶楼后院"]);
    expect(tree.nodes["三更茶楼后院"].parent).toBe("三更茶楼");
    expect(tree.nodes["三更茶楼后院"].tier).toBe(5);
  });

  it("城装得下处：天临城北宅的正厅是第 5 层", () => {
    const tree = T(["天临城", "天临城北宅", "天临城北宅的正厅"]);
    expect(tree.nodes["天临城北宅的正厅"].parent).toBe("天临城北宅");
    expect(tree.nodes["天临城北宅的正厅"].tier).toBe(5);
  });

  it("一层层堆下去，深度跟着涨", () => {
    const tree = T(["青州", "青州城", "青州城北宅", "青州城北宅的正厅"]);
    // 「青州城」在「青州」里：中文里城是州的首府，父子成立
    expect(tree.nodes["青州城"].parent).toBe("青州");
    expect(tree.nodes["青州城"].depth).toBe(1);
    expect(tree.nodes["青州城北宅"].depth).toBe(2);
    expect(tree.nodes["青州城北宅的正厅"].depth).toBe(3);
  });
});

describe("从作者写的描述里认归属", () => {
  /**
   * 字面包含建不出「天临城在青州」——中文地名里这种事就是不在字面上写着。
   * 但作者写世界书时会写："临江渡在天临城北门外"。
   * 这一条只认"提到的那个地方比自己大一圈"，不认模糊的词。
   */
  it("正文提到更大的那个地方 → 挂上去", () => {
    const tree = buildPlaceTree(
      ["天临城", "临江渡"],
      null,
      { 临江渡: "天临城北门外的一处渡口，来往的多是盐船。" },
    );
    expect(tree.nodes["临江渡"].parent).toBe("天临城");
  });

  it("同级之间互提不挂（两处景点不能互相当爹）", () => {
    const tree = buildPlaceTree(
      ["三更茶楼", "望江茶楼"],
      null,
      { 三更茶楼: "与望江茶楼隔街相望。", 望江茶楼: "与三更茶楼隔街相望。" },
    );
    expect(tree.nodes["三更茶楼"].parent).toBe("");
    expect(tree.nodes["望江茶楼"].parent).toBe("");
  });

  it("字面包含优先于正文提到（最硬的证据先说话）", () => {
    const tree = buildPlaceTree(
      ["天临城", "青州", "天临城北宅"],
      null,
      { 天临城北宅: "青州天临城的老宅。" },
    );
    expect(tree.nodes["天临城北宅"].parent).toBe("天临城");
  });

  it("多个更大的候选时取最近（tier 最深）的那个", () => {
    const tree = buildPlaceTree(
      ["西域", "青州", "临江渡"],
      { 青州: "西域" },
      { 临江渡: "西域青州境内的一处渡口。" },
    );
    expect(tree.nodes["临江渡"].parent).toBe("青州");
  });
});

describe("显式父子优先", () => {
  it("存档里记过的父子胜过字面推断", () => {
    // 字面上「临江渡」不含任何别的名字，但存档说它属于青州
    const tree = T(["青州", "临江渡"], { 临江渡: "青州" });
    expect(tree.nodes["临江渡"].parent).toBe("青州");
    expect(breadcrumbOf(tree, "临江渡")).toEqual(["青州", "临江渡"]);
  });

  it("写反的父子不认（处装不下州）", () => {
    const tree = T(["青州", "临江渡"], { 青州: "临江渡" });
    expect(tree.nodes["青州"].parent).toBe("");
    expect(tree.nodes["临江渡"].parent).toBe("");
  });

  it("指来指去成环时断开，不让树挂死", () => {
    const tree = T(["甲城", "乙城"], { 甲城: "乙城", 乙城: "甲城" });
    // 两条都因为"同层不能互为父子"被拒；即使层不同，防环也会断开
    expect(breadcrumbOf(tree, "甲城").length).toBeLessThanOrEqual(2);
    expect(Object.keys(tree.nodes)).toHaveLength(2);
  });

  it("父不在清单里就当没有（不凭空造一个节点）", () => {
    const tree = T(["临江渡"], { 临江渡: "根本不存在的州" });
    expect(tree.nodes["临江渡"].parent).toBe("");
    expect(Object.keys(tree.nodes)).toHaveLength(1);
  });
});

describe("分层视图", () => {
  const tree = T(["天临城", "天临城北宅", "天临城北宅的正厅", "三更茶楼"]);

  it("面包屑从最外层念到它自己", () => {
    expect(breadcrumbOf(tree, "天临城北宅的正厅")).toEqual([
      "天临城",
      "天临城北宅",
      "天临城北宅的正厅",
    ]);
  });

  it("看「天临城」这一层：画它的子，标出哪些还能再进", () => {
    const lv = levelOf(tree, "天临城");
    expect(lv.items).toEqual(["天临城北宅"]);
    expect(lv.enterable).toEqual(["天临城北宅"]); // 它下面还有正厅
    expect(lv.parent).toBe("");
  });

  it("看一间没有下级的屋子：画它的兄弟，不让界面变成空白", () => {
    const lv = levelOf(tree, "天临城北宅的正厅");
    expect(lv.items).toEqual(["天临城北宅的正厅"]);
    expect(lv.enterable).toEqual([]);
  });

  it("focus 为空或查不到 → 画根层", () => {
    expect(levelOf(tree, "").items).toEqual(tree.roots);
    expect(levelOf(tree, "不存在的地方").items).toEqual(tree.roots);
  });

  it("兄弟：同一个父下的并列地方，能互相「前往」", () => {
    expect(siblingsOf(tree, "天临城北宅")).toEqual(["天临城北宅"]);
    expect(childrenOf(tree, "天临城")).toEqual(["天临城北宅"]);
  });

  it("地址是链，不是坐标", () => {
    expect(addressOf(tree, "天临城北宅的正厅")).toBe("天临城 › 天临城北宅 › 天临城北宅的正厅");
    expect(addressOf(tree, "")).toBe("");
  });
});

describe("空与脏", () => {
  it("空清单返回空树，不抛错", () => {
    expect(T([]).roots).toEqual([]);
    expect(breadcrumbOf(T([]), "随便")).toEqual([]);
  });

  it("重复地名只算一次", () => {
    const tree = T(["天临城", "天临城", "天临城"]);
    expect(Object.keys(tree.nodes)).toHaveLength(1);
  });
});
