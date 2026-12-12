"use client";

import { useState, useEffect, useRef, useMemo, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
// 注意：这里必须引轻量版 changelog-meta，不能引 changelog-data——
// 后者含 539 个历史版本的完整文案（14848 行），整包进首屏产物实测 819KB。
import { LATEST_VERSION } from "@/lib/changelog-meta";
import { safeSplit } from "@/lib/utils";
import { pickResidueCandidates, type ResidueCandidate } from "@/lib/project-hygiene";
import { useQuery } from "@/hooks/useApi";
import type { ProjectSummary } from "@/lib/projects-service";
import { GENRE_TEMPLATES } from "@/core/templates/genres";
import { Icon, type IconName } from "@/components/ui/icons";
import { toastError, toastSuccess } from "@/components/ui/toast";
import { useConfirmDelete } from "@/components/workspace/useConfirmDelete";
import { NovelImportLauncher } from "@/components/import/NovelImportLauncher";
import { Modal } from "@/components/ui/Modal";
import { ImportDialog } from "@/components/workspace/ImportDialog";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { YunbiHero } from "@/components/home/yunbi-hero";
import { LoomTerminal } from "@/components/home/loom-terminal";

// ─── 类型 ────────────────────────────────────────────────────
// ProjectSummary 统一从 @/lib/projects-service 导入（服务端取数与客户端共用同一份形状定义）。

// ─── 页面组件 ────────────────────────────────────────────────

// 进入视口逐张播放 nf-card-in 上浮入场（间隔 60ms；reduced-motion 直接显示）
// v0.46.54 修复：不再依赖 IntersectionObserver 触发时序——曾导致卡片停在 opacity:0 永不可见
// （观察器挂载时机/10% 阈值/滚动拦截任一环节失败即全隐）。改为 ready 后直接逐张播放：
// 动画在页面加载后即播完，用户滚动到「我的作品」时看到的必定是完整可见的书。
function useStaggerOnView(ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ready) return;
    const el = ref.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>("[data-stagger-item]"));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    items.forEach((c, i) => {
      if (!reduce) c.style.animationDelay = `${i * 60}ms`;
      c.classList.add("is-visible");
    });
  }, [ready]);
  return ref;
}

/**
 * 数字渐进滚动（2026-12-05 用户令「数字可以渐进性滚动」）。
 * 首屏直接播放；尊重 reduced-motion（直接落到目标值）。
 */
function CountUp({
  to,
  duration = 1100,
  delay = 0,
  className,
}: {
  to: number;
  duration?: number;
  delay?: number;
  className?: string;
}) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setN(to);
      return;
    }
    let raf = 0;
    let start = 0;
    const tick = (t: number) => {
      if (!start) start = t;
      const p = Math.min(1, Math.max(0, (t - start - delay) / duration));
      const eased = 1 - Math.pow(1 - p, 3);
      setN(Math.round(to * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, duration, delay]);
  return <span className={className}>{n.toLocaleString("zh-CN")}</span>;
}

/**
 * 逐字生成（2026-12-05 用户令「渐进式文字生成效果」）。
 * 每个字符一枚 span，按 22ms 间隔依次浮现——像被写出来，而不是整段砸出来。
 * SSR 输出完整文本，不依赖 JS；reduced-motion 下直接全部显示。
 */
function TypeIn({
  text,
  delay = 600,
  step = 22,
  className,
}: {
  text: string;
  delay?: number;
  step?: number;
  className?: string;
}) {
  return (
    <>
      {Array.from(text).map((ch, i) => (
        <span
          key={`${ch}-${i}`}
          className={`nf-type-char${className ? ` ${className}` : ""}`}
          style={{ animationDelay: `${delay + i * step}ms` }}
        >
          {ch}
        </span>
      ))}
    </>
  );
}

/**
 * Hero 右侧的「世界样本卡」（2026-12-05 用户令：
 * 空白处放一块契合的 UI，文字与图案渐进出现；整卡是最近世界的快捷入口）。
 * 有存档就用真实书名 / 章节 / 世界线数；没有就摆一份示例，不显示空状态。
 */
function WorldSampleCard({
  pulse,
  href,
}: {
  pulse: { count: number; title: string; chapter: number; playAs: string | null } | null;
  href: string;
}) {
  const title = (pulse?.title || "诡秘之主 · 同人").replace(/[《》]/g, "");
  const chapter = pulse?.chapter || 1;
  const playAs = pulse?.playAs || "克莱恩·莫雷格";
  const lines = Math.max(1, pulse?.count || 30);
  const cast = [playAs, "邓恩·史密斯", "老尼尔"].map((n) => ({
    n,
    ch: n.replace(/[·.].*$/, "").slice(0, 1) || "？",
  }));
  return (
    <Link
      href={href}
      className="nf-hero-card nf-hero-rise block no-underline"
      style={{ animationDelay: "300ms" }}
      aria-label="继续最近的世界"
      title={`继续《${title}》`}
    >
      <div className="nf-hero-card-head">
        <span className="nf-hero-card-k">世 界 线 · 已 就 绪</span>
        <span className="nf-hero-card-dot" title="正在运行" />
      </div>
      <p className="nf-hero-card-title">《{title}》</p>
      <p className="nf-hero-card-sub">
        第 {chapter} 章 · 你扮演 {playAs}
      </p>
      <div className="nf-hero-card-cast" aria-hidden="true">
        {cast.map((c, i) => (
          <span key={`${c.n}-${i}`} className={`nf-hero-card-ava c${i}`} title={c.n}>
            {c.ch}
          </span>
        ))}
        <span className="nf-hero-card-more">+3 位在场</span>
      </div>
      <div className="nf-hero-card-stats">
        <div>
          <b><CountUp to={lines} /></b>
          <span>条世界线</span>
        </div>
        <div>
          <b><CountUp to={12480} delay={140} /></b>
          <span>字正文</span>
        </div>
        <div>
          <b><CountUp to={6} delay={280} /></b>
          <span>位人物</span>
        </div>
      </div>
      <div className="nf-hero-card-dice">
        <span className="nf-hero-card-dice-n"><CountUp to={27} duration={900} delay={420} /></span>
        <span className="nf-hero-card-dice-v">成功</span>
        <span className="nf-hero-card-dice-t">d100 · 目标 65%</span>
      </div>
      <p className="nf-hero-card-foot">
        <TypeIn text="「药铺的灯还亮着，掌柜把账本推过来。」" delay={1350} step={26} />
      </p>
      <span className="nf-hero-card-enter">继续 →</span>
    </Link>
  );
}

