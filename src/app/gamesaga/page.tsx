"use client";

/**
 * 游戏模式门厅（v3.3.0 · 2026-11-27）
 *
 * 这一页要回答两件事，顺序不能反：
 *   1. **进来玩是什么感觉**（自由 / 变化 / 随意）—— 先给体验，再给入口；
 *   2. **进去之前必须先立世界**（用户原话：「开场也要设定，不能随意进去」）。
 *
 * 两版都走过弯路：
 *   v3.1 把「设定一个新世界」摆主位、列九项，写着「先把世界立住……不会凭空把你扔进
 *        一个陌生地方」——那是作者的活，玩家只想玩，等于把人挡在门口。
 *   v3.2 走到反面：加了一句话直开，把设定降级成一行链接——又变成「随便就能进」，
 *        开场没有地基，世界是当场编的，玩两轮就散。
 *   现在：门口先给感觉（实景样例 + 三条宗旨），再进「先立世界」这道闸——
 *        九项聊出来（不用写设定集，AI 给卡你收下），至少 3 条才开得了局。
 *        记住（世界线 / 背包 / 关系）是地板，不是卖点；卖点是进去以后想干什么干什么。
 *
 * 九项从 `@/core/game/world-setup` 的正本读，不在页面里抄一份（规则只能有一份）。
 * 视觉：data-game-theme="paper"（纸本朱墨）。
 */

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { LoadingDots } from "@/components/ui/States";
import { toastError, toastSuccess } from "@/components/ui/toast";
import { WORLD_SETUP_LABELS, WORLD_SETUP_STEPS } from "@/core/game/world-setup";

interface SagaItem {
  id: string;
  title: string;
  projectId: string | null;
  status: string;
  playAsName: string | null;
  rollMode: string;
  chapterCount: number;
  activeChapterId: string | null;
  /** 玩到第几章（有进度的章里 index 最大的）；null = 还没开局 */
  playedChapterIndex?: number | null;
  playedRound?: number;
  playedWords?: number;
  updatedAt: string;
}

interface ProjectLite {
  id: string;
  name: string;
}

/**
 * 设定九项（不含「自由补充」）：从正本读，页面里不抄第二份。
 * 这一步是闸门不是装饰——`setupReadiness` 要求至少 3 条、且其中一条是世界、一条是
 * 已经发生过的事，门口这句判据必须和它对得上，不能写"随便聊聊就行"。
 */
const SETUP_ITEMS = WORLD_SETUP_STEPS.filter((s) => s !== "free_talk").map((s) => ({
  key: s,
  label: WORLD_SETUP_LABELS[s],
}));

function whenLabel(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Date.now() - t;
  const day = 86400000;
  if (diff < 3600000) return "刚刚动过";
  if (diff < day) return `${Math.round(diff / 3600000)} 小时前`;
  if (diff < day * 30) return `${Math.round(diff / day)} 天前`;
  return new Date(t).toLocaleDateString("zh-CN");
}

/** 三条宗旨：自由 / 变化 / 随意。三列等长，别一条四行一条两行（横带里最难看的错）。 */
const CREED = [
  {
    k: "自由",
    line: "没有任务清单，也没有「正确选项」。",
    body: "砍人、救人、掉头就走；写「我把桌子掀了」也算。",
  },
  {
    k: "变化",
    line: "你不推，它自己也在动。",
    body: "城里换当家人、消息传到你耳朵里、得罪过的人找上门。",
  },
  {
    k: "随意",
    line: "想走就走，回来接着说。",
    body: "一句话就开局；下次进来还在原处，东西也没少。",
  },
];

