"use client";

/**
 * 云笔星夜 · Hero（theme-yunbi 专属）
 *
 * 动效三件：
 *   1) 渐进式初置：徽标 → 标题逐字 → 副文 → 按钮 → 终端 → 底部四栏，逐级淡入上浮
 *   2) 终端悬浮 + 可拧：整块 18s 左右漂；点左半边向左拧 6°、点右半边向右拧 6°（最多 ±18°）
 *      顶上的旋钮转到"正上方"时会亮起一圈悬浮光，提示"归位"
 *   3) 数字弹出后增长：chip 先弹一下，再 0→终值递增；底部四栏滚到 35% 才起跑
 *
 * 只在 html.theme-yunbi 下显示；其余主题仍走原来的「两道门」Hero。
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "@/components/ui/icons";
import {
  isKnobAtTop,
  knobStateLabel,
  resetRotation,
  stepRotation,
  MAX_TILT_DEG,
} from "./terminal-rotation";

/** 数字增长：滚到视野内再跑；reduced-motion 直接给终值 */
function CountUp({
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
  /** 外部已确认可见时直接从 0 起跑（chip 用）；否则交给 IntersectionObserver */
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
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

/** 逐字出现 */
function Chars({ text, delay, step }: { text: string; delay: number; step: number }) {
  return (
    <>
      {Array.from(text).map((ch, i) => (
        <span key={`${ch}-${i}`} className="yb-char" style={{ animationDelay: `${delay + i * step}ms` }}>
          {ch}
        </span>
      ))}
    </>
  );
}

/** 六大核心能力：照参考站「六大核心 AI 写作能力」的文本设计与排布 */
const ABILITIES: { icon: IconName; title: string; desc: string; metric: string }[] = [
  { icon: "pencil", title: "AI 智能续写", desc: "基于你的文风与设定，接着往下写，不断人物语气。", metric: "单次 300 字" },
  { icon: "users", title: "AI 角色生成", desc: "外貌、性格、背景、关系网，一键生成能用的档案。", metric: "6 位在场" },
  { icon: "scroll", title: "AI 大纲规划", desc: "先把故事脉络与章纲排清楚，再动笔写正文。", metric: "章纲 / 卷纲" },
  { icon: "palette", title: "AI 文风润色", desc: "古风、冷叙事、轻喜剧，一键换成你要的腔调。", metric: "多文风" },
  { icon: "zap", title: "剧情冲突推演", desc: "给几个把人物逼到墙角的选项，让故事不停在原地。", metric: "3 条分支" },
  { icon: "shield", title: "一致性审核", desc: "人称、时间线、势力关系跨章核对，漂移提交前拦住。", metric: "99.2% 一致" },
];

export function YunbiHero() {
  const [tilt, setTilt] = useState(0);
  const [hovered, setHovered] = useState(false);
  const top = isKnobAtTop(tilt);

  const turn = useCallback((dir: "left" | "right") => setTilt((v) => stepRotation(v, dir)), []);

  return (
    <section className="yb-hero" aria-label="云笔星夜 · 欢迎">
      <div className="yb-glow" aria-hidden="true" />
      <div className="yb-grid" aria-hidden="true" />

      <div className="yb-inner">
        <div className="yb-copy">
          <span className="yb-pill yb-rise" style={{ animationDelay: "0ms" }}>
            <i className="yb-dot" />
            AI 驱动的世界构建引擎
          </span>

          <h1 className="yb-title yb-rise" style={{ animationDelay: "120ms" }}>
            <Chars text="先造一个世界，" delay={260} step={30} />
            <br />
            <Chars text="再决定写成书，" delay={620} step={30} />
            <br />
            <span className="yb-grad-text">
              <Chars text="还是走进去" delay={860} step={30} />
            </span>
            <Chars text="。" delay={1120} step={30} />
          </h1>

          <p className="yb-sub yb-rise" style={{ animationDelay: "420ms" }}>
            同一份人物、势力与力量体系。写成书，是章纲与正文；
            <br className="hidden md:block" />
            走进去，是第一人称的后果。
          </p>

          <div className="yb-cta yb-rise" style={{ animationDelay: "540ms" }}>
            <Link href="/explore" className="yb-btn yb-btn-primary">
              开始创作 <span aria-hidden="true">→</span>
            </Link>
            <Link href="/gamesaga" className="yb-btn yb-btn-ghost">
              进入一个世界
            </Link>
          </div>

          <div className="yb-trust yb-rise" style={{ animationDelay: "660ms" }}>
            <span><b><CountUp to={1248} duration={1600} /></b> 万字已生成</span>
            <span className="yb-sep" aria-hidden="true">·</span>
            <span><b><CountUp to={32} duration={1400} /></b> 条世界线</span>
            <span className="yb-sep" aria-hidden="true">·</span>
            <span>数据只存在你自己的库里</span>
          </div>
        </div>

        <div className="yb-stage">
          <div
            className={`yb-float${hovered ? " is-hover" : ""}`}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onDoubleClick={() => setTilt(resetRotation())}
          >
            <div
              className="yb-term"
              style={{ transform: `rotate(${tilt}deg)` }}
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
              }}
            >
              {/* 旋钮：跟着卡片一起转；转到正上方（0°）时亮环 */}
              <div className="yb-dial" style={{ transform: `translateX(-50%) rotate(${tilt}deg)` }}>
              <button
                type="button"
                className={`yb-knob${top ? " is-top" : ""}`}
                aria-label={`旋钮：${knobStateLabel(tilt)}。点左边向左转，点右边向右转，双击复位`}
                title={`${knobStateLabel(tilt)} · 双击复位`}
                onPointerDown={(e) => {
                  const r = e.currentTarget.parentElement?.getBoundingClientRect();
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
        </div>
      </div>

      {/* 六大核心能力：一排三个、两排；每格有图标、标题、一句解释和一个小指标 */}
      <div className="yb-why">
        {ABILITIES.map((a, i) => (
          <div className="yb-why-item yb-rise" key={a.title} style={{ animationDelay: `${760 + i * 70}ms` }}>
            <span className="yb-why-ico">
              <Icon name={a.icon} size={18} />
            </span>
            <span className="yb-why-title">{a.title}</span>
            <span className="yb-why-desc">{a.desc}</span>
            <span className="yb-why-metric">{a.metric}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default YunbiHero;