export default function HomeDashboard({ initialProjects }: { initialProjects?: ProjectSummary[] }) {
  const [hasUpdate, setHasUpdate] = useState(false);

  // v3.1.135 零门槛引导：检测 AI 是否已配置。未配置时在 Hero 区引导访客先去
  // 「去 AI 味检测」（纯本地规则引擎，不需要 Key / 不联网 / 不上传）拿到一次真实体验，
  // 而不是在「要配 Key」这一步直接流失。
  const [llmReady, setLlmReady] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/health", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d && d.llm) setLlmReady(Boolean(d.llm.ok)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // 游戏门要知道「你有没有停在某条世界线上」——这是两道门最实在的差别：
  // 小说门（还没开书）永远是空白开始，游戏门可能是「接着上次」。
  // 拿不到就退回一句样例场景，不摆空状态。
  const [sagaPulse, setSagaPulse] = useState<{
    count: number; title: string; chapter: number; playAs: string | null;
  } | null>(null);
  // 游戏模式书架（2026-12-02 用户令「我的作品内应该分小说和游戏模式」）：
  // 同一次 fetch 把整份列表留下来，作品区下面单独一格书架，不再只藏在游戏门里
  const [sagaShelf, setSagaShelf] = useState<Array<{ id: string; title: string; chapterCount?: number; playAsName?: string | null; updatedAt?: string }>>([]);
  /** 作品区分层页签（2026-12-02 用户令「小说模式、游戏模式都是作品，分层选择」）：小说 | 游戏 */
  const [shelfTab, setShelfTab] = useState<"novel" | "game">("novel");
  useEffect(() => {
    let alive = true;
    fetch("/api/game/saga", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        const list: any[] = Array.isArray(d?.sagas) ? d.sagas : [];
        setSagaShelf(list.map((g) => ({ id: g.id, title: g.title || "未命名世界", chapterCount: g.chapterCount, playAsName: g.playAsName || null, updatedAt: g.updatedAt })));
        if (!list.length) { setSagaPulse(null); return; }
        const top = list[0];
        setSagaPulse({
          count: list.length,
          title: top.title || "未命名世界",
          chapter: top.chapterCount || 0,
          playAs: top.playAsName || null,
        });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // FE-9：项目列表走轻量服务端状态层（进程内缓存 + 失效），删除/重试即 refetch。
  // initialProjects 由服务端预取注入（SSR）：首屏直接用、不再发客户端请求；
  // 服务端取数失败时为空，则回退到原有客户端 fetch 逻辑（加载/错误 UI 不变）。
  const { data: projectsData, loading, error, refetch: loadProjects } = useQuery<ProjectSummary[]>(
    "projects:list",
    async () => {
      const res = await fetch("/api/projects");
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string; hint?: string };
        throw new Error(d.error || d.hint || "加载项目失败");
      }
      return res.json();
    },
    { initialData: initialProjects }
  );
  const projects = projectsData ?? [];
  const loadError = error ? (error instanceof Error ? error.message : "加载项目失败") : null;

  // ── 测试残留清理：只识别，绝不自动删 ──
  // 删除走既有 DELETE /api/projects/[id]（软删只写 deletedAt），可从回收站恢复，零数据风险。
  const [hygieneOpen, setHygieneOpen] = useState(false);
  // 全局功能导览（首页右上角「教程」）：各页面是什么 + 直达入口
  const [tourOpen, setTourOpen] = useState(false);
  const [hygieneSel, setHygieneSel] = useState<string[]>([]);
  const [hygieneBusy, setHygieneBusy] = useState(false);

  const residueList = useMemo<ResidueCandidate[]>(
    () =>
      pickResidueCandidates(
        projects.map((p) => ({
          id: p.id,
          name: p.name,
          nodeCount: p._count?.storyNodes ?? 0,
          updatedAt: p.updatedAt,
        })),
      ),
    [projects],
  );

  const toggleResidue = (id: string) =>
    setHygieneSel((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const purgeResidues = async () => {
    if (!hygieneSel.length) return;
    setHygieneBusy(true);
    let ok = 0;
    let fail = 0;
    for (const id of hygieneSel) {
      try {
        const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
        if (res.ok) ok += 1;
        else fail += 1;
      } catch {
        fail += 1;
      }
    }
    setHygieneBusy(false);
    setHygieneSel([]);
    setHygieneOpen(false);
    await loadProjects();
    if (fail === 0) toastSuccess(`已移入回收站 ${ok} 个测试残留项目（需要时可从回收站恢复）`);
    else toastError(`成功 ${ok} 个、失败 ${fail} 个，请稍后再试`);
  };

  const router = useRouter();
  const staggerRef = useStaggerOnView(!loading && projects.length > 0);
  const [loadingSample, setLoadingSample] = useState(false);
  const loadSample = async () => {
    setLoadingSample(true);
    try {
      const res = await fetch("/api/seed/sample-project", { method: "POST" });
      const d = await res.json();
      if (res.ok && d.id) {
        toastSuccess("示例项目已载入");
        router.push(`/workspace/${d.id}`);
      } else {
        toastError(d.error || "载入示例失败");
      }
    } catch {
      toastError("载入示例失败");
    } finally {
      setLoadingSample(false);
    }
  };

  useEffect(() => {
    try {
      const seen = localStorage.getItem("novel-forge-last-version");
      if (seen !== LATEST_VERSION) setHasUpdate(true);
    } catch { /* */ }
  }, []);

  // 导入 .nfproject 备份包 → 落库为新项目
  const importBackupRef = useRef<HTMLInputElement>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  // v0.46.58：选择文件后先弹「选择保留哪些设定」再导入（与导出选择对称）
  const handleImportBackup = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.name.endsWith(".nfproject") && file.type !== "application/json") {
      toastError("请选择 .nfproject 备份文件");
      return;
    }
    setImportFile(file);
  };
  const handleImportDone = (id: string) => {
    setImportFile(null);
    toastSuccess("备份已导入为新项目");
    router.push(`/workspace/${id}`);
  };

  // 导入小说（txt / epub / docx）→ 落库为章节链，可读可续写
  const [novelImportOpen, setNovelImportOpen] = useState(false);

  const { deletingId, remove: deleteProject } = useConfirmDelete({
    title: "移入回收站",
    description: (id, name) => `确定删除「${name}」？将移入回收站，可在回收站恢复（默认不彻底删除）。`,
    deleteFn: async (id) => {
      const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || "删除失败");
      }
    },
    onSuccess: () => loadProjects(),
    errorPrefix: "删除失败",
  });

  return (
    <div className="nf-home min-h-screen bg-transparent text-foreground">
      {/* 顶栏：悬浮下移（不贴死顶部，让系统提示条可见）+ 主操作 / 导航 / 系统三组 */}
      {/* 顶栏：贴边满宽（2026-12-05 用户令「UI 弄大一点、不要周边白边」）。
          悬浮胶囊的 mx-2 会露出一圈底色，像页面没铺满；改成通栏书眉。 */}
      <header className="nf-header sticky top-0 z-40 border-b border-[var(--nv-border-2)] bg-[var(--nv-abyss)]/95 backdrop-blur-md">
        <div className="mx-auto max-w-[1600px] px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="nf-logo shrink-0" aria-hidden="true">
              <img src="/icon.svg" alt="" width={34} height={34} />
            </span>
            <div className="leading-tight min-w-0">
            <h1 className="text-xl font-bold tracking-tight text-foreground truncate">说书人</h1>
            <p className="hidden sm:block text-[11px] text-[var(--nv-text-tertiary)] tracking-[0.22em]">STORYLOOM · 长篇写作工坊</p>
            </div>
          </div>
          {/* 主 CTA 钉在最右且永不被横向滚动裁掉；其余系统入口收进可滚动区（2026-12-05：
              窄窗口下 justify-end 会把左侧按钮推到看不见的地方，主入口反而消失）。 */}
          <div className="flex flex-1 items-center justify-end gap-2 min-w-0">
            <Link href="/explore" title="开始创作：进小说模式，先聊设定再写成书" className="btn-primary nf-btn-flow text-[13px] h-9 px-4 rounded-xl inline-flex items-center gap-1.5 font-medium whitespace-nowrap shrink-0">
              <Icon name="sparkles" size={15} /> <span className="whitespace-nowrap">开始创作</span>
            </Link>
            <div className="flex min-w-0 items-center justify-start gap-1.5 overflow-x-auto whitespace-nowrap py-1 -my-1 [&>*]:shrink-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <span className="w-px h-5 bg-[var(--nv-border-2)] mx-0.5" aria-hidden="true" />
            <button
              onClick={() => setTourOpen(true)}
              className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[var(--nv-accent)] hover:text-[var(--nv-accent)] tooltip-trigger"
              data-tooltip="功能导览：每个页面是什么、怎么串起来"
              aria-label="进入教程"
            >
              <Icon name="lightbulb" size={13} /> <span className="hidden sm:inline">教程</span>
            </button>
            <Link href="/dissect" className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5">
              <Icon name="book" size={13} /> <span className="hidden sm:inline">拆书</span>
            </Link>
            <Link href="/detector" className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 tooltip-trigger" data-tooltip="去 AI 味检测（不需要 API Key）">
              <Icon name="shield" size={13} /> <span className="hidden sm:inline">去 AI 味</span>
            </Link>
            <Link href="/workshop" className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5">
              <Icon name="sparkles" size={13} /> <span className="hidden sm:inline">创意工坊</span>
            </Link>
            <Link href="/publish" className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 tooltip-trigger" data-tooltip="番茄发布台：按平台规矩体检、排版、排期并发布（本机个人验证）">
              <Icon name="upload" size={13} /> <span className="hidden sm:inline">发布</span>
            </Link>
            <Link href="/recycle" className="btn-ghost text-[13px] h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5">
              <Icon name="trash" size={13} /> <span className="hidden sm:inline">回收站</span>
            </Link>
            <span className="w-px h-5 bg-[var(--nv-border-2)] mx-0.5" aria-hidden="true" />
            <a href="/changelog" className="btn-ghost nf-no-sheen text-[13px] h-9 w-9 rounded-xl inline-flex items-center justify-center tooltip-trigger relative" data-tooltip="更新面板" aria-label="更新面板">
              <Icon name="book" size={13} />
              {hasUpdate && (
                <span className="absolute -top-1 -right-1 z-20 min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--nv-accent)] text-[var(--nv-abyss)] text-[9px] font-bold leading-[15px] flex items-center justify-center shadow-md">新</span>
              )}
            </a>
            <ThemeToggle className="h-9" />
            <span className="w-px h-5 bg-[var(--nv-border-2)] mx-0.5" aria-hidden="true" />
            <Link href="/settings" className="btn-ghost text-[13px] h-9 w-9 rounded-xl inline-flex items-center justify-center tooltip-trigger" data-tooltip="设置" aria-label="设置">
              <Icon name="settings" size={13} />
            </Link>
            <button onClick={() => window.dispatchEvent(new Event("nf-open-command-palette"))} className="btn-ghost hidden sm:inline-flex text-[13px] h-9 px-3 rounded-xl items-center gap-1.5 tooltip-trigger" data-tooltip="全局命令面板（Cmd/Ctrl+K）">
              <Icon name="search" size={13} />
              <kbd className="text-[10px] px-1 rounded bg-[var(--nv-surface-2)] text-[var(--nv-text-tertiary)]">⌘K</kbd>
            </button>
            <button onClick={loadSample} disabled={loadingSample} className="btn-ghost hidden md:inline-flex text-[13px] h-9 w-9 rounded-xl items-center justify-center tooltip-trigger" data-tooltip={loadingSample ? "载入中…" : "一键载入示例项目"} aria-label="示例">
              <Icon name="sparkles" size={13} />
            </button>
            <button onClick={() => importBackupRef.current?.click()} className="btn-ghost hidden md:inline-flex text-[13px] h-9 w-9 rounded-xl items-center justify-center tooltip-trigger" data-tooltip="从 .nfproject 备份包导入" aria-label="导入备份">
              <Icon name="package" size={13} />
            </button>
            <button onClick={() => setNovelImportOpen(true)} className="btn-ghost inline-flex text-[13px] h-9 px-3 rounded-xl items-center gap-1.5 tooltip-trigger" data-tooltip="导入小说（txt / epub / docx），导入即变成我的作品" aria-label="导入小说">
              <Icon name="upload" size={13} /><span className="hidden lg:inline">导入小说</span>
            </button>
            <input ref={importBackupRef} type="file" accept=".nfproject,application/json" className="hidden" aria-label="从 .nfproject 备份包导入" onChange={handleImportBackup} />
            </div>
          </div>
        </div>
      </header>

      {/* ── Hero：一个世界，两道门 ──
          以前这里是「构建你的小说宇宙」+ 三个小说 CTA，游戏模式要往下滚 600px 才见到一张等价小卡，
          没进来的人根本发现不了还有第二种玩法（用户原话：别人都没进来，就完全发现不了）。
          现在第一屏就是岔路口：左门是作者的活（重结构、可回头改），右门是玩家的活（重此刻、立刻能动手），
          两门材质也不同——游戏门直接套纸本朱墨皮肤，免得进去之后突然变脸。 */}
      <YunbiHero />

      <section aria-label="欢迎" className="nf-hero-legacy relative z-10 overflow-hidden border-b border-[var(--nv-border-2)] bg-gradient-to-b from-[var(--nv-surface-1)] to-transparent">
        <div className="relative mx-auto max-w-[1600px] px-8 py-16 md:py-24">
          {/* 两栏（2026-12-05 用户令「空白处放一块契合的 UI」：
              左是声明，右是世界样本卡；窄屏回落单列，卡排在门后）。 */}
          <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_392px] lg:gap-16">
          <div className="min-w-0">
          <div className="nf-hero-rise inline-flex items-center gap-2 mb-7 px-4 py-1.5 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[13px] text-[var(--nv-text-tertiary)]" style={{ animationDelay: "0ms" }}>
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--nv-accent)] glow-dot" /> AI 驱动的世界构建引擎
          </div>
          {/* 标题逐字落下（2026-12-05 用户令「刷新之后文字会一点点落下」）：
              一个字一枚 span，像说书人把这句话一个字一个字放到纸上。 */}
          <h2 aria-label="先造一个世界，再决定写成书，还是走进去。" className="nf-hero-title max-w-5xl text-5xl md:text-7xl font-bold tracking-tight text-foreground leading-[1.26]">
            <TypeIn text="先造一个世界，" delay={180} step={28} />
            <br className="hidden md:block" />
            <TypeIn text="再决定" delay={520} step={28} />
            <TypeIn text="写成书" delay={660} step={28} className="text-gradient" />
            <TypeIn text="，" delay={760} step={28} />
            <br className="hidden md:block" />
            <TypeIn text="还是" delay={860} step={28} />
            <TypeIn text="走进去。" delay={960} step={28} className="text-gradient" />
          </h2>
          <p
            className="nf-hero-rise nf-hero-sub mt-8 max-w-3xl text-[21px] leading-[1.95] md:text-[23px]"
            style={{ animationDelay: "240ms", fontFamily: "var(--zm-song, serif)" }}
          >
            <TypeIn
              text="同一份人物、势力与力量体系。"
              delay={520}
              step={15}
            />
            <br className="hidden md:block" />
            <TypeIn
              text="写成书，是章纲与正文；走进去，是第一人称的后果。"
              delay={760}
              step={13}
            />
          </p>

          <div className="nf-hero-rise mt-7 grid gap-4 md:grid-cols-2" style={{ animationDelay: "360ms" }}>
            {/* 左门 · 写成一本书：作者站在世界外面，管结构 */}
            <Link
              href="/explore"
              className="group flex flex-col rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-7 transition-all hover:border-[var(--nv-primary)]/50 hover:bg-[var(--nv-surface-2)]"
            >
              <span className="flex items-center gap-2.5">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--nv-primary)]/12 text-[var(--nv-primary)]">
                  <Icon name="book" size={21} />
                </span>
                <span className="text-xl font-semibold text-[var(--nv-text-primary)]">写成一本书</span>
                <span className="ml-auto font-mono text-[11px] tracking-[0.14em] text-[var(--nv-text-muted)]">01 · 小说模式</span>
              </span>
              <span className="mt-4 block text-[15px] leading-relaxed text-[var(--nv-text-tertiary)]">
                世界观、主角、冲突、势力、地图——先聊透，再动笔。
              </span>
              {/* 目录式清单：作者关心的是结构，所以这里摆的是流程，不是场景 */}
              <span className="mt-4 block flex-1 space-y-2 border-l border-[var(--nv-border-2)] pl-4 text-sm leading-relaxed text-[var(--nv-text-secondary)]">
                <span className="block">章纲 · 先立结构</span>
                <span className="block">正文 · 逐章推进</span>
                <span className="block">成稿 · 审查后导出 EPUB / DOCX</span>
              </span>
              <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--nv-primary)]">
                开始写 <Icon name="arrowRight" size={13} className="transition-[translate] group-hover:translate-x-0.5" />
              </span>
            </Link>

            {/* 右门 · 走进一个世界：玩家站在世界里面，管此刻。
                背景跟主题变量（2026-12-02 修复：曾写死 纸色底，
                深色主题下这块是一张突兀的白补丁，浅字落在上面几乎看不见） */}
            <div className="nf-hover-lift rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] hover:border-[var(--nv-creative)]/50">
              <Link href="/gamesaga" className="group flex h-full flex-col p-7">
                <span className="flex items-center gap-2.5">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--nv-creative)]/15 text-[var(--nv-creative)]">
                    <Icon name="gamepad" size={21} />
                  </span>
                  <span className="text-xl font-semibold text-[var(--nv-text-primary)]">走进一个世界</span>
                  <span className="ml-auto font-mono text-[11px] tracking-[0.14em] text-[var(--nv-text-muted)]">02 · 游戏模式</span>
                </span>
                {/* 一句第一人称的话比任何说明都快：一眼看出这不是写作工具 */}
                <span
                  className="mt-4 block border-l-2 border-[var(--nv-creative)]/45 pl-4 text-base leading-relaxed text-[var(--nv-text-secondary)]"
                  style={{ fontFamily: "var(--zm-kai)" }}
                >
                  {sagaPulse
                    ? `你上次停在《${sagaPulse.title}》${sagaPulse.chapter > 0 ? `第 ${sagaPulse.chapter} 章` : "还没开场"}${sagaPulse.playAs ? `，你扮演${sagaPulse.playAs}` : ""}。`
                    : "「你站在乱葬岗旁，药铺的灯还亮着——掌柜的把账本推过来，等你写下名字。」"}
                </span>
                <span className="mt-4 block flex-1 text-[15px] leading-relaxed text-[var(--nv-text-tertiary)]">
                  {sagaPulse
                    ? `${sagaPulse.count} 条世界线在等你；也可以新开一个世界。`
                    : "先把规则、势力、你扮演谁聊清楚，再进去。"}
                </span>
                <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--nv-creative)]">
                  {sagaPulse ? "接着玩" : "现在就进去"}
                  <Icon name="arrowRight" size={13} className="transition-[translate] group-hover:translate-x-0.5" />
                </span>
              </Link>
            </div>
          </div>

          {/* 次级入口：有稿子的人、想学结构的人——都归到小说这一边，不占门的位子 */}
          <div className="nf-hero-rise mt-5 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-sm text-[var(--nv-text-tertiary)]" style={{ animationDelay: "440ms" }}>
            <span>有旧稿？</span>
            <button
              onClick={() => setNovelImportOpen(true)}
              className="inline-flex items-center gap-1 font-medium text-[var(--nv-accent)] hover:underline"
            >
              <Icon name="upload" size={12} /> 导入续写
            </button>
            <span className="text-[var(--nv-text-muted)]" aria-hidden="true">·</span>
            <Link href="/dissect" className="inline-flex items-center gap-1 font-medium text-[var(--nv-text-secondary)] hover:text-[var(--nv-text-primary)]">
              <Icon name="book" size={12} /> 拆书看结构
            </Link>
          </div>

          {/* v3.1.135 零门槛试用引导：仅在 AI 未配置时出现，命中流失风险最高的访客 */}
          {llmReady === false && (
            <Link
              href="/detector"
              className="nf-hero-rise mt-8 flex flex-col gap-3 rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-4 transition-colors hover:border-[var(--nv-accent)] sm:flex-row sm:items-center sm:gap-4"
              style={{ animationDelay: "480ms" }}
            >
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--nv-accent-soft)] text-[var(--nv-accent)]">
                <Icon name="shield" size={17} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-[var(--nv-text-primary)]">
                  还没配 AI Key？先试这个 —— 完全不需要 Key
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-[var(--nv-text-tertiary)]">
                  粘贴一段文字，30 秒看出它有多像 AI 写的。纯本地规则引擎：不联网、不上传、零成本。
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--nv-accent)]">
                立即试用 <Icon name="arrowRight" size={13} />
              </span>
            </Link>
          )}
          </div>

          {/* 旧版这里是「世界线已就绪」静态卡；现在换成同一块可拧终端，
              让「宣纸朱墨」等主题也能玩到悬浮与数字增长（2026-12-12 用户要求）。 */}
          <LoomTerminal variant="paper" />
          </div>
        </div>
      </section>

      {/* 模式选择已经并进 Hero 的两道门——同一页摆两处选模式，等于让人选两遍。 */}

      {/* 灵感文体墙：精选文体悬浮卡，点击即以该文体开局（取代旧版「纸舟星海」） */}
      <GenreWall onPick={(genre) => router.push('/explore?genre=' + encodeURIComponent(genre))} loadingId={null} />

      {/* 灵感火花：创意启发随机组合，纯本地不联网，带参开局到探讨模式 */}
      <InspirationSpark
        onStart={(genreId, text) =>
          router.push('/explore?genre=' + encodeURIComponent(genreId) + '&inspiration=' + encodeURIComponent(text))
        }
      />

      {/* 同人小说：独立功能入口（诡秘之主只是其中一个示例预设） */}
      <Link
        href="/fanfic"
        className="nf-hover-lift group flex items-center justify-between gap-4 rounded-xl border border-[var(--nv-accent)]/30 bg-[var(--nv-surface-2)] px-5 py-4 no-underline"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-[var(--nv-text-primary)]">
              <Icon name="sparkles" size={14} className="mr-1 inline-block align-text-bottom text-[var(--nv-accent)]" />
              同人小说
            </span>
            <span className="rounded-full border border-[var(--nv-accent)]/40 px-2 py-0.5 text-[10px] tracking-[0.08em] text-[var(--nv-accent)]">
              独立功能
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--nv-text-tertiary)]">
            原作的角色、地图与力量体系先立好，你加进去的那个人才是主角。示例预设：诡秘之主 · 6 位角色 / 11 张世界卡 / 蝴蝶效应法则。
          </p>
        </div>
        <span className="shrink-0 rounded-lg border border-[var(--nv-border-2)] px-3 py-1.5 text-xs text-[var(--nv-text-secondary)] transition-colors group-hover:text-[var(--nv-text-primary)]">
          进入同人小说 →
        </span>
      </Link>

      {/* 主区 */}
      <main className="relative z-10 max-w-[1600px] mx-auto px-8 py-14">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <ProjectCardSkeleton key={i} />
            ))}
          </div>
        ) : loadError && projects.length === 0 ? (
          <div className="text-center py-20">
            <div className="w-16 h-16 rounded-2xl surface-elevated flex items-center justify-center mx-auto mb-5">
              <Icon name="alert" size={28} className="text-[var(--nv-warning)]" />
            </div>
            <h2 className="text-xl font-semibold text-[var(--nv-text-secondary)] mb-2">加载失败</h2>
            <p className="text-[var(--nv-text-tertiary)] text-sm mb-2">{loadError}</p>
            <p className="text-[var(--nv-text-muted)] text-xs mb-6">多数情况是数据库未连接或 AI 未配置——看页面顶部黄色提示，按指引修复即可。</p>
            <button
              onClick={() => loadProjects()}
              className="btn-primary inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold"
            >
              重试
            </button>
          </div>
        ) : projects.length === 0 ? (
          <div className="py-10">
            <p className="text-center text-[var(--nv-text-tertiary)] text-sm mb-8">
              还没有小说项目。写书用探讨模式；想直接玩，去 Hero 右边的「走进一个世界」。
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <FeatureCard icon="upload" title="导入小说" desc="已有 txt / epub / docx 稿子？导入后直接变成可读可续写的作品，并自动提炼角色、世界观、伏笔" cta="导入我的小说" onClick={() => setNovelImportOpen(true)} />
              <FeatureCard featured icon="sparkles" title="探讨模式" desc="写小说的前置：对话式聊出世界观、角色、势力与情节脉络，聊完进写作台。玩游戏走另一条路——先设定世界，再进去扮演" href="/explore" cta="开始探讨" />
              <FeatureCard icon="sparkles" title="同人小说" desc="原作的角色、地图与力量体系先立好，你加进去的那个人才是主角。内置示例预设《诡秘之主》，也可以导入自己的原作——小说 / 游戏双模式进入" href="/fanfic" cta="进入同人小说" />
              <FeatureCard icon="book" title="拆书分析" desc="逆向学习别人的结构与文风，不生成正文——想「变成我的作品」请用导入小说" href="/dissect" cta="去拆书" />
              <FeatureCard icon="shield" title="去 AI 味检测" desc="粘贴一段文字，本地扫描机器味、逐段给改法——不需要 API Key 就能用" href="/detector" cta="立刻试试" />
            </div>
            <div className="mt-4 text-center">
              <Link href="/settings" className="inline-flex items-center gap-1.5 text-xs text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)] transition-colors">
                <Icon name="settings" size={13} /> 还没配置 AI？先去设置里填好 LLM Key
              </Link>
            </div>
            <hr className="nf-glow-line" />
            <div className="mt-2 flex flex-col items-center">
              <button onClick={loadSample} disabled={loadingSample}
                className="btn-primary text-sm px-6 py-3 rounded-xl inline-flex items-center gap-1.5 font-medium shadow-[0_0_24px_rgba(228,184,99,0.30)]">
                <Icon name="sparkles" size={15} /> {loadingSample ? "正在载入示例…" : "一键载入示例项目（仙侠）"}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2.5">
                <span className="w-1 h-4 rounded-full bg-primary/70" />
                <h2 className="text-sm font-semibold tracking-[0.18em] text-[var(--nv-text-secondary)]">我的作品</h2>
                {/* 分层页签：小说与游戏都是作品——一个格子都不空（旧版书架与作品网格抢同一个
                    stagger ref，作品卡片永远停在 opacity:0，这就是「必然有一个空空如也」） */}
                <div className="ml-2 flex items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-0.5">
                  {([["novel", "小说", projects.length], ["game", "游戏", sagaShelf.length]] as const).map(([k, label, n]) => (
                    <button
                      key={k}
                      onClick={() => setShelfTab(k)}
                      className={`rounded-md px-2.5 py-0.5 text-[10.5px] font-medium transition-all duration-200 active:scale-95 ${
                        shelfTab === k
                          ? "bg-[var(--nv-creative)]/18 text-[var(--nv-creative)] shadow-sm"
                          : "text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)] hover:bg-[var(--nv-surface-3)]"
                      }`}
                    >
                      {label} {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setNovelImportOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--nv-accent)]/45 px-2.5 py-1 text-[11px] text-[var(--nv-accent)] transition-colors hover:bg-[var(--nv-accent-soft)]"
                >
                  <Icon name="upload" size={11} />
                  导入小说
                </button>
                {residueList.length > 0 && (
                  <button
                    onClick={() => { setHygieneSel([]); setHygieneOpen(true); }}
                    className="text-[11px] px-2.5 py-1 rounded-lg border border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)] inline-flex items-center gap-1 transition-colors"
                    title="识别出疑似历史测试残留的空壳项目，移入回收站（可恢复）"
                  >
                    <Icon name="trash" size={11} />
                    清理测试残留 · {residueList.length}
                  </button>
                )}
                <span className="text-[11px] text-[var(--nv-text-muted)]">{projects.length} 部</span>
              </div>
            </div>
            {shelfTab === "novel" ? (
              <div ref={staggerRef} className="home-stagger nf-bookshelf grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                <div data-stagger-item data-stagger-index={0} className="home-stagger-item nf-hover-lift rounded-2xl">
                  <NewBookCard />
                </div>
                <div data-stagger-item data-stagger-index={0.5} className="home-stagger-item nf-hover-lift rounded-2xl">
                  <ImportBookCard onClick={() => setNovelImportOpen(true)} />
                </div>
                {projects.map((p, i) => (
                  <div key={p.id} data-stagger-item data-stagger-index={i + 1} className="home-stagger-item nf-hover-lift rounded-2xl">
                    <ProjectCard project={p} index={i} onDelete={() => deleteProject(p.id, p.name)} deletingId={deletingId} onRenamed={() => loadProjects()} />
                  </div>
                ))}
              </div>
            ) : (
              /* 游戏页签：与小说书架同一套「立着的书」外观（同一份 3D 规则） */
              <div className="nf-bookshelf">
                <div className="nf-shelf-row">
                  {sagaShelf.map((g) => (
                    <Link
                      key={g.id}
                      href={`/gamesaga/${g.id}`}
                      style={{ "--spine": spineColor(g.title) } as React.CSSProperties}
                      className="nf-book3d group flex min-h-[104px] flex-col justify-between rounded-2xl border border-[var(--nv-border-2)] p-5 pl-8"
                    >
                      <span className="flex items-center gap-2">
                        <Icon name="gamepad" size={14} className="shrink-0 text-[var(--nv-creative)]" />
                        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--nv-text-primary)]">{g.title}</span>
                      </span>
                      <span className="mt-2 flex items-end justify-between gap-2">
                        <span className="min-w-0 truncate text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                          {g.playAsName ? `你扮演${g.playAsName}` : "还没落角色"} · 点开接着玩
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--nv-text-muted)]">{g.chapterCount || 0} 章</span>
                      </span>
                    </Link>
                  ))}
                  {sagaShelf.length === 0 && (
                    <div className="col-span-full rounded-2xl border border-dashed border-[var(--nv-border-2)] p-10 text-center text-xs text-[var(--nv-text-muted)]">
                      还没有游戏世界——从探讨模式聊完设定点「以这本书开一局」，或在游戏门一句话开局
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* 清理测试残留弹窗：默认全部不勾选，删也是软删进回收站，可恢复 */}
      <Modal open={hygieneOpen} onClose={() => setHygieneOpen(false)} title="清理测试残留" icon="trash" size="md">
        <div className="text-xs text-[var(--nv-text-secondary)] leading-relaxed mb-3">
          检测到 <strong className="text-[var(--nv-text-primary)]">{residueList.length}</strong> 个疑似历史测试残留的空壳项目（零章节且名称像测试代号）。
          勾选后点击「移入回收站」——<strong className="text-[var(--nv-text-primary)]">不会物理删除</strong>，随时可从回收站恢复。有正文的项目永远不会被列进来。
        </div>
        <div className="max-h-[46vh] overflow-y-auto border border-[var(--nv-border-2)] rounded-lg mb-3">
          {residueList.map((r) => (
            <label
              key={r.id}
              className="flex items-start gap-2.5 px-3 py-2.5 border-b border-[var(--nv-border-2)]/60 last:border-b-0 cursor-pointer hover:bg-[var(--nv-surface-2)]"
            >
              <input
                type="checkbox"
                checked={hygieneSel.includes(r.id)}
                onChange={() => toggleResidue(r.id)}
                className="mt-0.5 shrink-0"
                aria-label={`选择 ${r.name}`}
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-[var(--nv-text-primary)] truncate">{r.name}</span>
                <span className="block text-[10px] text-[var(--nv-text-muted)]">{r.reason}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            onClick={() => setHygieneOpen(false)}
            className="btn-ghost text-xs px-3 py-1.5 rounded-lg"
            disabled={hygieneBusy}
          >
            取消
          </button>
          <button
            onClick={purgeResidues}
            disabled={hygieneBusy || hygieneSel.length === 0}
            className="text-xs px-3 py-1.5 rounded-lg bg-[var(--nv-primary)] text-white disabled:opacity-40"
          >
            {hygieneBusy ? "处理中…" : `移入回收站${hygieneSel.length ? `（${hygieneSel.length}）` : ""}`}
          </button>
        </div>
      </Modal>

      {/* 全局功能导览（教程）：一条主线讲清各页面关系，每条可直达 */}
      <Modal open={tourOpen} onClose={() => setTourOpen(false)} title="功能导览 · 从灵感到成书" icon="lightbulb" size="md">
        <div className="space-y-2.5 text-xs text-[var(--nv-text-secondary)] leading-relaxed">
          <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
            <p className="mb-1 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]"><Icon name="sparkles" size={13} className="text-[var(--nv-accent)]" /> 写书这条路 · 探讨模式</p>
            <p className="mb-2">写小说才需要先定设定：和 AI 走 11 步聊出世界观、角色、势力与力量体系、地图、情节脉络，聊透后生成项目进写作台。探讨结果能导出 json，换个项目/设备导入复用同一份开局。</p>
            <Link href="/explore" onClick={() => setTourOpen(false)} className="inline-flex items-center gap-1 rounded-lg bg-[var(--nv-accent)]/10 px-2.5 py-1 text-[11px] font-medium text-[var(--nv-accent)] hover:bg-[var(--nv-accent)]/20">前往探讨模式 <Icon name="arrowRight" size={11} /></Link>
          </div>
          <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
            <p className="mb-1 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]"><Icon name="book" size={13} className="text-[var(--nv-creative)]" /> 写作工作台</p>
            <p className="mb-2">写作主战场：左侧章节树、中间正文、右侧工具箱（润色对照、结构化表格、角色卡、世界书、伏笔管理都在这里）。</p>
            <p className="text-[10px] text-[var(--nv-text-tertiary)]">进入任意作品即可开始。</p>
          </div>
          <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
            <p className="mb-1 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]"><Icon name="gamepad" size={13} className="text-[var(--nv-creative)]" /> 玩游戏这条路 · 游戏模式（先设定，再进去）</p>
            <p className="mb-2">先用聊天＋卡片把世界的规则、势力、角色和一段事例故事设定好，设定够了才开局；进去后选项与自由行动推进，跑团检定掷骰定成败，每个角色都有随身物品、还会撒谎藏伏笔。想进已有小说的世界，就在这一页选那本书做前传。</p>
            <Link href="/gamesaga" onClick={() => setTourOpen(false)} className="inline-flex items-center gap-1 rounded-lg bg-[var(--nv-creative)]/10 px-2.5 py-1 text-[11px] font-medium text-[var(--nv-creative)] hover:bg-[var(--nv-creative)]/20">前往游戏模式 <Icon name="arrowRight" size={11} /></Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
              <p className="mb-1 font-medium text-[var(--nv-text-primary)]">拆书分析</p>
              <p className="mb-2 text-[11px]">逆向学习别人的结构与文风，不生成正文。</p>
              <Link href="/dissect" onClick={() => setTourOpen(false)} className="inline-flex items-center gap-1 text-[11px] text-[var(--nv-accent)] hover:underline">前往</Link>
            </div>
            <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
              <p className="mb-1 font-medium text-[var(--nv-text-primary)]">去 AI 味检测</p>
              <p className="mb-2 text-[11px]">粘贴文字扫描机器味，逐段给改法。</p>
              <Link href="/detector" onClick={() => setTourOpen(false)} className="inline-flex items-center gap-1 text-[11px] text-[var(--nv-accent)] hover:underline">前往</Link>
            </div>
            <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3">
              <p className="mb-1 font-medium text-[var(--nv-text-primary)]">创意工坊</p>
              <p className="mb-2 text-[11px]">设定库总控台：角色卡/世界书/金句统一管理。</p>
              <Link href="/workshop" onClick={() => setTourOpen(false)} className="inline-flex items-center gap-1 text-[11px] text-[var(--nv-accent)] hover:underline">前往</Link>
            </div>
          </div>
          <p className="text-[10px] text-[var(--nv-text-tertiary)]">提示：每个页面内也有自己的小教程（如游戏本顶栏「玩法」、工具箱顶部的「使用教程」），随时可看。</p>
        </div>
      </Modal>

      {/* 导入小说（txt / epub / docx）弹窗 */}
      {novelImportOpen && (
        <NovelImportLauncher open onClose={() => setNovelImportOpen(false)} />
      )}

      {/* 导入 .nfproject 备份包弹窗 */}
      {importFile && (
        <ImportDialog
          file={importFile}
          onDone={handleImportDone}
          onClose={() => setImportFile(null)}
        />
      )}

      {/* 右下角署名：GitHub + 作者 */}
      <footer className="fixed bottom-3 right-4 z-20 text-[11px] text-[var(--nv-text-muted)]">
        <a
          href="https://github.com/huanweide/storyloom-ai"
          target="_blank"
          rel="noreferrer"
          className="hover:text-[var(--nv-text-primary)] transition-colors"
        >
          GitHub
        </a>
        <span className="mx-1.5 opacity-50">·</span>
        <span>RuiTri</span>
      </footer>
    </div>
  );
}

// ─── 灵感文体墙：Lucide 图标映射（替代 emoji · 世界级打磨 FIX-HOME-1） ────────
// 纯数据模块 genres.ts 的 icon 字段仍保留 emoji（前后端共用，后端建骨架项目时落库依赖），
// 故仅在前端渲染层替换为统一 Lucide 图标，不污染数据层。
const GENRE_LUCIDE: Record<string, IconName> = {
  xianxia: "mountain", // 仙侠 → 山岳
  dushi: "building",   // 都市 → 楼宇
  xihuan: "swords",    // 西幻 → 双剑
  lishi: "history",    // 历史 → 史册
  yanqing: "heart",    // 言情 → 心
  kehuan: "rocket",    // 科幻 → 火箭
  xuanyi: "search",    // 悬疑 → 搜索
  wuxia: "sword",      // 武侠 → 剑
};

// ─── 子组件：灵感文体墙（取代旧版纸舟星海 · v2.57.0） ────────

function GenreWall({ onPick, loadingId }: { onPick: (genre: string) => void; loadingId: string | null }) {
  const featured = GENRE_TEMPLATES;
  return (
      <section aria-label="灵感文体墙" className="relative z-10 max-w-[1600px] mx-auto px-8 py-16">
      <div className="mb-7 max-w-2xl relative">
        <div className="inline-flex items-center gap-2 mb-4 px-3 py-1 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[11px] text-[var(--nv-text-tertiary)]">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--nv-primary)] glow-dot" /> 灵感文体墙 · Genre Wall
        </div>
        <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground leading-tight">
          选一种<span className="text-gradient">文体</span>，开启你的世界
        </h2>
        <p className="mt-4 text-[var(--nv-text-tertiary)] text-base leading-relaxed">
          每一种文体都是一种讲故事的呼吸——仙侠剑歌、悬疑迷雾、科幻星海。先点选你心仪的文体，进入探讨模式，和 AI 一起把世界观、角色与故事聊清楚，再动笔写正文。
        </p>
      </div>
      <div className="nf-genrewall">
        {featured.map((g) => {
          const spine = genreColor([g.name]);
          const picking = loadingId === g.id;
          return (
            <button
              key={g.id}
              onClick={() => onPick(g.name)}
              disabled={loadingId !== null}
              className="nf-gtile group"
              style={{ "--spine": spine } as React.CSSProperties}
              aria-label={`以${g.name}进入探讨模式`}
            >
              <span className="nf-float-word" aria-hidden="true">{g.name.charAt(0)}</span>
              <div className="gtile-icon mb-3"><Icon name={GENRE_LUCIDE[g.id]} size={22} className="text-[var(--nv-text-secondary)]" /></div>
              <div className="text-sm font-semibold text-[var(--nv-text-primary)]">{g.name}</div>
              <div className="text-[11px] text-[var(--nv-text-tertiary)] mt-0.5 leading-snug line-clamp-2">{g.desc}</div>
              <div className="mt-3 text-[11px] text-accent-label opacity-0 group-hover:opacity-100 transition-opacity inline-flex items-center gap-1">
                {picking ? "开局中…" : <>以此开局 <span className="transition-[translate] duration-200 group-hover:translate-x-1">→</span></>}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

// ─── 子组件：灵感火花（创意启发 · v3.1.61 新增） ────────
// 纯前端随机组合：题材 × 开局 × 张力 × 反转，不联网、契合本地优先定位。
// 点击「用这个开局」带 genre + inspiration 参数跳 /explore，探讨模式会承接这枚火花（见 explore/page.tsx）。

const SPARK_OPENERS = [
  "一觉醒来，昨天的所有记录都被抹去，唯独你记得发生过什么",
  "你收到一封寄给早已不在世的人的回信",
  "世界最后一位会魔法的人，将在今夜陨落",
  "你签下一份「永不后悔」的契约，代价未知",
  "所有人都遗忘了一个人，唯独你脑海里他的脸越来越清晰",
  "你救下的人，正是通缉令上悬赏最高的那个",
  "时间开始倒流，但只有你能感知",
  "你发现自己是某本书里的角色，而作者今天停更了",
  "末日之后，唯一能种出粮食的土地在你脚下",
  "你继承了一座没有人、却每天都有人离开痕迹的宅邸",
];

const SPARK_TENSIONS = [
  "信任与背叛", "使命与自由", "记忆与遗忘", "权力与代价",
  "爱意与责任", "真相与谎言", "个体与洪流", "救赎与沉沦",
];

const SPARK_TWISTS = [
  "而真相是——这一切都是你亲手设计的",
  "但那个你最信任的人，早已不是人类",
  "直到你发现，最大的敌人是未来的自己",
  "然而所谓世界，根本从未存在",
  "可当你揭开谜底，才发现它是一份写给你的情书",
  "但你终于明白，所谓奇迹，都是别人替你扛下的代价",
  "而那扇门后，站着二十年前的自己",
  "然而所谓结局，只是另一段故事的开头",
];

function makeSparkCombo() {
  const r = (n: number) => Math.floor(Math.random() * n);
  return { g: r(GENRE_TEMPLATES.length), o: r(SPARK_OPENERS.length), t: r(SPARK_TENSIONS.length), w: r(SPARK_TWISTS.length) };
}

function InspirationSpark({ onStart }: { onStart: (genreId: string, text: string) => void }) {
  // 初始用确定性下标，避免 SSR/CSR 随机不一致导致 hydration 报错；挂载后 random 一次，之后「换一张」再随机。
  const [combo, setCombo] = useState({ g: 0, o: 0, t: 0, w: 0 });
  const [spinning, setSpinning] = useState(false);

  useEffect(() => {
    setCombo(makeSparkCombo());
  }, []);

  const genre = GENRE_TEMPLATES[combo.g];
  const opener = SPARK_OPENERS[combo.o];
  const tension = SPARK_TENSIONS[combo.t];
  const twist = SPARK_TWISTS[combo.w];
  const text = `${genre.name}｜${opener}。核心张力：${tension}；一句话反转：${twist}`;
  const seedKey = `${combo.g}-${combo.o}-${combo.t}-${combo.w}`;

  const shuffle = () => {
    setSpinning(true);
    setCombo(makeSparkCombo());
    window.setTimeout(() => setSpinning(false), 360);
  };

  const spine = genreColor([genre.name]);

  return (
    <section aria-label="灵感火花" className="relative z-10 max-w-[1600px] mx-auto px-8 py-16">
      <div className="mb-7 max-w-2xl relative">
        <div className="inline-flex items-center gap-2 mb-4 px-3 py-1 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[11px] text-[var(--nv-text-tertiary)]">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--nv-accent)] glow-dot" /> 灵感火花 · Inspiration Spark
        </div>
        <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground leading-tight">
          不知道写什么？<span className="text-gradient">抽一张灵感牌</span>
        </h2>
        <p className="mt-4 text-[var(--nv-text-tertiary)] text-base leading-relaxed">
          系统从题材、开局、张力、反转四个维度为你随机组合——不联网、纯本地生成，点一下就是新世界。
        </p>
      </div>

      <div className="nf-spark" style={{ "--spine": spine } as React.CSSProperties}>
        <div className="nf-spark-card">
          <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
            <span className="nf-spark-genre">
              <Icon name={GENRE_LUCIDE[genre.id] ?? "sparkles"} size={15} /> {genre.name}
            </span>
            <span className="nf-spark-badge">灵感牌 · 第 {(combo.g + combo.o + combo.t + combo.w) % 99 + 1} 抽</span>
          </div>

          <p key={seedKey} className={`nf-spark-lead ${spinning ? "is-shuffling" : ""}`}>{text}</p>

          <div className="nf-spark-tags">
            <span className="nf-spark-tag"><Icon name="book" size={12} /> 开局 · {opener}</span>
            <span className="nf-spark-tag"><Icon name="scale" size={12} /> 张力 · {tension}</span>
            <span className="nf-spark-tag"><Icon name="lightbulb" size={12} /> 反转 · {twist}</span>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button onClick={shuffle} className="btn-ghost text-sm h-10 px-4 rounded-xl inline-flex items-center gap-1.5">
              <Icon name="refresh" size={15} className={spinning ? "nf-spin" : ""} /> 换一张
            </button>
            <button
              onClick={() => onStart(genre.id, text)}
              className="btn-primary nf-btn-flow text-sm h-10 px-6 rounded-xl inline-flex items-center gap-1.5 font-medium shadow-[0_0_24px_rgba(228,184,99,0.28)]"
            >
              <Icon name="sparkles" size={15} /> 用这个开局
            </button>
          </div>
        </div>
        <div className="nf-spark-aura" aria-hidden="true" />
      </div>
    </section>
  );
}

// ─── 子组件：项目卡片 ───────────────────────────────────────

function ProjectCard({ project, onDelete, deletingId, onRenamed, index = 0 }: { project: ProjectSummary; onDelete: () => void; deletingId: string | null; onRenamed?: () => void; index?: number; }) {
  // SSR/水合首屏渲染确定性绝对日期（不依赖当前时间，避免 hydration #418 文本不匹配）；
  // 挂载后升级为相对时间并每分钟自更新。与 InspirationSpark 的「确定性初值 + useEffect」范式一致。
  const [timeAgo, setTimeAgo] = useState(() => formatAbsoluteDate(new Date(project.updatedAt)));
  useEffect(() => {
    const update = () => setTimeAgo(getTimeAgo(new Date(project.updatedAt)));
    update();
    const timer = window.setInterval(update, 60000);
    return () => window.clearInterval(timer);
  }, [project.updatedAt]);
  // 没有题材就用名字哈希：否则一屏作品全同色，书架看着像色块阵列
  const spine = project.genre && project.genre.length > 0 ? genreColor(project.genre) : spineColor(project.name);
  // 虚空特效位置随作品变化（每本书的悬浮"虚空"不同）
  const vx = 18 + (index * 37) % 64;
  const vy = 14 + (index * 53) % 70;
  // 行内改名状态
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(project.name);
  const [renamingBusy, setRenamingBusy] = useState(false);

  const startRename = () => {
    setNameDraft(project.name);
    setRenaming(true);
  };
  const cancelRename = () => setRenaming(false);
  const commitRename = async () => {
    const next = nameDraft.trim();
    if (!next || next === project.name || renamingBusy) return;
    setRenamingBusy(true);
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || "改名失败");
      }
      toastSuccess(`已改名为「${next}」`);
      setRenaming(false);
      onRenamed?.();
    } catch (err: any) {
      toastError(err?.message || "改名失败");
    } finally {
      setRenamingBusy(false);
    }
  };

  return (
    <div
      className="group nf-book3d flex flex-col overflow-hidden rounded-2xl p-5 pl-8"
      style={{ "--spine": spine, "--vx": `${vx}%`, "--vy": `${vy}%` } as React.CSSProperties}
    >
      <span className="nf-void" aria-hidden="true" />
      <span className="nf-bookmark" aria-hidden="true">{project.name.charAt(0)}</span>
      <div className="flex items-start justify-between mb-3 relative z-[1]">
        {renaming ? (
          <div className="flex-1 mr-2 flex items-center gap-1.5">
            <input
              autoFocus
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") cancelRename();
              }}
              maxLength={60}
              className="flex-1 min-w-0 text-sm font-bold bg-[var(--nv-surface-2)] border border-[var(--nv-primary)]/40 rounded-lg px-2 py-1 text-foreground focus:outline-none focus:ring-2 focus:ring-[var(--nv-primary)]/15"
              aria-label="新的小说名称"
            />
            <button
              onClick={commitRename}
              disabled={renamingBusy || !nameDraft.trim()}
              className="text-[var(--nv-text-muted)] hover:text-success transition-all disabled:opacity-40 shrink-0"
              title="确认改名"
              aria-label="确认改名"
            >
              <Icon name="check" size={15} />
            </button>
            <button
              onClick={cancelRename}
              disabled={renamingBusy}
              className="text-[var(--nv-text-muted)] hover:text-destructive transition-all shrink-0"
              title="取消"
              aria-label="取消改名"
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        ) : (
          <>
            <h3 className="font-bold text-lg md:text-xl truncate flex-1 mr-2 text-foreground">
              {project.name}
            </h3>
            <button
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); startRename(); }}
              className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-[var(--nv-text-muted)] hover:text-[var(--nv-text-secondary)] transition-all shrink-0"
              title="改名"
              aria-label="改名"
            >
              <Icon name="pencil" size={13} />
            </button>
          </>
        )}
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onDelete(); }}
          disabled={deletingId === project.id}
          className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-[var(--nv-text-muted)] hover:text-destructive transition-all shrink-0 disabled:opacity-40"
          title="删除项目"
          aria-label="删除项目"
        >
          <Icon name="x" size={14} />
        </button>
      </div>

      <p className="text-sm text-[var(--nv-text-tertiary)] mb-3 line-clamp-2 flex-1 leading-relaxed relative z-[1]">
        {project.description || "暂无描述"}
      </p>

      {safeSplit(project.genre).length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-3 relative z-[1]">
          {safeSplit(project.genre).map((g) => (
            <span key={g} className="text-[10px] px-2 py-0.5 rounded-lg bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)] border border-[var(--nv-border-2)]">
              {g}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 mb-4 relative z-[1]">
        <span className="nf-stat"><Icon name="user" size={11} /> {project._count.characters} 角色</span>
        <span className="nf-stat"><Icon name="book" size={11} /> {project._count.lorebookEntries} 词条</span>
        <span className="nf-stat"><Icon name="file" size={11} /> {project._count.storyNodes} 节点</span>
        <span className="nf-stat"><Icon name="target" size={11} /> {formatWordCount(project.targetWordCount)}</span>
      </div>

      <div className="flex items-center justify-between pt-3 border-t border-[var(--nv-border-2)] relative z-[1]">
        <span className="text-[10px] text-[var(--nv-text-muted)]">{timeAgo}</span>
              <div className="flex items-center gap-3">
                <Link
                  href={`/read/${project.id}`}
                  className="text-xs text-[var(--nv-text-secondary)] hover:text-[var(--nv-primary)] inline-flex items-center gap-1 transition-colors"
                  title="移动优先的阅读模式"
                >
                  <Icon name="book" size={12} /> 阅读
                </Link>
                <Link
                  href={`/workspace/${project.id}`}
                  className="text-xs text-primary hover:text-primary font-medium inline-flex items-center gap-1 transition-colors"
                >
                  进入工作台 <span className="transition-[translate] duration-200 group-hover:translate-x-1">→</span>
                </Link>
              </div>
      </div>
    </div>
  );
}

// ─── 子组件：新建小说卡（+ 号入口） ─────────────────────────
function NewBookCard() {
  return (
    <Link
      href="/explore"
      className="nf-book3d nf-newbook group flex h-full min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--nv-border-3)] text-[var(--nv-text-tertiary)] transition-all hover:border-primary/50 hover:text-[var(--nv-text-primary)]"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-2xl font-light text-[var(--nv-text-secondary)] transition-[translate] duration-200 group-hover:scale-110 group-hover:border-primary/40 group-hover:bg-[var(--nv-primary-soft)] group-hover:text-primary">
        +
      </span>
      <span className="text-sm font-medium">新建小说</span>
      <span className="text-[11px] text-[var(--nv-text-muted)]">从探讨模式开始构思</span>
    </Link>
  );
}

// ─── 子组件：导入已有小说卡（书架常驻入口 · v3.1.149） ─────
function ImportBookCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="nf-book3d nf-newbook group flex h-full min-h-[240px] w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--nv-border-3)] text-[var(--nv-text-tertiary)] transition-all hover:border-[var(--nv-accent)]/50 hover:text-[var(--nv-text-primary)]"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-accent)] transition-[translate] duration-200 group-hover:scale-110 group-hover:border-[var(--nv-accent)]/40 group-hover:bg-[var(--nv-accent-soft)]">
        <Icon name="upload" size={20} />
      </span>
      <span className="text-sm font-medium">导入小说</span>
      <span className="text-[11px] text-[var(--nv-text-muted)]">txt / epub / docx · 导入即成作品</span>
    </button>
  );
}

