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
import Link from "next/link";
import {
  MAX_TILT_DEG,
  pointerToTilt,
  resetTilt,
  tiltLabel,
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

export interface LoomBook {
  /** 书名（最近在写的这本） */
  title: string;
  /** 章节/节点数 */
  chapters: number;
  characters: number;
  lore: number;
  /** "3 分钟前" 这类相对时间 */
  updatedLabel: string;
  /** 点整张卡去哪（继续写） */
  href: string;
}

export function LoomTerminal({ book }: { book?: LoomBook }) {
  const cardRef = useRef<HTMLAnchorElement | null>(null);
  const target = useRef({ deg: 0, pitch: 0 });
  const current = useRef({ deg: 0, pitch: 0 });
  const raf = useRef<number | null>(null);
  const [label, setLabel] = useState("居中");
  const [hot, setHot] = useState(false);
  /** 抬升量：悬浮时整块朝观察者浮起，离开归零（"凸显"的真正来源） */
  const lift = useRef(0);
  const scale = useRef(1);
  /** 用户一旦碰过卡片，自动演示就让位（否则会在"回正"后又被拉歪） */
  const interacted = useRef(false);
  const demoTimers = useRef<number[]>([]);

  // 丝滑的关键：指针只改"目标姿态"，真正的角度每帧向目标插值（临界阻尼感的 0.16），
  // 指针再快也不会跳格；离开时目标归零，同一个循环把它慢慢推回去。
  const tick = useCallback(() => {
    const c = current.current;
    const t = target.current;
    c.deg += (t.deg - c.deg) * 0.16;
    c.pitch += (t.pitch - c.pitch) * 0.16;
    const hovering = t.deg !== 0 || t.pitch !== 0;
    const targetLift = hovering ? 10 + (Math.abs(t.deg) / MAX_TILT_DEG) * 22 : 0;
    lift.current += (targetLift - lift.current) * 0.16;
    const targetScale = hovering ? 1.02 : 1;
    scale.current += (targetScale - scale.current) * 0.16;
    const el = cardRef.current;
    if (el) {
      // 顺序很重要：先抬升再旋转，抬升量才不会被旋转带偏
      el.style.transform = `translateZ(${lift.current.toFixed(1)}px) scale(${scale.current.toFixed(3)}) rotateY(${c.deg.toFixed(2)}deg) rotateX(${c.pitch.toFixed(2)}deg)`;
      el.style.setProperty("--yb-tilt", (Math.abs(c.deg) / MAX_TILT_DEG).toFixed(3));
    }
    const settled = Math.abs(t.deg - c.deg) < 0.04 && Math.abs(t.pitch - c.pitch) < 0.04;
    if (settled) {
      c.deg = t.deg;
      c.pitch = t.pitch;
      raf.current = null;
      setLabel(tiltLabel({ deg: Math.round(t.deg), pitch: Math.round(t.pitch) }));
      return;
    }
    raf.current = requestAnimationFrame(tick);
  }, []);

  const kick = useCallback(() => {
    if (raf.current == null) raf.current = requestAnimationFrame(tick);
  }, [tick]);

  useEffect(() => () => { if (raf.current != null) cancelAnimationFrame(raf.current); }, []);

  // 刷新后先自己倒一次：用户不碰鼠标也能看到 3D 姿态（也顺手证明这条链路是通的）。
  // 任何指针交互会立即接管，不会和自动演示打架。
  useEffect(() => {
    const mq = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    if (mq?.matches) return;
    const sweep = (deg: number, pitch: number, at: number) => {
      demoTimers.current.push(window.setTimeout(() => {
        if (interacted.current) return;
        target.current = { deg, pitch };
        setLabel(tiltLabel({ deg: Math.round(deg), pitch: Math.round(pitch) }));
        kick();
      }, at));
    };
    sweep(12, -3, 900);
    sweep(-10, 2, 2100);
    sweep(0, 0, 3300);
    return () => demoTimers.current.forEach((t) => window.clearTimeout(t));
  }, [kick]);

  const follow = (e: React.PointerEvent<HTMLElement>) => {
    const el = cardRef.current;
    if (!el) return;
    if (!interacted.current) {
      interacted.current = true;
      demoTimers.current.forEach((t) => window.clearTimeout(t));
      demoTimers.current = [];
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    cancelRelease();
    const { deg, pitch } = pointerToTilt(e.clientX, e.clientY, el.getBoundingClientRect());
    target.current = { deg, pitch };
    setLabel(tiltLabel({ deg: Math.round(deg), pitch: Math.round(pitch) }));
    kick();
  };

  const releaseTimer = useRef<number | null>(null);
  const release = () => {
    setHot(false);
    if (releaseTimer.current != null) return;
    releaseTimer.current = window.setTimeout(() => {
      releaseTimer.current = null;
      target.current = resetTilt();
      kick();
    }, 120);
  };
  const cancelRelease = () => {
    if (releaseTimer.current != null) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }
  };
  useEffect(() => () => { if (releaseTimer.current != null) window.clearTimeout(releaseTimer.current); }, []);

  const title = book?.title ?? "诡秘之主 · 同人";
  const chapters = book?.chapters ?? 43;
  const characters = book?.characters ?? 6;
  const lore = book?.lore ?? 99;
  const updated = book?.updatedLabel ?? "刚刚";
  const href = book?.href ?? "/explore";

  return (
    <div
      className={`yb-float${hot ? " is-hovering" : ""}`}
      style={{ padding: "24px 28px", margin: "-24px -28px" }}
      onPointerMove={follow}
      onPointerEnter={(e) => { cancelRelease(); setHot(true); follow(e); }}
      onPointerLeave={release}
    >
      <Link
        ref={cardRef as unknown as React.Ref<HTMLAnchorElement>}
        href={href}
        className={`yb-term${hot ? " is-hot" : ""}`}
        onPointerEnter={(e) => { setHot(true); follow(e); }}
        onPointerMove={follow}
        onPointerLeave={release}
        onPointerOut={(e) => {
          // 有的环境只发 pointerout、不发 pointerleave（jsdom / 部分 WebView）：
          // 指针真的离开本卡（relatedTarget 不在卡内）时也要回正
          const next = e.relatedTarget as Node | null;
          if (!next || !e.currentTarget.contains(next)) release();
        }}
        aria-label={`${title}，${label}。移到哪边往哪边倒，点开继续写`}
      >
        <div className="yb-dial" aria-hidden="true">
          <span className="yb-knob" style={{ transform: "rotate(0deg)" }}>
            <span className="yb-knob-mark" />
          </span>
        </div>

        <div className="yb-term-bar">
          <i /><i /><i />
          <span className="yb-term-path">最近在写 · {updated}</span>
          <span className="yb-term-tilt">{label.replace("悬浮中，", "").replace("居中", "居中")}</span>
        </div>

        <div className="yb-term-body">
          <p className="yb-book-title">{title}</p>
          <p className="yb-book-meta">
            <span><b>{chapters}</b> 章</span>
            <span className="yb-dot-sep" aria-hidden="true">·</span>
            <span><b>{characters}</b> 位人物</span>
            <span className="yb-dot-sep" aria-hidden="true">·</span>
            <span><b>{lore}</b> 条世界设定</span>
          </p>

          <div className="yb-chips">
            <span className="yb-chip" style={{ animationDelay: "160ms" }}>
              <b><CountUp to={312} duration={1000} start /></b> 本轮字数
            </span>
            <span className="yb-chip" style={{ animationDelay: "280ms" }}>
              <b><CountUp to={6} duration={900} start /></b> 条伏笔
            </span>
            <span className="yb-chip" style={{ animationDelay: "400ms" }}>
              <b><CountUp to={99.2} decimals={1} duration={1300} suffix="%" start /></b> 细节一致
            </span>
          </div>

          <div className="yb-bars" aria-hidden="true">
            <span style={{ width: "72%" }} />
            <span style={{ width: "46%" }} />
            <span style={{ width: "88%" }} />
          </div>

          <div className="yb-term-foot">
            <span>接着上次的断点，从这一章继续</span>
            <span className="yb-term-continue">继续写 →</span>
          </div>
        </div>
      </Link>

      <p className="yb-hint" aria-hidden="true">
        <span>悬浮到哪边就往哪边倒</span>
        <span className="yb-hint-sep">·</span>
        <span>点开继续写</span>
      </p>
    </div>
  );
}

export default LoomTerminal;
