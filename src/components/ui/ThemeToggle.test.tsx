// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ThemeToggle } from "./ThemeToggle";

/**
 * v3.1.131：主题切换器下拉菜单原为 `absolute top-full`，而首页顶栏的父容器带
 * `overflow-x-auto`（会把 overflow-y 一并算成 auto）→ 菜单被容器裁掉，表现为
 * 「点『夜航』没反应、无法切换主题」。现改用 React Portal 渲染到 document.body +
 * fixed 定位，彻底脱离祖先裁剪。
 *
 * 这里把两条关键不变量钉死为回归守卫：
 *   1) 菜单必须挂在 document.body 下、且【不在】组件自身容器内（否则一旦父级有
 *      overflow/transform 又会被裁）；
 *   2) 选中主题后 html class 与 localStorage('nf-theme') 必须真实生效。
 */

const themeButton = () => screen.getByRole("button", { name: "切换界面风格" });
const bodyMenu = () => document.body.querySelector('[role="menu"]');
const menuItems = () =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));

describe("v3.1.131 ThemeToggle 菜单脱离容器裁剪", () => {
  beforeEach(() => {
    document.documentElement.className = "theme-xuan light";
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  it("默认渲染当前主题按钮；未点击时不渲染菜单", () => {
    const { container } = render(<ThemeToggle />);
    expect(themeButton()).toBeTruthy();
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(bodyMenu()).toBeNull();
  });

  it("点击后菜单渲染在 document.body 下，且不在组件容器内（防 overflow 裁剪）", () => {
    const { container } = render(<ThemeToggle />);
    fireEvent.click(themeButton());
    expect(bodyMenu()).not.toBeNull();
    // 关键不变量：菜单已脱离组件容器
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.body.contains(bodyMenu())).toBe(true);
  });

  it("选择「柔和深夜」后 html 加 theme-dusk + dark class 并写入 localStorage", () => {
    render(<ThemeToggle />);
    fireEvent.click(themeButton());
    const target = menuItems().find((b) => b.textContent?.includes("柔和深夜"));
    expect(target).toBeTruthy();
    fireEvent.click(target!);
    expect(document.documentElement.classList.contains("theme-dusk")).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);
    expect(localStorage.getItem("nf-theme")).toBe("theme-dusk");
    // 选择后菜单关闭
    expect(bodyMenu()).toBeNull();
  });

  it("Esc 关闭菜单", () => {
    render(<ThemeToggle />);
    fireEvent.click(themeButton());
    expect(bodyMenu()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(bodyMenu()).toBeNull();
  });

  it("右键按钮直接循环到下一档（宣纸朱墨 → GitHub 晴白）", () => {
    render(<ThemeToggle />);
    fireEvent.contextMenu(themeButton());
    expect(document.documentElement.classList.contains("theme-github")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("nf-theme")).toBe("theme-github");
  });

  it("菜单只含当前保留的 5 档主题（3 浅 + 2 深）", () => {
    render(<ThemeToggle />);
    fireEvent.click(themeButton());
    expect(menuItems()).toHaveLength(6); // 2026-12-12 新增「云笔星夜」后由 5 档变 6 档
  });

  it("旧主题偏好自动映射到保留主题，不会落到无配色状态", async () => {
    const { normalizeThemeId } = await import("./ThemeToggle");
    expect(normalizeThemeId("theme-dracula")).toBe("theme-dusk");
    expect(normalizeThemeId("theme-paper")).toBe("theme-xuan");
    expect(normalizeThemeId("theme-tokyo")).toBe("theme-dusk");
    expect(normalizeThemeId("theme-catppuccin")).toBe("theme-dusk");
    expect(normalizeThemeId("theme-solarized")).toBe("theme-xuan");
    expect(normalizeThemeId("theme-gruvbox")).toBe("theme-inkgold");
    expect(normalizeThemeId("unknown")).toBe("theme-xuan");
  });
});
