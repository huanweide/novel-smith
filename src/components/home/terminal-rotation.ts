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
