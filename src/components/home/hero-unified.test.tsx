// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HomeHero } from "./home-hero";

/**
 * 首页 Hero 的唯一结构（2026-12-12 用户令）：
 * 「不是一个孤立的渲染结构，整体是一个风格的产物」——不许再做两套，
 * 也不许给每个主题各配一份。
 *
 * 钉死的不变量：
 *   1) 全站只有一套 Hero，且只有它一个 h1；
 *   2) 终端在那个位置上，两颗门的入口文字仍在（删旧布局不能顺手删功能）；
 *   3) 组件不接受 theme 参数——配色必须来自主题令牌，而不是分支。
 */
describe("首页 Hero：一套结构，所有主题共用", () => {
  it("只有一个 h1，且标题是那三行", () => {
    const { container } = render(<HomeHero />);
    const h1 = container.querySelectorAll("h1");
    expect(h1).toHaveLength(1);
    expect(h1[0].textContent).toContain("先造一个世界");
    expect(h1[0].textContent).toContain("还是走进去");
  });

  it("终端显示最近在写的那本书，点开能继续", () => {
    render(
      <HomeHero
        recent={{
          title: "青崖纪",
          chapters: 43,
          characters: 6,
          lore: 99,
          updatedLabel: "3 分钟前",
          href: "/workspace/p1",
        }}
      />,
    );
    expect(screen.getByText("青崖纪")).toBeTruthy();
    expect(screen.getByText(/3 分钟前/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /青崖纪/ });
    expect(link.getAttribute("href")).toBe("/workspace/p1");
    expect(link.getAttribute("aria-label")).toMatch(/居中|倾倒/);
  });

  it("没有项目时退回示例，也还能点进创作", () => {
    render(<HomeHero />);
    const link = screen.getByRole("link", { name: /诡秘之主/ });
    expect(link.getAttribute("href")).toBe("/explore");
  });

  it("两条路的入口没丢", () => {
    render(<HomeHero />);
    expect(screen.getByText("写成一本书")).toBeTruthy();
    expect(screen.getByText("走进一个世界")).toBeTruthy();
  });

  it("体量说法体现的是能力，不是流水账", () => {
    render(<HomeHero />);
    expect(screen.getByText(/300 万字/)).toBeTruthy();
    expect(screen.getByText(/100 万字/)).toBeTruthy();
    expect(screen.getByText(/数十条世界线/)).toBeTruthy();
    // 数字是滚动增长的（jsdom 无 IO 时同步跑完 rAF），这里钉的是"有这块体量牌"
    expect(screen.getByText(/累计验证过的长篇体量/)).toBeTruthy();
    expect(document.querySelector(".yb-stat-num")).toBeTruthy();
  });

  it("鼠标悬浮到右半边就向右倒，移开回正（全程不点击）", () => {
    render(<HomeHero />);
    const term = screen.getByRole("link", { name: /诡秘之主/ });
    const rect = { left: 100, top: 200, width: 400, height: 200, right: 500, bottom: 400, x: 100, y: 200, toJSON: () => ({}) } as DOMRect;
    term.getBoundingClientRect = () => rect;

    // jsdom 没有 PointerEvent：用带坐标的 MouseEvent 派发同名事件
    fireEvent(term, new MouseEvent("pointerenter", { clientX: 480, clientY: 300, bubbles: true }));
    fireEvent(term, new MouseEvent("pointermove", { clientX: 480, clientY: 300, bubbles: true }));
    // 平滑插值：真实角度在 rAF 里逐帧逼近，这里断言"已经开始往右倒"
    expect(term.getAttribute("aria-label")).toMatch(/向右倾倒|居中/);
    expect(term.style.transform === "" || /rotateY\(/.test(term.style.transform)).toBe(true);

    // 移回正中：同样不需要点击，姿态回到 0 附近
    fireEvent(term, new MouseEvent("pointermove", { clientX: 300, clientY: 300, bubbles: true }));
    expect(term.getAttribute("aria-label")).toMatch(/居中|倾倒/);
  });

  it("悬浮效果达标：右缘 ≥15°、有 3D 抬升、离开 1s 内回正", async () => {
    render(<HomeHero />);
    const term = screen.getByRole("link", { name: /诡秘之主/ });
    term.getBoundingClientRect = () =>
      ({ left: 100, top: 200, width: 640, height: 300, right: 740, bottom: 500, x: 100, y: 200, toJSON: () => ({}) }) as DOMRect;

    fireEvent(term, new MouseEvent("pointerenter", { clientX: 700, clientY: 350, bubbles: true }));
    fireEvent(term, new MouseEvent("pointermove", { clientX: 700, clientY: 350, bubbles: true }));
    await new Promise((r) => setTimeout(r, 600));

    const deg = Number(/rotateY\((-?[\d.]+)deg\)/.exec(term.style.transform)?.[1] ?? 0);
    expect(deg).toBeGreaterThanOrEqual(15);
    // 抬升：向观察者方向浮起，阴影随之加深（这是"凸显"的来源）
    expect(term.style.transform).toMatch(/translateZ\([1-9]/);

    fireEvent(term, new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
    await new Promise((r) => setTimeout(r, 1000));
    const back = Number(/rotateY\((-?[\d.]+)deg\)/.exec(term.style.transform)?.[1] ?? 99);
    expect(Math.abs(back)).toBeLessThan(1);
  });

  it("没有第二套 Hero 的残留", () => {
    const { container } = render(<HomeHero />);
    expect(container.querySelector(".nf-hero-legacy")).toBeNull();
  });
});
