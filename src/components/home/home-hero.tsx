"use client";

/**
 * 首页 Hero —— 全站唯一一套（2026-12-12 用户令）。
 *
 * 之前是两套：深色主题一套「云笔星夜」、旧主题一套「两道门」，还额外做了
 * 纸色变体给终端换皮。用户否定得很准：那不是同一个渲染结构，
 * 是「一个孤立的渲染结构」拼在别人的风格上。
 *
 * 现在只有这一份：颜色一律来自 --nv-* 令牌，主题只负责换令牌，
 * 结构、层级、动效、位置完全不分支。悬浮、逐字落下、可拧终端
 * 在任何主题下都是同一套 CSS。
 */

import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/icons";
import { CountUp, LoomTerminal, type LoomBook } from "./loom-terminal";

/** 逐字落下 */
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

/** 两条路：并进 Hero，取代原来另起一段的「两道门」 */
const DOORS: {
  href: string;
  icon: IconName;
  title: string;
  kicker: string;
  desc: string;
  items: string[];
  go: string;
}[] = [
  {
    href: "/explore",
    icon: "book",
    title: "写成一本书",
    kicker: "01 · NOVEL",
    desc: "世界观、主角、冲突、势力、地图 —— 先聊透，再动笔。",
    items: ["章纲 · 先立结构", "正文 · 逐章推进", "成稿 · EPUB / DOCX"],
    go: "开始写 →",
  },
  {
    href: "/gamesaga",
    icon: "gamepad",
    title: "走进一个世界",
    kicker: "02 · GAME",
    desc: "同一份人物与势力，换成第一人称的后果：你走进去，它就真的发生。",
    items: ["地图 · 分区嵌套", "传音 · 关系网传开", "后果 · 由正文落笔"],
    go: "选一个世界 →",
  },
];

/** 六大核心能力 */
const ABILITIES: { icon: IconName; title: string; desc: string; metric: string }[] = [
  { icon: "pencil", title: "AI 智能续写", desc: "基于你的文风与设定，接着往下写，不断人物语气。", metric: "单次 300 字" },
  { icon: "users", title: "AI 角色生成", desc: "外貌、性格、背景、关系网，一键生成能用的档案。", metric: "6 位在场" },
  { icon: "scroll", title: "AI 大纲规划", desc: "先把故事脉络与章纲排清楚，再动笔写正文。", metric: "章纲 / 卷纲" },
  { icon: "palette", title: "AI 文风润色", desc: "古风、冷叙事、轻喜剧，一键换成你要的腔调。", metric: "多文风" },
  { icon: "zap", title: "剧情冲突推演", desc: "给几个把人物逼到墙角的选项，让故事不停在原地。", metric: "3 条分支" },
  { icon: "shield", title: "一致性审核", desc: "人称、时间线、势力关系跨章核对，漂移提交前拦住。", metric: "99.2% 一致" },
];

export function HomeHero({ recent }: { recent?: LoomBook }) {
  return (
    <section className="yb-hero" aria-label="欢迎">
      <div className="yb-glow" aria-hidden="true" />
      <div className="yb-grid" aria-hidden="true" />

      <div className="yb-inner">
        <div className="yb-copy">
          <span className="yb-pill yb-rise" style={{ animationDelay: "0ms" }}>
            <i className="yb-dot" />
            AI 驱动的世界构建引擎
          </span>

          <h1 className="yb-title yb-rise" style={{ animationDelay: "120ms" }}>
            <Chars text="先造一个世界，" delay={260} step={28} />
            <br />
            <Chars text="再决定写成书，" delay={600} step={28} />
            <br />
            <span className="yb-grad-text yb-glow3d">
              <Chars text="还是走进去" delay={840} step={28} />
            </span>
            <Chars text="。" delay={1100} step={28} />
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
            <span>供验证 <b>300 万字</b>长篇小说写作</span>
            <span className="yb-sep" aria-hidden="true">·</span>
            <span><b>100 万字</b>长篇小说整理</span>
            <span className="yb-sep" aria-hidden="true">·</span>
            <span>数十条世界线</span>
          </div>

          {/* 2000 万字：数字从 0 升上来，字身带蓝光与 3D 叠影（渲染后逐层上叠） */}
          <div className="yb-hero-stat yb-rise" style={{ animationDelay: "820ms" }}>
            <span className="yb-stat-num yb-glow3d">
              <CountUp to={2000} duration={2200} suffix=" 万字" />
            </span>
            <span className="yb-stat-label">累计验证过的长篇体量 · 单本最长 32 条世界线</span>
          </div>
        </div>

        <div className="yb-stage">
          <LoomTerminal book={recent} />
        </div>
      </div>

      <div className="yb-doors yb-rise" style={{ animationDelay: "720ms" }} aria-label="两条路">
        {DOORS.map((d) => (
          <Link key={d.title} href={d.href} className="yb-door">
            <span className="yb-door-top">
              <span className="yb-door-ico"><Icon name={d.icon} size={17} /></span>
              <span className="yb-door-title">{d.title}</span>
              <span className="yb-door-kicker">{d.kicker}</span>
            </span>
            <span className="yb-door-desc">{d.desc}</span>
            <span className="yb-door-list">
              {d.items.map((it) => <span key={it}>{it}</span>)}
            </span>
            <span className="yb-door-go">{d.go}</span>
          </Link>
        ))}
      </div>

      <div className="yb-why">
        {ABILITIES.map((a, i) => (
          <div className="yb-why-item yb-rise" key={a.title} style={{ animationDelay: `${820 + i * 60}ms` }}>
            <span className="yb-why-ico"><Icon name={a.icon} size={17} /></span>
            <span className="yb-why-title">{a.title}</span>
            <span className="yb-why-desc">{a.desc}</span>
            <span className="yb-why-metric">{a.metric}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default HomeHero;