// ─── 子组件：起步引导卡 ─────────────────────────────────────

function FeatureCard({
  icon,
  title,
  desc,
  href,
  cta,
  featured = false,
  onClick,
  className,
}: {
  icon: IconName;
  title: string;
  desc: string;
  href?: string;
  cta: string;
  featured?: boolean;
  /** 触发弹窗类动作时传；有 onClick 时渲染为 <button>，否则渲染为 <Link> */
  onClick?: () => void;
  className?: string;
}) {
  const cls = `group surface-elevated rounded-2xl p-5 flex flex-col text-left hover:border-primary/30 transition-all ${featured ? "sm:col-span-2 p-7" : ""} ${className ?? ""}`;
  const inner = (
    <>
      <div className={`w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-3 ${featured ? "w-12 h-12" : ""}`}>
        <Icon name={icon} size={featured ? 24 : 20} />
      </div>
      <h3 className={`font-semibold text-foreground mb-1 ${featured ? "text-xl" : ""}`}>{title}</h3>
      <p className="text-sm text-[var(--nv-text-tertiary)] leading-relaxed flex-1 mb-3">{desc}</p>
      <span className="text-xs text-primary group-hover:text-primary font-medium inline-flex items-center gap-1">
        {cta} <Icon name="arrowRight" size={12} className="transition-[translate] duration-200 group-hover:translate-x-1" />
      </span>
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls}>
        {inner}
      </button>
    );
  }
  return (
    <Link href={href ?? "#"} className={cls}>
      {inner}
    </Link>
  );
}

