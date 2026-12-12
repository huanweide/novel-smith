import { describe, it, expect } from "vitest";
import {
  MAX_PITCH_DEG,
  MAX_TILT_DEG,
  card3dTransform,
  pointerToTilt,
  pointerToUnit,
  resetTilt,
  tiltLabel,
} from "./terminal-rotation";

/**
 * 2026-12-12 用户口径（两次纠正后定稿）：
 *   ① 不许点击：悬浮到卡片右侧就往右倒，不用点；
 *   ② 是连续倾倒，不是一格一格拧；
 *   ③ 全程都是悬浮态：离开才回正。
 */
const rect = { left: 100, top: 200, width: 400, height: 200 };

describe("指针位置 → 倾倒姿态", () => {
  it("正中不动", () => {
    expect(pointerToTilt(300, 300, rect)).toEqual({ deg: 0, pitch: 0 });
    expect(card3dTransform(resetTilt())).toBe("rotateY(0deg) rotateX(0deg)");
  });

  it("离开中线就有最小响应，不会看起来没动", () => {
    // 卡片宽 400，指针在中心右侧 40px（nx=0.2）：纯比例只有 3.4°，加了最小响应要 ≥5°
    const t = pointerToTilt(340, 300, rect);
    expect(t.deg).toBeGreaterThanOrEqual(5);
    // 正中仍是 0，避免"没碰就倒"
    expect(pointerToTilt(300, 300, rect).deg).toBe(0);
  });

  it("悬停在右半边就往右倒，越靠边角度越大", () => {
    const mid = pointerToTilt(350, 300, rect);
    const right = pointerToTilt(500, 300, rect);
    expect(mid.deg).toBeGreaterThan(0);
    expect(right.deg).toBeGreaterThan(mid.deg);
    expect(right.deg).toBe(MAX_TILT_DEG);
  });

  it("悬停在左半边就往左倒", () => {
    expect(pointerToTilt(100, 300, rect).deg).toBe(-MAX_TILT_DEG);
  });

  it("悬停在上半部往后仰、下半部往前俯，且不超过上限", () => {
    expect(pointerToTilt(300, 200, rect).pitch).toBe(MAX_PITCH_DEG);
    expect(pointerToTilt(300, 400, rect).pitch).toBe(-MAX_PITCH_DEG);
  });

  it("越界坐标会被夹住，不会转出上限", () => {
    const far = pointerToTilt(9999, -9999, rect);
    expect(far.deg).toBe(MAX_TILT_DEG);
    expect(far.pitch).toBe(MAX_PITCH_DEG);
    expect(pointerToUnit(9999, 0, rect).nx).toBe(1);
  });

  it("退化尺寸（0 宽高）不除零", () => {
    const t = pointerToTilt(0, 0, { left: 0, top: 0, width: 0, height: 0 });
    expect(Number.isFinite(t.deg)).toBe(true);
    expect(t).toEqual({ deg: 0, pitch: 0 });
  });

  it("读屏文案说清朝哪边", () => {
    expect(tiltLabel({ deg: 12, pitch: 0 })).toContain("向右倾倒 12°");
    expect(tiltLabel({ deg: -6, pitch: 0 })).toContain("向左倾倒 6°");
    expect(tiltLabel(resetTilt())).toContain("居中");
  });
});
