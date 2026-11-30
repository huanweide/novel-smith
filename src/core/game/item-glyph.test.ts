import { describe, expect, it } from "vitest";
import { itemGlyph, stripItemName } from "./item-glyph";

describe("itemGlyph：格子里那一个字", () => {
  it("取末尾的核心名词，不取量词首字（用户原例）", () => {
    expect(itemGlyph("半张长页")).toBe("页");
    expect(itemGlyph("夜刀")).toBe("刀");
    expect(itemGlyph("铜牌")).toBe("牌");
    expect(itemGlyph("一柄断刀")).toBe("刀");
  });

  it("末尾是虚词就往前挪一位", () => {
    expect(itemGlyph("一两银子")).toBe("银");
    expect(itemGlyph("三张符纸")).toBe("纸");
  });

  it("实字结尾不跳（钥匙取匙，不是钥）", () => {
    expect(itemGlyph("沈记药铺的钥匙")).toBe("匙");
  });

  it("括号注释不算名字", () => {
    expect(itemGlyph("半张长页（旧）")).toBe("页");
    expect(itemGlyph("断刀(残)")).toBe("刀");
    expect(stripItemName("半张长页（旧）")).toBe("半张长页");
  });

  it("空名与纯符号给问号，绝不返回空串", () => {
    expect(itemGlyph("")).toBe("?");
    expect(itemGlyph("   ")).toBe("?");
    expect(itemGlyph("《》")).toBe("?");
  });

  it("单字名原样返回", () => {
    expect(itemGlyph("酒")).toBe("酒");
    expect(itemGlyph("剑")).toBe("剑");
  });
});
