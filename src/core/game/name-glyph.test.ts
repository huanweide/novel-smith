/**
 * 名字色块（2026-11-30 用户定）。
 *
 * 两条最容易坏的地方：
 *   · 颜色不稳定（真随机 / 用了 Math.random）→ 每次刷新换色，被当成 bug；
 *   · 色板太接近 → 八个角色上屏糊成一片，「别太单调」就没做到。
 */
import { describe, it, expect } from "vitest";
import { glyphOf, glyphToneOf, personInitial, GLYPH_TONES, stripGlyphName } from "./name-glyph";

describe("颜色：同名同色", () => {
  it("同一个名字永远同一个颜色", () => {
    const a = glyphToneOf("沈观澜");
    const b = glyphToneOf("沈观澜");
    expect(a).toEqual(b);
    expect(a.bg).toBe(b.bg);
  });

  it("空名字有兜底，不崩也不返回 undefined", () => {
    expect(glyphToneOf("").bg).toBeTruthy();
    expect(glyphToneOf("   ").fg).toBeTruthy();
  });

  it("色板里的颜色都是合法的十六进制", () => {
    for (const t of GLYPH_TONES) {
      expect(t.bg).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(t.fg).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it("常见名字能散开（不是全落在同一个色上）", () => {
    const names = ["沈观澜", "老黄", "韩铁衣", "周掌柜", "巡丁", "照夜刀", "半张残页", "铜牌", "临江渡"];
    const used = new Set(names.map((n) => glyphToneOf(n).bg));
    // 九个名字至少用掉四种颜色——「别太单调」的最小证据
    expect(used.size).toBeGreaterThanOrEqual(4);
  });
});

describe("取字：人取首字，物取末字", () => {
  it("人取第一个有意义的字", () => {
    expect(personInitial("沈观澜")).toBe("沈");
    expect(personInitial("老黄")).toBe("老");
    // 开头的数字与标点跳过
    expect(personInitial("1 号巡丁")).toBe("号");
  });

  it("英文名首字母大写", () => {
    expect(personInitial("shadow")).toBe("S");
  });

  it("括号注释不算名字", () => {
    expect(stripGlyphName("旧刀（裹布已解）")).toBe("旧刀");
    expect(personInitial("沈观澜（旧捕头）")).toBe("沈");
  });

  it("空名给问号，绝不返回空串（空格子会被当成没东西）", () => {
    expect(personInitial("")).toBe("?");
    expect(personInitial("（只有括号）")).toBe("?");
  });

  it("物品沿用 2026-11-28 的末字判据", () => {
    expect(glyphOf("半张残页", "item")).toBe("页");
    expect(glyphOf("一两银子", "item")).toBe("银");
    expect(glyphOf("沈观澜", "person")).toBe("沈");
  });
});