// ─── 子组件：项目卡片骨架屏（加载态，与 ProjectCard 同形，禁通用 spinner） ──
function ProjectCardSkeleton() {
  return (
    <div className="nf-book3d rounded-2xl p-5 flex flex-col gap-3">
      <div className="relative h-5 w-2/3 rounded-lg bg-[var(--nv-surface-2)] overflow-hidden">
        <span className="absolute inset-0 shimmer-line" />
      </div>
      <div className="relative h-3 w-full rounded bg-[var(--nv-surface-2)] overflow-hidden">
        <span className="absolute inset-0 shimmer-line" />
      </div>
      <div className="relative h-3 w-4/5 rounded bg-[var(--nv-surface-2)] overflow-hidden">
        <span className="absolute inset-0 shimmer-line" />
      </div>
      <div className="flex gap-2 mt-2">
        <div className="relative h-4 w-14 rounded-lg bg-[var(--nv-surface-2)] overflow-hidden">
          <span className="absolute inset-0 shimmer-line" />
        </div>
        <div className="relative h-4 w-14 rounded-lg bg-[var(--nv-surface-2)] overflow-hidden">
          <span className="absolute inset-0 shimmer-line" />
        </div>
      </div>
      <div className="relative h-3 w-1/3 rounded bg-[var(--nv-surface-2)] overflow-hidden mt-2">
        <span className="absolute inset-0 shimmer-line" />
      </div>
    </div>
  );
}

