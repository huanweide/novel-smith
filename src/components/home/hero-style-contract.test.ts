import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 样式的硬约束（2026-12-12 用户令）：
 * 「你可以看一下整体的 CSS 和前端是怎么计算的，不需要做成两套，
 *   也不用给每一个前端去做适配」。
 *
 * 这条测试读的是 Hero 那一段 CSS，检查三件事：
 *   1) 不按主题名分叉（不许 html.theme-xxx .yb-hero 这种）；
 *   2) 不写死调色板（颜色全部走 --nv-* 令牌）；
 *   3) 不存在「纸色变体」这种双份皮肤。
 */
const css = readFileSync(resolve(__dirname, "../../app/globals.css"), "utf8");

/** Hero 段：从 .yb-hero 到它后面的媒体查询之前 */
function heroBlock() {
  const start = css.indexOf(".yb-hero");
  const end = css.indexOf("@media", start);
  return css.slice(start, end > start ? end : start + 9000);
}

describe("Hero 样式：一套令牌，零主题分叉", () => {
  it("没有按主题名分叉的选择器", () => {
    expect(heroBlock()).not.toMatch(/html\.theme-[a-z-]+/);
  });

  it("没有写死的颜色（全部走 --nv-*）", () => {
    const block = heroBlock().replace(/var\(--[a-z0-9-]+\)/gi, "");
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(block).not.toMatch(/rgba?\(\s*\d/);
  });

  it("悬浮与 3D 靠 CSS，不靠内联写死", () => {
    const block = heroBlock();
    // 透视在容器、卡片自己 preserve-3d，绕轴旋转由 JS 的 transform 给（见 terminal-rotation）
    expect(block).toMatch(/perspective\s*:/);
    expect(block).toContain("preserve-3d");
    expect(block).toContain(":hover");
  });

  it("没有第二种皮肤（纸色变体）", () => {
    expect(css).not.toContain(".is-paper");
  });
});
