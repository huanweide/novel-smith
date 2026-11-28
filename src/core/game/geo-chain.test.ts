import { describe, it, expect } from "vitest";
import { parseGeoChain, chainFromLoreTitles, formatGeoChain } from "./geo-chain";
import { buildPlaceTree, breadcrumbOf } from "./place-tree";

/**
 * 前置地理骨架（2026-11-28）。
 *
 * 用户原话：「地图是可以往外看的，至少地区需要前置设定，
 * 比如这里是东荒-天神州-天临城 三个嵌套」。
 * 这里钉的是"写进去就要认"：不管他用什么分隔符，三条链都要立起来。
 */

describe("解析写法", () => {
  it("用户举的那个例子：东荒-天神州-天临城", () => {
    const g = parseGeoChain("东荒-天神州-天临城");
    expect(g.chains).toEqual([["东荒", "天神州", "天临城"]]);
    expect(g.parents).toEqual({ 天神州: "东荒", 天临城: "天神州" });
    expect(g.names).toEqual(["东荒", "天神州", "天临城"]);
  });

  it("各种分隔符都认（› / > / → / ／ / — / 顿号）", () => {
    // 不认空格：地名本身可能带空格（「镇北侯府 · 西堂」），空格当分隔符会把一个名字劈成两层
    for (const sep of ["›", ">", "→", "／", "/", "—", "、"]) {
      const g = parseGeoChain(`东荒${sep}天神州${sep}天临城`);
      expect(g.chains[0]).toEqual(["东荒", "天神州", "天临城"]);
    }
  });

  it("多行 = 多条链（几个互不相干的地界）", () => {
    const g = parseGeoChain("东荒 › 天神州 › 天临城\n西漠 › 定远州");
    expect(g.chains).toHaveLength(2);
    expect(g.parents).toEqual({ 天神州: "东荒", 天临城: "天神州", 定远州: "西漠" });
  });

  it("二维数组最明确", () => {
    const g = parseGeoChain([["东荒", "天神州", "天临城"]]);
    expect(g.chains[0]).toHaveLength(3);
  });

  it("一维数组按「每个元素一行」处理", () => {
    const g = parseGeoChain(["东荒 › 天神州", "天临城"]);
    expect(g.chains).toHaveLength(2);
  });

  it("单字层级丢掉（中文里没有两个字以内的地名层级）", () => {
    const g = parseGeoChain("州 › 天临城");
    expect(g.chains[0]).toEqual(["天临城"]);
  });

  it("空 / 脏值返回空骨架，不抛错", () => {
    expect(parseGeoChain("").chains).toEqual([]);
    expect(parseGeoChain(null).parents).toEqual({});
    expect(parseGeoChain({ foo: 1 }).chains).toEqual([]);
  });
});

describe("防环与重复", () => {
  it("同一个地名重复出现只算一次", () => {
    const g = parseGeoChain("东荒 › 东荒 › 天神州");
    expect(g.chains[0]).toEqual(["东荒", "天神州"]);
  });

  it("两条链互相指对方 → 断开，不让树挂死", () => {
    const g = parseGeoChain("甲城 › 乙城\n乙城 › 甲城");
    // 两条链各挂一次，成环的那一条被清掉
    const keys = Object.keys(g.parents);
    expect(keys.length).toBeLessThanOrEqual(1);
  });

  it("同一个地方出现在两条链里，取更深的父（更具体的归属）", () => {
    const g = parseGeoChain("东荒 › 青州\n东荒 › 天神州 › 青州");
    expect(g.parents["青州"]).toBe("天神州");
  });
});

describe("接上树", () => {
  it("解析出来的 parents 直接能建出三层", () => {
    const g = parseGeoChain("东荒 › 天神州 › 天临城 › 北门城楼");
    const tree = buildPlaceTree(g.names, g.parents);
    expect(breadcrumbOf(tree, "北门城楼")).toEqual(["东荒", "天神州", "天临城", "北门城楼"]);
    expect(tree.roots).toEqual(["东荒"]);
  });

  it("「东荒」被判成域，不是一处地方，整条链才立得住", () => {
    const g = parseGeoChain("东荒 › 天神州 › 天临城");
    const tree = buildPlaceTree(g.names, g.parents);
    expect(tree.nodes["东荒"].tier).toBe(1);
    expect(tree.nodes["天神州"].tier).toBe(2);
    expect(tree.nodes["天临城"].tier).toBe(3);
  });
});

describe("从世界书标题反推骨架", () => {
  it("界/域/州/城 各一条 → 串成一条链", () => {
    const chains = chainFromLoreTitles(["天神州", "天临城", "东荒"]);
    expect(chains).toEqual([["东荒", "天神州", "天临城"]]);
  });

  it("同一层有两个 → 不串（这世界是多枝的，硬串就是编）", () => {
    expect(chainFromLoreTitles(["东荒", "西荒", "天神州"])).toEqual([]);
  });

  it("只有一层 → 不成链", () => {
    expect(chainFromLoreTitles(["天临城"])).toEqual([]);
  });

  it("场所不进骨架（茶楼不该出现在世界顶层）", () => {
    const chains = chainFromLoreTitles(["东荒", "天神州", "三更茶楼"]);
    expect(chains).toEqual([["东荒", "天神州"]]);
  });

  it("格式化成一句话", () => {
    expect(formatGeoChain(["东荒", "天神州", "天临城"])).toBe("东荒 › 天神州 › 天临城");
  });
});