/** 门口的示意正文：让人一眼看到「里头的字长什么样」，不是参数说明。 */
const SAMPLE: Array<{
  pre: string;
  marks: Array<{ t: string; k: string }>;
  post: string;
  marks2?: Array<{ t: string; k: string }>;
  post2?: string;
}> = [
  {
    pre: "打烊前一刻，",
    marks: [{ t: "三更茶楼", k: "place" }],
    post: "只剩你一个。你把最后一屉药材收进柜里，门被拍得很急——三下，停一停，又是三下。",
  },
  {
    pre: "开门时雨正大。",
    marks: [{ t: "苏问渠", k: "character" }],
    post: "站在檐下，怀里抱着一个人，血顺着袖口滴在门槛上。那人手里攥着半块",
    marks2: [{ t: "归字铜牌", k: "item" }],
    post2: "。",
  },
  {
    pre: "「先救人。」她说，「问什么，都等救活了再问。」",
    marks: [],
    post: "",
  },
];

function SampleProse() {
  const cls = (k: string) => `game-hotspot game-hotspot-${k} pointer-events-none`;
  return (
    <div
      className="text-[14.5px] leading-[1.85] text-[var(--nv-text-primary)]"
      style={{ fontFamily: "var(--zm-song, serif)", textAlign: "justify" }}
    >
      {SAMPLE.map((p, i) => (
        <p key={i} className="m-0 mb-[0.42em] last:mb-0" style={{ textIndent: "2em" }}>
          {p.pre}
          {p.marks.map((m) => (
            <span key={m.t} className={cls(m.k)}>
              {m.t}
            </span>
          ))}
          {p.post}
          {(p.marks2 || []).map((m) => (
            <span key={m.t} className={cls(m.k)}>
              {m.t}
            </span>
          ))}
          {p.post2 || ""}
        </p>
      ))}
    </div>
  );
}

function SagaGateInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const projectId = searchParams.get("projectId");
  const projectName = searchParams.get("projectName");

  const [sagas, setSagas] = useState<SagaItem[] | null>(null);
  /**
   * 世界线默认只露 5 条（2026-11-27 真机走查）：
   * 玩久了会有十几条，全铺开就把「怎么开始」挤到屏幕外——
   * 门厅第一眼该给的是"这里怎么进去"，不是"你过去开过多少本"。
   */
  const [showAllSagas, setShowAllSagas] = useState(false);
  const [sagaQuery, setSagaQuery] = useState("");
  const [projects, setProjects] = useState<ProjectLite[]>([]);
  const [deriving, setDeriving] = useState(false);
  const [pickedProject, setPickedProject] = useState("");
  const filteredSagas = sagaQuery.trim()
    ? (sagas || []).filter((s) => `${s.title} ${s.playAsName || ""}`.toLowerCase().includes(sagaQuery.trim().toLowerCase()))
    : (sagas || []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/game/saga${projectId ? `?projectId=${projectId}` : ""}`);
      const data = await res.json();
      setSagas(data.sagas || []);
    } catch {
      toastError("加载世界线失败");
      setSagas([]);
    }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  // 「以一本书为前传」需要一个书单——没有书就不显示这一块，不摆空条目
  useEffect(() => {
    let alive = true;
    fetch("/api/projects")
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        const list = Array.isArray(d) ? d : [];
        setProjects(list.map((p: any) => ({ id: p.id, name: p.name })));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  /** 以一本书为前传：书名/总纲/章节/角色/世界书冻结成快照，小说本体不动 */
  const deriveFrom = async (pid: string) => {
    if (!pid || deriving) return;
    setDeriving(true);
    try {
      const res = await fetch("/api/game/saga", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "derive", projectId: pid }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "派生失败");
      toastSuccess("世界已创建，前传已冻结");
      router.push(`/gamesaga/${data.saga.id}?fresh=1`);
    } catch (e: any) {
      toastError(e.message || "派生失败");
    } finally {
      setDeriving(false);
    }
  };

  const remove = async (saga: SagaItem) => {
    if (!confirm(`删除世界线「${saga.title}」？其全部章节与进度将一并删除，不可恢复。`)) return;
    try {
      const res = await fetch(`/api/game/saga/${saga.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("删除失败");
      toastSuccess("已删除");
      load();
    } catch (e: any) {
      toastError(e.message || "删除失败");
    }
  };

  /** 最近一条世界线：首屏「接着上次」用它，不必往下翻列表 */
  const recentSaga = sagas && sagas.length
    ? sagas.slice().sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())[0]
    : null;

  return (
    <div
      data-game-theme="paper"
      className="min-h-screen bg-[var(--zm-paper)] text-[var(--nv-text-primary)]"
    >
      <div className="mx-auto max-w-3xl px-5 py-8">
        {/* 顶栏：回家，以及去另一道门（两边互不遮挡，别让人猜怎么切） */}
        <div className="mb-7 flex items-center justify-between gap-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] px-3 py-1.5 text-xs text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
          >
            <Icon name="arrowLeft" size={13} /> 回首页
          </Link>
          <Link href="/explore" className="text-[11px] text-[var(--nv-text-muted)] hover:text-[var(--nv-creative)]">
            写小说模式 →
          </Link>
        </div>

        {/* 门头：一句话说清规矩（2026-12-05 用户令「太繁琐，一进去找不到重点」：
            原来三块说明 + 示例 + 宗旨 + 九项清单全堆在首屏，主行动被挤到第二屏）。
            现在首屏只有：一句定性 + 三个入口 + 你的世界线。解释与示例都折起。 */}
        <header className="mb-5">
          <div className="flex items-center gap-2.5">
            <Icon name="gamepad" size={20} className="text-[var(--nv-creative)]" />
            <h1 className="text-2xl font-bold tracking-wide">游戏模式</h1>
          </div>
          <p
            className="mt-2 text-[16px] leading-relaxed text-[var(--nv-text-secondary)]"
            style={{ fontFamily: "var(--zm-kai)" }}
          >
            没有剧本，也没有「该做的事」。你说一句，世界往下走一步；你不说，它自己在动。
          </p>
        </header>

        {/* 主行动：继续最近 / 新开一个 / 同人开局——三个入口，一眼看完 */}
        <section className="mb-6 grid gap-2 sm:grid-cols-3" aria-label="开始游戏">
          {recentSaga && (
            <button
              onClick={() => router.push(`/gamesaga/${recentSaga.id}`)}
              className="group flex flex-col items-start rounded-xl border border-[var(--nv-creative)] bg-[var(--nv-creative)] px-4 py-3 text-left text-[#F6EFE1] transition-opacity hover:opacity-92"
            >
              <span className="text-[10px] tracking-[0.14em] opacity-75">接着上次</span>
              <span className="mt-1 block w-full truncate text-[15px] font-semibold">{recentSaga.title}</span>
              <span className="mt-1 block text-[11px] opacity-80">
                {recentSaga.playedChapterIndex
                  ? `第 ${recentSaga.playedChapterIndex} 章 · ${recentSaga.playedRound || 0} 轮 · 继续`
                  : "还没开场 · 进去"}
              </span>
            </button>
          )}
          <Link
            href="/gamesaga/setup"
            className="flex flex-col items-start rounded-xl border border-[var(--nv-creative)]/40 bg-[var(--nv-surface-1)] px-4 py-3 no-underline transition-colors hover:border-[var(--nv-creative)]"
          >
            <span className="text-[10px] tracking-[0.14em] text-[var(--nv-text-muted)]">从头开始</span>
            <span className="mt-1 block text-[15px] font-semibold text-[var(--nv-text-primary)]">新开一个世界</span>
            <span className="mt-1 block text-[11px] text-[var(--nv-text-tertiary)]">开始设定世界 · 九项聊出来，不用写</span>
          </Link>
          <Link
            href="/fanfic"
            className="flex flex-col items-start rounded-xl border border-[var(--nv-accent)]/40 bg-[var(--nv-accent-soft)] px-4 py-3 no-underline transition-colors hover:border-[var(--nv-accent)]"
          >
            <span className="text-[10px] tracking-[0.14em] text-[var(--nv-accent)]/80">不想从零立</span>
            <span className="mt-1 block text-[15px] font-semibold text-[var(--nv-text-primary)]">同人 · 从原作开局</span>
            <span className="mt-1 block text-[11px] text-[var(--nv-text-tertiary)]">诡秘之主等预设，直接进去</span>
          </Link>
        </section>

        {/* 三条宗旨：折成一行，不再占一整块（自由 / 变化 / 随意） */}
        <p className="mb-6 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[11.5px] text-[var(--nv-text-tertiary)]">
          {CREED.map((c, i) => (
            <span key={c.k}>
              <b className="font-semibold text-[var(--nv-text-secondary)]">
                <span className="mr-1 text-[var(--nv-creative)]">{"一二三"[i]}</span>
                {c.k}
              </b>
              <span className="ml-1.5">{c.line}</span>
            </span>
          ))}
        </p>

        {/* 一、进去之后是这样：默认折起（2026-12-05 用户令「一进去找不到重点」）。
            第一次来的人点开看三十秒；回头客不用路过这整块示例。 */}
        <details className="mt-4 rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)]">
          <summary className="flex cursor-pointer list-none items-baseline justify-between gap-2 px-5 py-3.5 [&::-webkit-details-marker]:hidden">
            <span className="text-[10px] tracking-[0.24em] text-[var(--nv-creative)]">
              进去之后是这样
            </span>
            <span className="text-[10px] text-[var(--nv-text-muted)]">第一次来？点开看三十秒 · 示意不是存档</span>
          </summary>
          <div className="px-5 pb-5">

          <SampleProse />

          {/* 选项：汉字序号，与游戏本内一致 */}
          <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
            {[
              "让开半步，先看那人的伤",
              "问她：这牌子从哪儿来的",
              "把门关上，说今夜不接生人",
              "不接，但把她让进来避雨",
            ].map((t, i) => (
              <div
                key={t}
                className="flex items-start gap-2 border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--nv-text-secondary)]"
              >
                <span className="shrink-0 text-[var(--nv-creative)]/85">{"一二三四"[i]}、</span>
                <span>{t}</span>
              </div>
            ))}
          </div>

          <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--nv-text-tertiary)]">
            也可以不选，自己写 ——
            <span className="ml-1" style={{ fontFamily: "var(--zm-kai)" }}>
              「我把铜牌从他手里抽出来，翻过来看背面」
            </span>
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nv-border-2)] pt-2">
            <div className="min-w-0">
              <p className="text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
                四个选项里没有「对的那个」——想救人、想撇清、想趁乱摸走那块牌子，都行。
              </p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
                带下划线的名字都能点开：<span className="game-hotspot game-hotspot-character pointer-events-none">苏问渠</span>是人，<span className="game-hotspot game-hotspot-place pointer-events-none">三更茶楼</span>是地方，<span className="game-hotspot game-hotspot-item pointer-events-none">归字铜牌</span>是东西——各一种颜色。
              </p>
            </div>
            <a
              href="#setup"
              className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-[var(--nv-creative)] hover:opacity-75"
            >
              照这样进去 <Icon name="arrowRight" size={10} />
            </a>
          </div>
          </div>
        </details>

        {/* 三、先立世界（唯一的开局入口，折起：按钮已经在首屏）。
            用户原话：「开场也要设定，不能随意进去，之前的讨论模式」——
            不给人一句话直开的路：那样开场没有地基，世界是模型当场编的，两轮就散。
            但设定不是写设定集：一步步聊，AI 给卡，点「收下」就算数。 */}
        <details
          id="setup"
          className="mt-4 scroll-mt-4 rounded-xl border border-[var(--nv-creative)]/40 bg-[var(--nv-surface-1)]"
        >
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 px-5 py-3.5 [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <span aria-hidden className="h-3.5 w-[2px] bg-[var(--nv-creative)]" />
              先立世界，再进去
            </span>
            <span className="text-[10px] text-[var(--nv-text-muted)]">九项 · 聊出来，不用写</span>
          </summary>
          <div className="px-5 pb-5">
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
            这一程不是凭空开的：你站在什么地方、身上带着什么、谁在逼你，都得先有。
            不是写设定集——你说一句，AI 给一张卡，点「收下」就落进世界。
          </p>

          <ol className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
            {SETUP_ITEMS.map((it, i) => (
              <li
                key={it.key}
                className="flex items-baseline gap-1.5 text-[10.5px] text-[var(--nv-text-tertiary)]"
              >
                <span className="shrink-0 text-[var(--nv-creative)]/80">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {it.label}
              </li>
            ))}
          </ol>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link
              href="/gamesaga/setup"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--nv-creative)] px-4 py-2.5 text-sm font-medium text-[#F6EFE1] transition-opacity hover:opacity-90"
            >
              <Icon name="pencil" size={13} /> 开始设定世界 <Icon name="arrowRight" size={12} />
            </Link>
            <span className="text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
              这一页只是入口：进去先聊，聊出 3 条（其中一条是这个世界、一条是已经发生过的事），设定页才放你进去。
            </span>
          </div>
          </div>
        </details>

        {/* 四、你的世界线：回来的人要的是「接着上次」，不是「再创一次」 */}
        <section className="mt-6">
          <div className="mb-2.5 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">你的世界线</h2>
            {sagas && sagas.length > 0 && (
              <span className="text-[11px] text-[var(--nv-text-muted)]">{sagaQuery.trim() ? `${filteredSagas.length} / ${sagas.length}` : sagas.length} 条</span>
            )}
          </div>
          {(sagas?.length || 0) > 5 && (
            <input
              value={sagaQuery}
              onChange={(e) => setSagaQuery(e.target.value)}
              placeholder="搜索世界名或扮演者…"
              aria-label="搜索世界线"
              className="mb-2 w-full rounded-lg border border-[var(--nv-border-2)] bg-transparent px-3 py-1.5 text-[11px] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]/50"
            />
          )}
          {sagas === null ? (
            <div className="py-6"><LoadingDots label="读取世界线" /></div>
          ) : sagas.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[var(--nv-border-2)] px-4 py-6 text-center text-xs text-[var(--nv-text-muted)]">
              还没有世界线——上面选「新开一个世界」或「同人」，聊几句就开一条。
            </p>
          ) : (
            <>
            <ul className="space-y-2">
              {(sagaQuery.trim() ? filteredSagas : (showAllSagas ? (sagas || []) : (sagas || []).slice(0, 5))).map((s) => {
                const played = !!s.playedChapterIndex;
                return (
                  <li
                    key={s.id}
                    className="group flex items-center gap-3 rounded-lg border border-[var(--nv-border-2)] px-3.5 py-3 transition-colors hover:border-[var(--nv-creative)]/50"
                  >
                    {/* 有没有进去过，一眼能分：朱色实条 = 玩到一半，灰条 = 只开了个名字 */}
                    <span
                      aria-hidden
                      className="h-7 w-[3px] shrink-0 rounded-sm"
                      style={{ background: played ? "var(--nv-creative)" : "var(--nv-border-2)" }}
                    />
                    <button
                      onClick={() => router.push(`/gamesaga/${s.id}`)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block truncate text-sm font-medium">{s.title}</span>
                      <span className="mt-0.5 block text-[11px] text-[var(--nv-text-tertiary)]">
                        {played
                          ? `玩到第 ${s.playedChapterIndex} 章 · ${(s.playedWords || 0).toLocaleString()} 字 · ${s.playedRound || 0} 轮`
                          : s.chapterCount > 0
                            ? `共 ${s.chapterCount} 章 · 还没开场`
                            : "还没开场"}
                        {s.playAsName ? ` · 你扮演 ${s.playAsName}` : ""}
                        {s.updatedAt ? ` · ${whenLabel(s.updatedAt)}` : ""}
                      </span>
                    </button>
                    <button
                      onClick={() => router.push(`/gamesaga/${s.id}`)}
                      className="shrink-0 rounded-lg bg-[var(--nv-creative)]/12 px-3 py-1.5 text-xs font-medium text-[var(--nv-creative)] hover:bg-[var(--nv-creative)]/20"
                    >
                      {played ? "接着玩" : "进去"}
                    </button>
                    <button
                      onClick={() => remove(s)}
                      title="删除这世界线"
                      className="shrink-0 text-[var(--nv-text-muted)] opacity-0 transition-opacity hover:text-[var(--nv-danger)] group-hover:opacity-100"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
            {sagas.length > 5 && !showAllSagas && !sagaQuery.trim() && (
              <button
                onClick={() => setShowAllSagas(true)}
                className="mt-2 w-full rounded-lg border border-dashed border-[var(--nv-border-2)] py-2 text-[11px] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-creative)]/50 hover:text-[var(--nv-text-secondary)]"
              >
                还有 {sagas.length - 5} 条 · 展开
              </button>
            )}
            </>
          )}
        </section>

        {/* 五、以一本书为前传：给已经有书的人，不摆主位（那是「进入已有世界」，不是开局） */}
        {(projectId || projects.length > 0) && (
          <section className="mt-8 border-t border-[var(--nv-border-2)] pt-5">
            <h2 className="text-sm font-semibold">以一本书的世界开局</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
              把这本书的世界<span className="text-[var(--nv-text-secondary)]">吸收</span>成这一局的地基：
              书名、总纲、全部章节、角色卡、世界书（连地点分类与触发词）一起冻成前传快照。
              小说本体一个字都不会动，玩完可以导出回去。
            </p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
              设定是现成的，所以这条不用再走上面九项——书里已经发生过的事就是这一局的前传。
            </p>

            {projectId ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="text-xs text-[var(--nv-text-secondary)]">
                  正在以{projectName ? `《${projectName}》` : "这本书"}为前传
                </span>
                <Button
                  onClick={() => void deriveFrom(projectId)}
                  disabled={deriving}
                  className="rounded-lg bg-[var(--nv-creative)] px-4 py-2 text-sm font-medium text-[#F6EFE1] hover:opacity-90"
                >
                  {deriving ? <LoadingDots label="冻结前传" /> : <><Icon name="gamepad" size={13} /> 开一局</>}
                </Button>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <select
                  value={pickedProject}
                  onChange={(e) => setPickedProject(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-[var(--nv-border-2)] bg-transparent px-3 py-2 text-xs outline-none focus:border-[var(--nv-creative)]/60"
                >
                  <option value="">选一本书…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <Button
                  onClick={() => void deriveFrom(pickedProject)}
                  disabled={!pickedProject || deriving}
                  className="shrink-0 rounded-lg border border-[var(--nv-creative)]/45 px-3.5 py-2 text-xs font-medium text-[var(--nv-creative)] disabled:opacity-40"
                >
                  {deriving ? <LoadingDots label="冻结前传" /> : "开一局"}
                </Button>
              </div>
            )}
          </section>
        )}

        <p className="mt-10 text-[10px] leading-relaxed text-[var(--nv-text-muted)]">
          游戏模式自成一体：进度不写回小说，玩完想用再导出。想接着写书，去「写小说模式」——两边共用同一份世界设定，流程各走各的。
        </p>
      </div>
    </div>
  );
}

export default function SagaGatePage() {
  return (
    <Suspense fallback={<div className="flex justify-center py-20"><LoadingDots label="加载" /></div>}>
      <SagaGateInner />
    </Suspense>
  );
}