// ─── 助手函数 ───────────────────────────────────────────────

function getTimeAgo(date: Date): string {
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (hours < 24) return `${hours} 小时前`;
  if (days < 30) return `${days} 天前`;
  return date.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
}

// 固定 Asia/Shanghai（UTC+8）手工格式化 YYYY-MM-DD：
// 只依赖 updatedAt、不依赖「当前时间」与 ICU，保证 SSR 与客户端首屏逐字一致（hydration 安全）。
function formatAbsoluteDate(date: Date): string {
  const t = new Date(date.getTime() + 8 * 3600 * 1000);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

function formatWordCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万字`;
  if (n >= 1000) return `${n.toLocaleString()}字`;
  return `${n}字`;
}

// 题材 → 书脊色：常见题材关键词取对应色相，未命中回退靛蓝
const GENRE_SPINE: Array<[string, string]> = [
  ["仙侠", "oklch(0.70 0.13 95)"],
  ["玄幻", "oklch(0.68 0.12 120)"],
  ["科幻", "oklch(0.62 0.19 270)"],
  ["都市", "oklch(0.62 0.15 230)"],
  ["悬疑", "oklch(0.55 0.20 22)"],
  ["历史", "oklch(0.70 0.13 70)"],
  ["言情", "oklch(0.60 0.20 295)"],
  ["奇幻", "oklch(0.66 0.16 320)"],
  ["军事", "oklch(0.60 0.14 160)"],
  ["游戏", "oklch(0.72 0.15 85)"],
  ["体育", "oklch(0.62 0.17 45)"],
  ["恐怖", "oklch(0.56 0.15 290)"],
];
function genreColor(genre: string[]): string {
  for (const g of genre) {
    for (const [keyword, color] of GENRE_SPINE) {
      if (g.includes(keyword)) return color;
    }
  }
  return "oklch(0.62 0.19 270)";
}

/**
 * 按名字取书脊色（2026-12-12）。
 *
 * 游戏本没有 genre 字段，`genreColor([])` 会一律返回同一个紫 —— 一屏游戏本
 * 全是同色的书，等于没有书架。这里用名字哈希取固定五色：
 * 同一本书永远同色（刷新不变），不同的书自然分开。
 * 题材优先的 `genreColor` 仍是小说侧的首选，冲突时它胜出。
 */
const SPINE_PALETTE = [
  "oklch(0.66 0.13 235)",
  "oklch(0.68 0.14 32)",
  "oklch(0.70 0.11 152)",
  "oklch(0.68 0.13 300)",
  "oklch(0.72 0.11 82)",
];
function spineColor(name: string): string {
  let h = 0;
  const s = String(name || "");
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return SPINE_PALETTE[Math.abs(h) % SPINE_PALETTE.length];
}
