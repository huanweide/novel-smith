/**
 * 悬浮倾斜的**唯一**驱动（2026-12-12 重构）。
 *
 * 之前姿态分散在四处：TS 常量、组件里的三个 0.16 插值、CSS 的 transition、
 * CSS 的 inline transform 字符串。改一个手感要动三个文件，而且 transform
 * 被 rAF 和 CSS transition 各插值一遍——没人能说清哪一层在生效。
 *
 * 现在：本模块吃掉全部数学与时间，唯一输出是四个 CSS 变量；
 * `.yb-term` 用这些变量拼 transform，CSS 里不再有 transition: transform。
 *
 * 事件也只有一个来源：document 上的 pointermove（被动监听）。
 * 不再依赖"指针恰好落在某个元素上"，因此不会被漂浮动画、负 margin 命中盒、
 * 子元素层级影响 —— 只要指针在卡片矩形（可外扩）内，就倾倒。
 */

import { MAX_PITCH_DEG, MAX_TILT_DEG, pointerToTilt } from "./terminal-rotation";

export interface TiltDriverOptions {
  /** 卡片本体（决定矩形与 transform） */
  card: HTMLElement;
  /** 命中区外扩（像素）：贴在边缘也算 */
  hitPadding?: number;
  /** 每秒向目标逼近的比例 */
  lerp?: number;
  /** 基础抬升 / 随角度增加的抬升 */
  liftBase?: number;
  liftRange?: number;
  /** 悬停缩放 */
  hoverScale?: number;
  /** 离开后多久回正（hover intent） */
  releaseDelayMs?: number;
  /** 供测试注入 */
  raf?: (cb: FrameRequestCallback) => number;
  caf?: (id: number) => void;
  now?: () => number;
}

export interface TiltDriver {
  destroy(): void;
  /** 供测试：读当前姿态 */
  state(): { deg: number; pitch: number; lift: number; scale: number };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function createTiltDriver(options: TiltDriverOptions): TiltDriver {
  const {
    card,
    hitPadding = 32,
    lerp = 16,
    liftBase = 10,
    liftRange = 22,
    hoverScale = 1.02,
    releaseDelayMs = 120,
  } = options;
  const raf = options.raf ?? ((cb) => requestAnimationFrame(cb));
  const caf = options.caf ?? ((id) => cancelAnimationFrame(id));

  const current = { deg: 0, pitch: 0, lift: 0, scale: 1 };
  const target = { deg: 0, pitch: 0, lift: 0, scale: 1 };
  let frame: number | null = null;
  let lastTick = options.now?.() ?? 0;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  /** 进入瞬间的静止矩形：倾斜后 getBoundingClientRect 会缩，不能每帧拿它算角度 */
  let restRect: DOMRect | null = null;

  const write = () => {
    card.style.setProperty("--yb-deg", current.deg.toFixed(2) + "deg");
    card.style.setProperty("--yb-pitch", current.pitch.toFixed(2) + "deg");
    card.style.setProperty("--yb-lift", current.lift.toFixed(1) + "px");
    card.style.setProperty("--yb-scale", current.scale.toFixed(3));
    card.style.setProperty("--yb-tilt", clamp01(Math.abs(current.deg) / MAX_TILT_DEG).toFixed(3));
  };

  const step = (timestamp: number) => {
    if (destroyed) return;
    const dt = lastTick ? Math.min(64, Math.max(8, timestamp - lastTick)) : 16;
    lastTick = timestamp;
    // 指数逼近：与帧率无关，慢机器上也不会变慢
    const k = 1 - Math.exp((-lerp * dt) / 1000);
    current.deg += (target.deg - current.deg) * k;
    current.pitch += (target.pitch - current.pitch) * k;
    current.lift += (target.lift - current.lift) * k;
    current.scale += (target.scale - current.scale) * k;

    const settled =
      Math.abs(target.deg - current.deg) < 0.05 &&
      Math.abs(target.pitch - current.pitch) < 0.05 &&
      Math.abs(target.lift - current.lift) < 0.05;
    if (settled) {
      current.deg = target.deg;
      current.pitch = target.pitch;
      current.lift = target.lift;
      current.scale = target.scale;
    }
    write();
    frame = settled ? null : raf(step);
  };

  const kick = () => {
    if (destroyed) return;
    if (frame != null) return;
    lastTick = 0;
    frame = raf(step);
  };

  const clearRelease = () => {
    if (releaseTimer != null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  };

  const release = () => {
    if (releaseTimer != null) return;
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      target.deg = 0;
      target.pitch = 0;
      target.lift = 0;
      target.scale = 1;
      kick();
    }, releaseDelayMs);
  };

  const onMove = (e: PointerEvent) => {
    if (destroyed) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    if (!restRect) restRect = card.getBoundingClientRect();
    const rect = restRect;
    if (rect.width === 0 || rect.height === 0) return;
    const inside =
      e.clientX >= rect.left - hitPadding &&
      e.clientX <= rect.right + hitPadding &&
      e.clientY >= rect.top - hitPadding &&
      e.clientY <= rect.bottom + hitPadding;
    if (!inside) {
      restRect = null;
      release();
      return;
    }
    clearRelease();
    const { deg, pitch } = pointerToTilt(e.clientX, e.clientY, rect);
    target.deg = deg;
    target.pitch = pitch;
    const intensity = Math.abs(deg) / MAX_TILT_DEG;
    target.lift = liftBase + intensity * liftRange;
    target.scale = hoverScale;
    kick();
  };

  document.addEventListener("pointermove", onMove, { passive: true });

  return {
    state: () => ({ ...current }),
    destroy() {
      destroyed = true;
      clearRelease();
      document.removeEventListener("pointermove", onMove);
      if (frame != null) caf(frame);
      frame = null;
    },
  };
}

export const TILT_LIMITS = { maxTilt: MAX_TILT_DEG, maxPitch: MAX_PITCH_DEG };
