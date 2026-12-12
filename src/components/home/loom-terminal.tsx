"use client";

/**
 * 悬浮终端面板（可复用）。
 *
 * 从「云笔星夜」hero 里抽出来的：同一块面板既要能放在新主题 hero 右侧，
 * 也要能放回原来的「宣纸朱墨」两道门布局里（用户 2026-12-12 要求
 * 「这个终端完全可以用在右边『世界线已就绪』那个位置」）。
 *
 * 三个动效：整块左右漂 → 点左右半边拧 ±6°（上限 ±18°）→ 芯片数字弹出后增长。
 * 旋钮挂在卡片内部 top:-58px，随卡片一起转；转到正上方（±1.5°）亮外环。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  card3dTransform,
  isKnobAtTop,
  knobStateLabel,
  resetRotation,
  stepRotation,
  tiltIntensity,
} from "./terminal-rotation";

/** 数字增长：滚到视野内再跑；reduced-motion 直接给终值 */
export function CountUp({
  to,
  duration = 1100,
  decimals = 0,
  suffix = "",
  start = false,
}: {
  to: number;
  duration?: number;
  decimals?: number;
  suffix?: string;
  start?: boolean;
}) {
  const [n, setN] = useState(0);
  const ref = useRef<HTMLSpanElement | null>(null);
  const started = useRef(false);

  useEffect(() => {
    started.current = false;
    setN(0);
  }, [to]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 老浏览器 / 测试环境可能没有 matchMedia 与 IntersectionObserver：
    // 拿不到就按「不降级、直接跑」处理，不能让首页因为统计数字崩掉
    const mq = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    const reduce = mq?.matches ?? false;
    if (reduce) { setN(to); return; }
    const run = () => {
      if (started.current) return;
      started.current = true;
      const t0 = performance.now();
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / duration);
        setN(to * (1 - Math.pow(1 - k, 3)));
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    if (start) { run(); return; }
    if (typeof IntersectionObserver !== "function") { run(); return; }
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && run()),
      { threshold: 0.35 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [to, duration, start]);

  return (
    <span ref={ref} className="tabular-nums">
      {decimals > 0 ? n.toFixed(decimals) : Math.round(n).toLocaleString("zh-CN")}
      {suffix}
    </span>
  );
}

export function LoomTerminal() {
  const [tilt, setTilt] = useState(0);
  const [hovered, setHovered] = useState(false);
  const top = isKnobAtTop(tilt);

  const turn = useCallback((dir: "left" | "right") => setTilt((v) => stepRotation(v, dir)), []);

  return (
    <div
      className={`yb-float${hovered ? " is-hover" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDoubleClick={() => setTilt(resetRotation())}
    >
      <div
        className={`yb-term${hovered ? " is-hot" : ""}`}
        style={{
          transform: card3dTransform(tilt),
          ["--yb-tilt" as string]: String(tiltIntensity(tilt)),
        }}
        data-tilt={tilt}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          turn(e.clientX < r.left + r.width / 2 ? "left" : "right");
        }}
        role="button"
        tabIndex={0}
        aria-label={`终端面板，${knobStateLabel(tilt)}。点左半边向左转，点右半边向右转`}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") { e.preventDefault(); turn("left"); }
          if (e.key === "ArrowRight") { e.preventDefault(); turn("right"); }
          if (e.key === "Escape") { e.preventDefault(); setTilt(resetRotation()); }
        }}
      >
        <div className="yb-dial" style={{ transform: `translateX(-50%) rotate(${tilt}deg)` }}>
          <button
            type="button"
            className={`yb-knob${top ? " is-top" : ""}`}
            aria-label={`旋钮：${knobStateLabel(tilt)}`}
            title={`${knobStateLabel(tilt)} · 双击复位`}
            onPointerDown={(e) => {
              const r = e.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
              if (!r) return;
              turn(e.clientX < r.left + r.width / 2 ? "left" : "right");
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") { e.preventDefault(); turn("left"); }
              if (e.key === "ArrowRight") { e.preventDefault(); turn("right"); }
              if (e.key === "Escape") { e.preventDefault(); setTilt(resetRotation()); }
            }}
          >
            <span className="yb-knob-mark" aria-hidden="true" />
          </button>
        </div>

        <div className="yb-term-bar">
          <i /><i /><i />
          <span className="yb-term-path">chapter · 第 43 章</span>
          <span className="yb-term-tilt">{`${tilt > 0 ? "+" : ""}${tilt}°`}</span>
        </div>

        <div className="yb-term-body">
          <p className="yb-line">
            <span className="yb-caret" aria-hidden="true">›</span>
            他把账本推过来，笔尖在纸上停了一瞬。
          </p>
          <p className="yb-line yb-line-dim">
            <span className="yb-caret" aria-hidden="true">›</span>
            「名字。」掌柜说。
          </p>

          <div className="yb-chips">
            <span className="yb-chip" style={{ animationDelay: "900ms" }}>
              <b><CountUp to={312} duration={1000} start /></b> 本轮字数
            </span>
            <span className="yb-chip" style={{ animationDelay: "1050ms" }}>
              <b><CountUp to={6} duration={900} start /></b> 条伏笔
            </span>
            <span className="yb-chip" style={{ animationDelay: "1200ms" }}>
              <b><CountUp to={99.2} decimals={1} duration={1300} suffix="%" start /></b> 细节一致
            </span>
          </div>

          <div className="yb-bars" aria-hidden="true">
            <span style={{ width: "72%" }} />
            <span style={{ width: "46%" }} />
            <span style={{ width: "88%" }} />
          </div>

          <div className="yb-term-foot">
            <span>第 43 章 · 你扮演 克莱恩·莫雷格</span>
            <span className="yb-term-continue">继续 →</span>
          </div>
        </div>
      </div>

      <p className="yb-hint" aria-hidden="true">
        <span>← 点左边转</span>
        <span className="yb-hint-sep">·</span>
        <span>点右边转 →</span>
        <span className="yb-hint-sep">·</span>
        <span>双击复位</span>
      </p>
    </div>
  );
}

export default LoomTerminal;
