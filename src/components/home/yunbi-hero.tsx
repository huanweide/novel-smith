"use client";

/**
 * 云笔星夜 · Hero（theme-yunbi 专属）
 *
 * 左边文案逐字落下，右边是抽出来的 <LoomTerminal />（悬浮 + 可拧 + 数字增长），
 * 下方是照参考站排的「六大核心能力」。旧主题仍走原来的两道门 Hero。
 */

import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/icons";
import { CountUp, LoomTerminal } from "./loom-terminal";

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
          <LoomTerminal />
        </div>
      </div>

      {/* 六大核心能力：一排三个、两排 */}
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
