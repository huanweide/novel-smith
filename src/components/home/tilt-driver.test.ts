// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTiltDriver } from "./tilt-driver";

/**
 * 这个驱动是"真实鼠标 → 3D"这条链路的唯一入口，所以按行为测：
 * 喂坐标、推帧，断言姿态数值；离开后断言回正。
 * 用注入的假时钟，避免"等 600ms 再读"那种会随机器快慢变红的写法。
 */

const RECT = { left: 100, top: 200, width: 640, height: 300, right: 740, bottom: 500, x: 100, y: 200, toJSON: () => ({}) } as DOMRect;

function setup(opts: { releaseDelayMs?: number } = {}) {
  const card = document.createElement("a");
  card.getBoundingClientRect = () => RECT;
  document.body.appendChild(card);

  const frames: FrameRequestCallback[] = [];
  let now = 0;
  const driver = createTiltDriver({
    card,
    raf: (cb) => { frames.push(cb); return frames.length; },
    caf: () => {},
    now: () => now,
    releaseDelayMs: opts.releaseDelayMs ?? 120,
  });

  /** 推 n 帧（每帧 16ms），返回最后一帧的时间 */
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      now += 16;
      const cb = frames.shift();
      if (cb) cb(now);
    }
  };

  const move = (x: number, y: number) => {
    document.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
  };

  return { card, driver, tick, move };
}

describe("悬浮倾斜驱动", () => {
  beforeEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

  it("指针在右半边：姿态向右倒，并带抬升与缩放", () => {
    const { card, driver, tick, move } = setup();
    move(700, 350);            // 右缘附近
    tick(60);                  // 约 1 秒的帧
    const s = driver.state();
    expect(s.deg).toBeGreaterThan(19);
    expect(s.deg).toBeLessThanOrEqual(22);
    expect(s.lift).toBeGreaterThan(20);
    expect(s.scale).toBeGreaterThan(1.01);
    // 输出是 CSS 变量，不是内联 transform 字符串
    expect(card.style.getPropertyValue("--yb-deg")).toMatch(/deg$/);
    driver.destroy();
  });

  it("指针在左半边：方向相反", () => {
    const { driver, tick, move } = setup();
    move(120, 350);
    tick(60);
    expect(driver.state().deg).toBeLessThan(-19);
    driver.destroy();
  });

  it("卡片外的指针不触发（离开 120ms 后回正）", () => {
    vi.useFakeTimers();
    const { driver, tick, move } = setup();
    move(700, 350);
    tick(60);
    expect(driver.state().deg).toBeGreaterThan(10);

    move(2000, 2000);          // 移到远处
    vi.advanceTimersByTime(150);
    tick(90);
    expect(Math.abs(driver.state().deg)).toBeLessThan(1);
    expect(driver.state().lift).toBeLessThan(1);
    vi.useRealTimers();
    driver.destroy();
  });

  it("鼠标仅越界一瞬又回来：不会来回闪（hover intent 取消回正）", () => {
    vi.useFakeTimers();
    const { driver, tick, move } = setup();
    move(700, 350);
    tick(30);
    const before = driver.state().deg;

    move(2000, 2000);          // 越界
    vi.advanceTimersByTime(60); // 还没到 120ms
    move(700, 350);            // 又回来
    vi.advanceTimersByTime(200);
    tick(20);
    expect(driver.state().deg).toBeGreaterThan(before - 1);
    vi.useRealTimers();
    driver.destroy();
  });

  it("destroy 之后不再响应指针", () => {
    const { driver, tick, move } = setup();
    driver.destroy();
    move(700, 350);
    tick(30);
    expect(driver.state().deg).toBe(0);
  });
});
