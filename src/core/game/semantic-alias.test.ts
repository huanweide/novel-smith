import { describe, it, expect } from "vitest";
import {
  resolveSemanticTarget,
  extractAliases,
  aggregateDetections,
} from "./semantic-alias";

describe("语义定向 · 别名（只认显式证据，绝不靠字猜）", () => {
  it("精确命中主名 → exact，不被别人的别名抢走", () => {
    const sheets = [
      { name: "黄老九", aliases: ["老黄"] },
      { name: "老黄" }, // 真有个人就叫老黄，主名优先
    ];
    expect(resolveSemanticTarget("老黄", sheets)).toEqual({ target: "老黄", via: "exact" });
  });

  it("命中卡上显式 aliases → 定向到主卡名（老黄=黄老九 同等定向）", () => {
    const sheets = [{ name: "黄老九", aliases: ["老黄", "九哥"] }];
    expect(resolveSemanticTarget("老黄", sheets)).toEqual({ target: "黄老九", via: "alias" });
    expect(resolveSemanticTarget("九哥", sheets)).toEqual({ target: "黄老九", via: "alias" });
  });

  it("背景里明写「人称老黄」→ 也算显式证据，定向到主卡", () => {
    const sheets = [{ name: "黄老九", background: "江湖人称老黄，早年走镖。" }];
    expect(resolveSemanticTarget("老黄", sheets)).toEqual({ target: "黄老九", via: "alias" });
  });

  it("没证据 → none，名字原样返回，不硬指（不清楚就不给语义定向）", () => {
    const sheets = [{ name: "黄老九", background: "走镖的。" }];
    const r = resolveSemanticTarget("老黄", sheets);
    expect(r).toEqual({ target: "老黄", via: "none" });
    // 关键：不能因为「老黄」像「黄老九」就合并——中文里老黄可能是任何人
    expect(r.target).not.toBe("黄老九");
  });

  it("空卡列表 / 空名字不崩", () => {
    expect(resolveSemanticTarget("老黄", [])).toEqual({ target: "老黄", via: "none" });
    expect(resolveSemanticTarget("", [{ name: "黄老九" }])).toEqual({ target: "", via: "none" });
  });

  it("只抽固定句式，不把叙述句误当别名", () => {
    expect(extractAliases("江湖人称老黄，又名九哥。")).toEqual(["老黄", "九哥"]);
    expect(extractAliases("老黄冲了上去，黄老九没动。")).toEqual([]);
    expect(extractAliases(undefined)).toEqual([]);
  });
});

describe("检测统计（正文右侧栏）", () => {
  it("三类去重计数，total 与 hasAny 正确", () => {
    const s = aggregateDetections({
      entities: ["老黄", "老黄", "沈掌柜"],
      items: ["屠龙刀"],
      addresses: ["阿蘅", "阿蘅"],
    });
    expect(s).toEqual({ entities: 2, items: 1, addresses: 1, total: 4, hasAny: true });
  });

  it("全空 → hasAny false（右侧栏不显示空卡）", () => {
    expect(aggregateDetections({ entities: [], items: [], addresses: [] })).toEqual({
      entities: 0, items: 0, addresses: 0, total: 0, hasAny: false,
    });
  });
});
