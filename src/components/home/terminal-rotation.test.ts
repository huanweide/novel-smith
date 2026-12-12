import { describe, it, expect } from "vitest";
import {
  STEP_DEG,
  MAX_TILT_DEG,
  stepRotation,
  isKnobAtTop,
  knobStateLabel,
  resetRotation,
  card3dTransform,
  tiltIntensity,
} from "./terminal-rotation";

/**
 * 终端"旋钮"的转动规则（先写规矩，再写实现）。
 *
 * 产品要的是：点左边往左转、点右边往右转，转到"正上方"时旋钮要有悬浮反馈。
 * 所以需要三个纯函数：步进、角度上限、是否在正上方。它们不碰 DOM，便于反复回归。
 */
describe("terminal rotation", () => {
  it("从 0 开始：点左边转 -6°，点右边转 +6°", () => {
    expect(stepRotation(0, "left")).toBe(-STEP_DEG);
    expect(stepRotation(0, "right")).toBe(STEP_DEG);
  });

  it("连续点击会累积，但不超过 ±18°", () => {
    expect(stepRotation(6, "right")).toBe(12);
    expect(stepRotation(12, "right")).toBe(MAX_TILT_DEG);
    expect(stepRotation(MAX_TILT_DEG, "right")).toBe(MAX_TILT_DEG);
    expect(stepRotation(-12, "left")).toBe(-MAX_TILT_DEG);
    expect(stepRotation(-MAX_TILT_DEG, "left")).toBe(-MAX_TILT_DEG);
  });

  it("只有接近正上方（±1.5°）才算旋钮朝上，此时给悬浮高亮", () => {
    expect(isKnobAtTop(0)).toBe(true);
    expect(isKnobAtTop(1)).toBe(true);
    expect(isKnobAtTop(-1.4)).toBe(true);
    expect(isKnobAtTop(3)).toBe(false);
    expect(isKnobAtTop(-18)).toBe(false);
  });

  it("读屏文案跟着角度走，避免只靠视觉", () => {
    expect(knobStateLabel(0)).toBe("旋钮朝上");
    expect(knobStateLabel(-6)).toBe("向左倾斜 6°");
    expect(knobStateLabel(12)).toBe("向右倾斜 12°");
  });
});

describe("3D 姿态", () => {
  it("右转时绕 Y 正向旋转，并带一点俯仰", () => {
    expect(card3dTransform(6)).toBe("rotateY(6deg) rotateX(-2.1deg)");
  });

  it("正中时没有倾斜", () => {
    expect(card3dTransform(0)).toBe("rotateY(0deg) rotateX(0deg)");
    expect(tiltIntensity(0)).toBe(0);
  });

  it("强度按角度线性增长，到最右封顶 1", () => {
    expect(tiltIntensity(18)).toBe(1);
    expect(tiltIntensity(-18)).toBe(1);
    expect(tiltIntensity(6)).toBeCloseTo(1 / 3, 5);
  });
});
