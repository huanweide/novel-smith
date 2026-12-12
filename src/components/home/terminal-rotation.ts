/**
 * 终端卡片的「悬浮即倾倒」规则（纯函数，跑在 60fps 的 pointermove 上）。
 *
 * 2026-12-12 用户两次纠正：
 *   - 不要点击：悬浮到哪儿就朝哪儿倒，全程都是悬浮态；
 *   - 不是一格一格拧：指针在卡片内的位置连续决定角度。
 *
 * 所以这里只做两件事：把指针坐标归一化成 -1..1，再映射成绕 Y 的倾倒与绕 X 的俯仰。
 * 离开时回正由组件负责调 resetTilt()。
 */

/** 左右倾倒的上限（度）：再大就不像面板，像翻牌 */
export const MAX_TILT_DEG = 22;
/** 上下俯仰的上限（度）：比左右小，避免正面看着变形 */
export const MAX_PITCH_DEG = 10;

export interface Tilt {
  /** 绕 Y：>0 向右倒，<0 向左倒 */
  deg: number;
  /** 绕 X：>0 上沿往后仰 */
  pitch: number;
}

/** 指针在元素内的相对位置 → -1..1（越界会夹住） */
export function pointerToUnit(px: number, py: number, rect: { left: number; top: number; width: number; height: number }): { nx: number; ny: number } {
  const clamp = (v: number) => Math.min(1, Math.max(-1, v));
  const nx = rect.width > 0 ? ((px - rect.left) / rect.width) * 2 - 1 : 0;
  const ny = rect.height > 0 ? ((py - rect.top) / rect.height) * 2 - 1 : 0;
  return { nx: clamp(nx), ny: clamp(ny) };
}

/** 位置 → 姿态：右半边向右倒、上半边向后仰，连续、无台阶 */
export function pointerToTilt(px: number, py: number, rect: { left: number; top: number; width: number; height: number }): Tilt {
  const { nx, ny } = pointerToUnit(px, py, rect);
  // 只要离开中线一点，就给一个最小倾倒（MIN_TILT_DEG）：
  // 纯比例映射在卡片正中只有 2°，用户会直接判定"没有悬浮效果"。
  const MIN_TILT_DEG = 5;
  const shaped = Math.abs(nx) < 0.06
    ? 0
    : Math.sign(nx) * (MIN_TILT_DEG + Math.abs(nx) * (MAX_TILT_DEG - MIN_TILT_DEG));
  // +0 把 -0 归一成 0：否则 style 里会写出 rotateX(-0deg)，快照与断言都难看
  const deg = Math.round(shaped * 100) / 100 + 0;
  const pitch = Math.round(-ny * MAX_PITCH_DEG * 100) / 100 + 0;
  return { deg: deg === 0 ? 0 : deg, pitch: pitch === 0 ? 0 : pitch };
}

/** 回正 */
export function resetTilt(): Tilt {
  return { deg: 0, pitch: 0 };
}

/** 给读屏的文案：不能说"转了"，要说清朝哪边 */
export function tiltLabel(t: Tilt): string {
  if (t.deg === 0 && t.pitch === 0) return "悬浮中，居中";
  const side = t.deg > 0 ? "右" : t.deg < 0 ? "左" : "平";
  return `悬浮中，向${side}倾倒 ${Math.abs(t.deg)}°`;
}

/** 卡片姿态：绕 Y 倾倒 + 绕 X 俯仰（透视在容器上） */
export function card3dTransform(t: Tilt): string {
  return `rotateY(${t.deg}deg) rotateX(${t.pitch}deg)`;
}
