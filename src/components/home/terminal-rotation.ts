/**
 * 终端卡片"旋钮"的转动规则（纯函数，便于回归）。
 *
 * 交互约定：
 *   - 点卡片左半边 = 向左拧一格（-6°），点右半边 = 向右拧一格（+6°）
 *   - 最多拧到 ±18°（三格），到头不再继续
 *   - 角度落在 ±1.5° 内视为"旋钮朝上"，此时联动高亮/悬浮反馈
 *   - 双击复位到 0°
 */

export const STEP_DEG = 6;
export const MAX_TILT_DEG = 18;
/** 判"正上方"的容差：小于半个步进，避免抖动 */
export const TOP_TOLERANCE_DEG = 1.5;

export type TiltDirection = "left" | "right";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 拧一格：累积、限幅、靠近 0 时吸附回 0 */
export function stepRotation(current: number, direction: TiltDirection): number {
  const delta = direction === "right" ? STEP_DEG : -STEP_DEG;
  const next = clamp(current + delta, -MAX_TILT_DEG, MAX_TILT_DEG);
  return Math.abs(next) < TOP_TOLERANCE_DEG ? 0 : next;
}

/** 旋钮是否正朝上（决定是否亮起悬浮环） */
export function isKnobAtTop(deg: number): boolean {
  return Math.abs(deg) <= TOP_TOLERANCE_DEG;
}

/** 给读屏的文案：不能只靠视觉表达"转了" */
export function knobStateLabel(deg: number): string {
  if (isKnobAtTop(deg)) return "旋钮朝上";
  const side = deg > 0 ? "向右" : "向左";
  return `${side}倾斜 ${Math.abs(deg)}°`;
}

/** 复位 */
export function resetRotation(): number {
  return 0;
}

/**
 * 卡片在 3D 里的姿态（2026-12-12 用户令：拧过去以后整体要"往右旋转倾斜"）。
 *
 * 不是平面 rotate：绕 Y 轴转、并带一点绕 X 的俯仰，看起来像立在桌面上被人掰了一下。
 * 符号约定与 2D 一致——deg > 0 是右转，卡片右缘往屏幕里收。
 */
export function card3dTransform(deg: number): string {
  // 保留两位，避免 0.35 的浮点尾巴（-2.0999999999999996）写进 style
  const pitch = deg === 0 ? 0 : Math.round(-deg * 35) / 100;
  return `rotateY(${deg}deg) rotateX(${pitch}deg)`;
}

/** 拧动时的高亮强度：0 在正中，1 到最右/最左 */
export function tiltIntensity(deg: number): number {
  return Math.min(1, Math.abs(deg) / MAX_TILT_DEG);
}
