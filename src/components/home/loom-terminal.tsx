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
  MAX_TILT_DEG,
  card3dTransform,
  pointerToTilt,
  resetTilt,
  tiltLabel,
  type Tilt,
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

export function LoomTerminal({ label = "终端面板" }: { label?: string }) {
  const [tilt, setTilt] = useState<Tilt>(resetTilt());
  const [hovering, setHovering] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // 指针在卡片内的位置连续决定姿态：右半边往右倒、上半边往后仰。
  // 不用任何点击——用户的两次要求都是「悬浮到哪儿就倒哪儿」。
  const follow = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (!el) return;
    // 有些环境（jsdom、部分旧 WebView）的 PointerEvent 不带坐标：拿不到就不动，
    // 不能让姿态变成 rotateY(NaNdeg)
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    setTilt(pointerToTilt(e.clientX, e.clientY, el.getBoundingClientRect()));
  };

  const intensity = Math.abs(tilt.deg) / MAX_TILT_DEG;

  return (
    <div className={`yb-float${hovering ? " is-hovering" : ""}`}>
      <div
        ref={cardRef}
        className={`yb-term${hovering ? " is-hot" : ""}`}
        style={{
          transform: card3dTransform(tilt),
          ["--yb-tilt" as string]: intensity.toFixed(3),
        }}
        onPointerEnter={(e) => { setHovering(true); follow(e); }}
        onPointerMove={follow}
        onPointerLeave={() => { setHovering(false); setTilt(resetTilt()); }}
        role="img"
        aria-label={`${label}，${tiltLabel(tilt)}。鼠标移到哪边就往哪边倒，移开自动回正`}
      >
        {/* 旋钮只是装饰：没有任何点击交互，姿态完全由指针位置决定 */}
        <div className="yb-dial" aria-hidden="true">
          <span className="yb-knob" style={{ transform: `rotate(${tilt.deg}deg)` }}>
            <span className="yb-knob-mark" />
          </span>
        </div>

        <div className="yb-term-bar">
          <i /><i /><i />
          <span className="yb-term-path">chapter · 第 43 章</span>
          <span className="yb-term-tilt">{`${tilt.deg > 0 ? "+" : ""}${tilt.deg.toFixed(0)}°`}</span>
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
        <span>悬浮到哪边就往哪边倒</span>
        <span className="yb-hint-sep">·</span>
        <span>移开自动回正</span>
      </p>
    </div>
  );
}

export default LoomTerminal;
