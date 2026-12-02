"use client";

/**
 * 同人小说 · 独立功能入口（2026-12-02 用户令）
 *
 * 定位：这不是「诡秘之主专用页」——诡秘之主只是内置的**示例预设**。
 * 页面结构按用户要的顺序：
 *   ① 选原作（示例预设 / 导入自己的原作）
 *   ② 左栏导入与解析，右栏填自己的同人需求
 *   ③ 完成后选进入方式：小说模式（写作台）/ 游戏模式（第一视角扮演）
 *
 * 装配与建本全在 src/lib/fanfic/（cards / create-novel / start-game），
 * 页面只收集与展示——判据不进 UI，才能被单测钉住。
 */
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { toastError, toastInfo } from "@/components/ui/toast";
import { assembleFanficCards, type ImportedCharacter, type ImportedLore } from "@/lib/fanfic/cards";
import { buildFanficConfig, createFanficNovel } from "@/lib/fanfic/create-novel";
import { startFanficGame } from "@/lib/fanfic/start-game";
import {
  FANFIC_DEFAULT_OPENING,
  FANFIC_IMPORT_HINT,
  FANFIC_PLAYER_HINT,
} from "@/core/game/fanfic-preset";

const PRESET_CAST = ["克莱恩·莫雷蒂", "邓恩·史密斯", "老尼尔", "莎莉丝特"];

const ROLE_LABEL: Record<string, string> = {
  protagonist: "主角",
  antagonist: "反派",
  supporting: "配角",
  mentor: "师长",
  love_interest: "感情线",
  catalyst: "搅局者",
  comic_relief: "调剂",
  background: "背景",
};

export default function FanficPage() {
  const router = useRouter();

  // 原作来源
  const [presetOn, setPresetOn] = useState(true);
  const [rawText, setRawText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseMsg, setParseMsg] = useState("");
  const [chars, setChars] = useState<ImportedCharacter[]>([]);
  const [lore, setLore] = useState<ImportedLore[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLDivElement>(null);
  const stagingRef = useRef<string | null>(null);

  // 同人需求
  const [titleTouched, setTitleTouched] = useState(false);
  const [titleInput, setTitleInput] = useState("诡秘之主 · 同人");
  const [playAs, setPlayAs] = useState("克莱恩·莫雷蒂");
  const [openingNode, setOpeningNode] = useState("");
  const [direction, setDirection] = useState("");
  const [customs, setCustoms] = useState<Array<{ name: string; description: string }>>([]);

  const [entering, setEntering] = useState<"novel" | "game" | null>(null);

  // 没手动改过标题时，跟着预设走（示例是《诡秘之主》，关掉就是自己的同人）
  const title = titleTouched ? titleInput : presetOn ? "诡秘之主 · 同人" : "我的同人";

  // 预设开关同时管「扮演谁」的默认值：关掉示例就不该还占着示例主角
  const togglePreset = useCallback((next: boolean) => {
    setPresetOn(next);
    setPlayAs((prev) => {
      if (!next && prev === PRESET_CAST[0]) return "";
      if (next && !prev.trim()) return PRESET_CAST[0];
      return prev;
    });
  }, []);

  const ensureStaging = useCallback(async (): Promise<string | null> => {
    if (stagingRef.current) return stagingRef.current;
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `同人素材 · ${title.trim() || "原作"}`,
        genre: ["同人"],
        description: "同人页导入解析的暂存项目；建好同人项目后自动回收。",
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.id) {
      toastError(data?.error || "无法创建解析暂存项目");
      return null;
    }
    stagingRef.current = data.id as string;
    return stagingRef.current;
  }, [title]);

  const parseOriginal = useCallback(async () => {
    const text = rawText.trim();
    if (text.length < 30) {
      toastError("文本太短——至少贴一段原作设定或章节正文");
      return;
    }
    if (parsing) return;
    setParsing(true);
    setParseMsg("准备解析…");
    try {
      const projectId = await ensureStaging();
      if (!projectId) return;
      const res = await fetch("/api/import/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, rawText: text, importMode: "settings" }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        toastError(data?.error || `解析失败（HTTP ${res.status}）`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let failed = "";
      // 解析接口不写库：结果只在 done 事件的 extractedCharacters / extractedLoreEntries 里
      // （真机实锤：读项目详情拿到 0 角色 —— 暂存项目只是任务宿主）
      let donePayload: Record<string, unknown> | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          try {
            const evt = JSON.parse(line.slice(6)) as Record<string, unknown>;
            if (typeof evt.message === "string" && evt.message) setParseMsg(evt.message);
            if (evt.type === "error") failed = String(evt.message ?? "解析失败");
            if (evt.type === "done") donePayload = evt;
          } catch {
            /* 半包 JSON 跳过，下一块会补齐 */
          }
        }
        // 收到 done 立刻收尾，不依赖服务端关流（真机：流不关会让按钮一直「解析中…」）
        if (donePayload) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
      if (failed) {
        toastError(failed);
        return;
      }
      if (!donePayload) {
        toastError("解析没有返回结果，请重试");
        return;
      }

      const rawChars = Array.isArray(donePayload.extractedCharacters)
        ? (donePayload.extractedCharacters as Array<Record<string, unknown>>)
        : [];
      const rawLore = Array.isArray(donePayload.extractedLoreEntries)
        ? (donePayload.extractedLoreEntries as Array<Record<string, unknown>>)
        : [];
      const nextChars: ImportedCharacter[] = rawChars
        .filter((c) => String(c.name ?? "").trim())
        .map((c) => ({
          name: String(c.name),
          role: String(c.role ?? "supporting"),
          aliases: Array.isArray(c.aliases) ? (c.aliases as string[]) : [],
          background: String(c.background ?? ""),
          storyLine: String(c.storyLine ?? ""),
          present: c.role === "protagonist",
          selected: true,
        }));
      const nextLore: ImportedLore[] = rawLore
        .filter((l) => String(l.title ?? "").trim())
        .map((l) => ({
          title: String(l.title),
          category: String(l.category ?? "custom"),
          keys: Array.isArray(l.keys) ? (l.keys as string[]) : [],
          content: String(l.content ?? ""),
          selected: true,
        }));

      setChars(nextChars);
      setLore(nextLore);
      setParseMsg(`解析完成：角色 ${nextChars.length} · 世界 ${nextLore.length}`);
      // 结果已在内存，暂存项目用完即回收（解析接口本身不落库）
      await fetch(`/api/projects/${projectId}`, { method: "DELETE" }).catch(() => {});
      stagingRef.current = null;
      toastInfo(`已提取 ${nextChars.length} 位角色、${nextLore.length} 条世界设定，勾选要用的`);
    } catch (err) {
      toastError(err instanceof Error ? err.message : "解析中断");
    } finally {
      setParsing(false);
    }
  }, [rawText, parsing, ensureStaging]);

  const onPickFile = useCallback(async (file: File | null) => {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      toastError("文件太大——建议先截取设定与人设部分（4MB 以内）");
      return;
    }
    const text = await file.text();
    setRawText(text.replace(/\r\n/g, "\n"));
    toastInfo(`已读入 ${file.name}（${text.length.toLocaleString()} 字）`);
  }, []);

  const cards = () =>
    assembleFanficCards({
      presetOn,
      openingNode,
      playAs,
      customRoles: customs,
      importedCharacters: chars,
      importedLore: lore,
    });

  const cleanupStaging = useCallback(async () => {
    const id = stagingRef.current;
    if (!id) return;
    stagingRef.current = null;
    await fetch(`/api/projects/${id}`, { method: "DELETE" }).catch(() => {});
  }, []);

  const guardEmpty = useCallback((): boolean => {
    const hasImported =
      chars.filter((c) => c.selected !== false).length > 0 || lore.filter((l) => l.selected !== false).length > 0;
    if (!presetOn && !hasImported) {
      toastError("先开一个原作预设，或导入原作设定——空世界进去没有意义");
      return false;
    }
    if (!playAs.trim() && customs.filter((c) => c.name.trim()).length === 0) {
      toastError("先填「你想扮演谁」，或加一个自创角色");
      return false;
    }
    return true;
  }, [presetOn, chars, lore, playAs, customs]);

  const enterNovel = useCallback(async () => {
    if (entering || !guardEmpty()) return;
    setEntering("novel");
    try {
      const config = buildFanficConfig({ title, playAs, direction, presetOn, customRoles: customs });
      const r = await createFanficNovel({ config, cards: cards(), openingNode, direction });
      if (!r.ok && !r.projectId) {
        toastError(r.error || "建项目失败");
        return;
      }
      await cleanupStaging();
      if (!r.ok) toastError(`${r.error || "角色/世界书写入失败"}——项目已建好，可进写作台手动补`);
      router.push(`/workspace/${r.projectId}`);
    } finally {
      setEntering(null);
    }
  }, [entering, guardEmpty, title, playAs, direction, presetOn, customs, openingNode, router, cleanupStaging]);

  const enterGame = useCallback(async () => {
    if (entering || !guardEmpty()) return;
    setEntering("game");
    try {
      const r = await startFanficGame({
        presetOn,
        openingNode,
        playAs,
        title,
        customRoles: customs,
        importedCharacters: chars,
        importedLore: lore,
      });
      if (!r.ok || !r.sagaId) {
        toastError(r.error || "开演失败");
        return;
      }
      await cleanupStaging();
      toastInfo("同人世界已立好，正在进入…");
      router.push(`/gamesaga/${r.sagaId}?fresh=1`);
    } finally {
      setEntering(null);
    }
  }, [entering, guardEmpty, presetOn, openingNode, playAs, title, customs, chars, lore, router, cleanupStaging]);

  const selectedChars = chars.filter((c) => c.selected !== false).length;
  const selectedLore = lore.filter((l) => l.selected !== false).length;

  return (
    <div className="relative min-h-screen">
      {/* 顶部氛围：极淡主题色渐隐，不抢内容 */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-[var(--nv-accent)]/10 via-[var(--nv-accent)]/[0.03] to-transparent"
      />

      <div className="relative mx-auto w-full max-w-6xl px-4 pb-10 pt-7 sm:px-6">
        {/* ── HERO ─────────────────────────────────── */}
        <header className="mb-7 flex flex-col-reverse items-start gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 max-w-xl">
            <div className="mb-3 flex items-center gap-1.5 text-[11px] text-[var(--nv-text-muted)]">
              <Link href="/" className="hover:text-[var(--nv-text-secondary)]">首页</Link>
              <span className="opacity-50">/</span>
              <span className="text-[var(--nv-text-tertiary)]">同人小说</span>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--nv-accent)]/40 bg-[var(--nv-accent-soft)] px-2.5 py-1 text-[10.5px] tracking-[0.14em] text-[var(--nv-accent)]">
              <Icon name="sparkles" size={11} /> 功能特色 · 独立入口
            </span>
            <h1 className="mt-3 text-[28px] font-semibold leading-tight tracking-wide text-[var(--nv-text-primary)] sm:text-[32px]">
              同人小说
            </h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--nv-text-secondary)]">
              原作是世界的底，你加进去的那个人才是故事的主角。角色初期人设、地图、力量体系与蝴蝶效应法则先立好，
              剩下的交给你的选择。
            </p>
            <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
              {[
                { icon: "users" as const, text: "只收人设与设定，不收剧情正文" },
                { icon: "gitBranch" as const, text: "剧情可被蝴蝶效应改写" },
                { icon: "gamepad" as const, text: "小说 / 游戏 双模式进入" },
              ].map((it) => (
                <span
                  key={it.text}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] px-2.5 py-1 text-[var(--nv-text-tertiary)]"
                >
                  <Icon name={it.icon} size={11} className="text-[var(--nv-accent)]" /> {it.text}
                </span>
              ))}
            </div>
          </div>

          {/* 展示：三张叠放的世界卡（纯 CSS，不加载图片） */}
          <div aria-hidden className="relative h-[188px] w-[300px] shrink-0 self-center sm:self-auto">
            <div className="absolute left-0 top-8 z-10 h-[150px] w-[104px] -rotate-[8deg] overflow-hidden rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] shadow-[0_12px_26px_rgba(0,0,0,0.10)] transition-transform duration-300 hover:-translate-y-1">
              <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--nv-text-tertiary)]/30" />
              <div className="border-b border-[var(--nv-border-2)] px-2.5 py-1.5 text-[9px] tracking-[0.22em] text-[var(--nv-text-muted)]">
                人设
              </div>
              <div className="space-y-1.5 p-2.5 text-[9.5px] leading-tight text-[var(--nv-text-tertiary)]">
                <div>克莱恩</div>
                <div>邓恩</div>
                <div>老尼尔</div>
                <div>莎莉丝特</div>
              </div>
            </div>
            <div className="absolute left-[88px] top-0 z-20 h-[170px] w-[112px] rotate-[2deg] overflow-hidden rounded-lg border border-[var(--nv-accent)]/35 bg-[var(--nv-surface-1)] shadow-[0_16px_34px_rgba(0,0,0,0.14)] transition-transform duration-300 hover:-translate-y-1">
              <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--nv-accent)]/50" />
              <div className="border-b border-[var(--nv-border-2)] px-2.5 py-1.5 text-[9px] tracking-[0.22em] text-[var(--nv-accent)]">
                世界
              </div>
              <div className="space-y-2 p-2.5 text-[9.5px] leading-snug text-[var(--nv-text-tertiary)]">
                <div>鲁恩王国 › 廷根</div>
                <div>贝克兰德</div>
                <div>序列 9 → 1</div>
                <div>值夜者 · 黑夜教会</div>
              </div>
            </div>
            <div className="absolute left-[184px] top-10 z-10 h-[142px] w-[102px] rotate-[8deg] overflow-hidden rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] shadow-[0_12px_26px_rgba(0,0,0,0.10)] transition-transform duration-300 hover:-translate-y-1">
              <div className="absolute inset-x-0 top-0 h-[2px] bg-[var(--nv-text-tertiary)]/30" />
              <div className="border-b border-[var(--nv-border-2)] px-2.5 py-1.5 text-[9px] tracking-[0.22em] text-[var(--nv-text-muted)]">
                规则
              </div>
              <div className="p-2.5 text-[9px] leading-relaxed text-[var(--nv-text-tertiary)]">
                蝴蝶效应：
                <br />
                不去阻止，
                <br />
                该来的照样来；
                <br />
                改了成因，
                <br />
                世界随之改写。
              </div>
            </div>
          </div>
        </header>

        {/* ── ① 选原作 ─────────────────────────────── */}
        <section className="mb-4">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[13px] font-medium tracking-wide text-[var(--nv-text-primary)]"><span className="h-3 w-[2px] rounded-full bg-[var(--nv-accent)]/70" />① 选一个原作</h2>
            <span className="text-[11px] text-[var(--nv-text-muted)]">内置预设只是示例，也可以导入自己的原作</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {/* 示例预设：诡秘之主 */}
            <button
              type="button"
              onClick={() => togglePreset(!presetOn)}
              aria-pressed={presetOn}
              className={`group flex items-stretch gap-3 rounded-xl border p-3 text-left transition-all ${
                presetOn
                  ? "border-[var(--nv-accent)]/60 bg-[var(--nv-surface-2)] ring-1 ring-[var(--nv-accent)]/40"
                  : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] hover:border-[var(--nv-border-3)]"
              }`}
            >
              <div className="relative h-[86px] w-[64px] shrink-0 overflow-hidden rounded-md border border-black/20 bg-[linear-gradient(155deg,#26324a,#121a28_55%,#2b211a)]">
                <span className="absolute inset-0 flex items-center justify-center font-serif text-[26px] text-white/85">诡</span>
                <span className="absolute inset-x-0 bottom-1 text-center text-[6.5px] tracking-[0.16em] text-white/45">
                  LORD OF MYSTERY
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13.5px] font-medium text-[var(--nv-text-primary)]">诡秘之主</span>
                  <span className="rounded-full border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[9.5px] text-[var(--nv-text-muted)]">
                    示例预设
                  </span>
                  {presetOn && <Icon name="check" size={13} className="ml-auto text-[var(--nv-accent)]" />}
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                  蒸汽与神秘并存的鲁恩王国：值夜者、序列途径、灰雾之上。角色只给开局那一刻的性格与位置。
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-[var(--nv-text-muted)]">
                  <span>6 位角色</span>
                  <span>·</span>
                  <span>11 张世界卡</span>
                  <span>·</span>
                  <span>蝴蝶效应</span>
                </div>
              </div>
            </button>

            {/* 导入自己的原作 */}
            <button
              type="button"
              onClick={() => {
                togglePreset(false);
                importRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              className="group flex items-center gap-3 rounded-xl border border-dashed border-[var(--nv-border-3)] bg-[var(--nv-surface-1)] p-3 text-left transition-colors hover:border-[var(--nv-accent)]/50"
            >
              <span className="flex h-[86px] w-[64px] shrink-0 items-center justify-center rounded-md border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-muted)]">
                <Icon name="upload" size={18} />
              </span>
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium text-[var(--nv-text-primary)]">导入我的原作</div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                  贴原作设定或整本 txt。只精简提取人设与世界卡，剧情正文不进世界。
                </p>
                <div className="mt-1.5 text-[10px] text-[var(--nv-text-muted)]">支持几百章长文 · 只做精简提取</div>
              </div>
            </button>
          </div>
        </section>

        {/* ── ② 两栏：原作素材 / 同人需求 ─────────────── */}
        <div className="grid gap-4 lg:grid-cols-2">
          {/* 左：原作素材 */}
          <section ref={importRef} className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-4">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-[13px] font-medium tracking-wide text-[var(--nv-text-primary)]"><span className="h-3 w-[2px] rounded-full bg-[var(--nv-accent)]/70" />② 原作素材</h2>
              <span className="text-[11px] text-[var(--nv-text-muted)]">人设 + 世界卡</span>
            </div>

            <div className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12.5px] text-[var(--nv-text-primary)]">《诡秘之主》示例预设</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                    6 位角色（开局性格与位置）、11 张世界卡、序列体系与蝴蝶效应法则。
                  </p>
                </div>
                <Switch id="fanfic-preset" size="sm" checked={presetOn} onCheckedChange={togglePreset} className="shrink-0" />
              </div>
              {presetOn && (
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {PRESET_CAST.map((n) => (
                    <span key={n} className="rounded-md bg-[var(--nv-surface-3)] px-2 py-0.5 text-[10.5px] text-[var(--nv-text-tertiary)]">
                      {n}
                    </span>
                  ))}
                  <span className="px-1 text-[10.5px] text-[var(--nv-text-muted)]">开场在场，其余在世界书</span>
                </div>
              )}
            </div>

            <div className="mt-3 rounded-lg border border-dashed border-[var(--nv-border-3)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12.5px] text-[var(--nv-text-primary)]">导入原作小说 / 设定</div>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--nv-border-2)] px-2 py-1 text-[10.5px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)]"
                >
                  <Icon name="upload" size={11} /> 选 txt
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".txt,text/plain"
                  className="hidden"
                  onChange={(e) => void onPickFile(e.target.files?.[0] ?? null)}
                />
              </div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">{FANFIC_IMPORT_HINT}</p>
              <textarea
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                rows={4}
                placeholder="把原作的人物设定、世界观、势力、地图贴在这里；也可以直接贴全书。"
                aria-label="原作设定文本"
                className="input-glass mt-2 w-full resize-y rounded-lg px-2.5 py-2 text-[12.5px] leading-relaxed"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-[var(--nv-text-muted)]">
                  {rawText.trim() ? `${rawText.trim().length.toLocaleString()} 字` : "原文越长越慢，只做精简提取"}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void parseOriginal()} disabled={parsing} className="gap-1.5">
                  {parsing ? <Icon name="loader" size={12} className="animate-spin" /> : <Icon name="bot" size={12} />}
                  {parsing ? "解析中…" : "解析人设与世界卡"}
                </Button>
              </div>
              {parseMsg && <p className="mt-1.5 text-[10.5px] text-[var(--nv-text-tertiary)]">{parseMsg}</p>}
            </div>

            {(chars.length > 0 || lore.length > 0) && (
              <div className="mt-3">
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-[var(--nv-text-muted)]">
                  <span>
                    已提取：角色 {selectedChars}/{chars.length} · 世界 {selectedLore}/{lore.length}
                  </span>
                  <span>取消勾选 = 不带进这次同人</span>
                </div>
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1 custom-scrollbar">
                  {chars.map((c, i) => (
                    <div key={`c-${c.name}-${i}`} className="rounded-lg border border-[var(--nv-border-2)] px-2.5 py-2">
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={c.selected !== false}
                          onChange={(e) =>
                            setChars((prev) => prev.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))
                          }
                          aria-label={`采纳角色 ${c.name}`}
                          className="mt-0.5 accent-[var(--nv-primary)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12.5px] text-[var(--nv-text-primary)]">{c.name}</span>
                            <span className="rounded bg-[var(--nv-surface-3)] px-1.5 py-0.5 text-[9.5px] text-[var(--nv-text-tertiary)]">
                              {ROLE_LABEL[c.role ?? ""] ?? c.role ?? "角色"}
                            </span>
                            <label className="ml-auto flex items-center gap-1 text-[9.5px] text-[var(--nv-text-muted)]">
                              <input
                                type="checkbox"
                                checked={c.present !== false}
                                onChange={(e) =>
                                  setChars((prev) => prev.map((x, j) => (j === i ? { ...x, present: e.target.checked } : x)))
                                }
                                aria-label={`${c.name} 开场在场`}
                                className="accent-[var(--nv-accent)]"
                              />
                              开场在场
                            </label>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-relaxed text-[var(--nv-text-tertiary)]">
                            {c.background || c.storyLine || "（解析未给出描述）"}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                  {lore.map((l, i) => (
                    <label
                      key={`l-${l.title}-${i}`}
                      className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--nv-border-2)] px-2.5 py-2"
                    >
                      <input
                        type="checkbox"
                        checked={l.selected !== false}
                        onChange={(e) =>
                          setLore((prev) => prev.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))
                        }
                        className="mt-0.5 accent-[var(--nv-primary)]"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12.5px] text-[var(--nv-text-primary)]">{l.title}</span>
                          <span className="rounded bg-[var(--nv-surface-3)] px-1.5 py-0.5 text-[9.5px] text-[var(--nv-text-tertiary)]">
                            {l.category || "设定"}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-relaxed text-[var(--nv-text-tertiary)]">
                          {l.content || "（空）"}
                        </p>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 右：同人需求 */}
          <section className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-4">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-[13px] font-medium tracking-wide text-[var(--nv-text-primary)]"><span className="h-3 w-[2px] rounded-full bg-[var(--nv-accent)]/70" />③ 你的同人需求</h2>
              <span className="text-[11px] text-[var(--nv-text-muted)]">设定圆满即可开演</span>
            </div>

            <label htmlFor="fanfic-title" className="mb-1 block text-[11.5px] text-[var(--nv-text-secondary)]">
              这次叫什么
            </label>
            <input
              id="fanfic-title"
              value={title}
              onChange={(e) => {
                setTitleTouched(true);
                setTitleInput(e.target.value);
              }}
              placeholder="诡秘之主 · 同人"
              className="input-glass w-full rounded-lg px-3 py-2 text-[12.5px]"
            />

            <label htmlFor="fanfic-playas" className="mb-1 mt-3 block text-[11.5px] text-[var(--nv-text-secondary)]">
              你想扮演谁
            </label>
            <input
              id="fanfic-playas"
              value={playAs}
              onChange={(e) => setPlayAs(e.target.value)}
              placeholder={presetOn ? "克莱恩·莫雷蒂" : "自创角色名，或原作里的任意角色"}
              className="input-glass w-full rounded-lg px-3 py-2 text-[12.5px]"
            />
            {presetOn && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {PRESET_CAST.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setPlayAs(n)}
                    className={`rounded-md px-2 py-0.5 text-[10.5px] transition-colors ${
                      playAs === n
                        ? "bg-[var(--nv-primary)] text-[var(--nv-text-primary)]"
                        : "bg-[var(--nv-surface-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)]"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">{FANFIC_PLAYER_HINT}</p>

            <div className="mt-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11.5px] text-[var(--nv-text-secondary)]">自创角色（可多个）</span>
                <button
                  type="button"
                  onClick={() => setCustoms((prev) => [...prev, { name: "", description: "" }])}
                  className="flex items-center gap-1 text-[10.5px] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-secondary)]"
                >
                  <Icon name="plus" size={11} /> 添加
                </button>
              </div>
              {customs.length === 0 ? (
                <p className="text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
                  例：「与主角一并穿越的女友，序列 4 半神女王」——设定直接生效，不需要先被世界发现。
                </p>
              ) : (
                <div className="space-y-2">
                  {customs.map((r, i) => (
                    <div key={i} className="rounded-lg border border-[var(--nv-border-2)] p-2">
                      <div className="flex items-center gap-2">
                        <input
                          value={r.name}
                          onChange={(e) => setCustoms((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                          placeholder="角色名"
                          aria-label={`自创角色 ${i + 1} 名字`}
                          className="input-glass min-w-0 flex-1 rounded-md px-2 py-1.5 text-[12px]"
                        />
                        <button
                          type="button"
                          onClick={() => setCustoms((prev) => prev.filter((_, j) => j !== i))}
                          aria-label={`删除自创角色 ${i + 1}`}
                          className="shrink-0 text-[var(--nv-text-muted)] hover:text-[var(--nv-danger)]"
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                      <textarea
                        value={r.description}
                        onChange={(e) => setCustoms((prev) => prev.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                        rows={2}
                        placeholder="身份 / 序列或能力 / 与主角的关系 / 开局位置"
                        aria-label={`自创角色 ${i + 1} 设定`}
                        className="input-glass mt-1.5 w-full resize-y rounded-md px-2 py-1.5 text-[12px]"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <label htmlFor="fanfic-opening" className="mb-1 mt-3 block text-[11.5px] text-[var(--nv-text-secondary)]">
              开局剧情节点
            </label>
            <input
              id="fanfic-opening"
              value={openingNode}
              onChange={(e) => setOpeningNode(e.target.value)}
              placeholder={FANFIC_DEFAULT_OPENING}
              className="input-glass w-full rounded-lg px-3 py-2 text-[12.5px]"
            />
            <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--nv-text-muted)]">
              留空 = 第一章时间线。填了就以你指定的时间与地点开场，原作脉络只作参照。
            </p>

            <label htmlFor="fanfic-direction" className="mb-1 mt-3 block text-[11.5px] text-[var(--nv-text-secondary)]">
              这次想写什么（交给 AI 的方向）
            </label>
            <textarea
              id="fanfic-direction"
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
              rows={3}
              placeholder="例如：主角带着原作记忆重来一次，先救下队长，再看塔罗会怎么变。"
              className="input-glass w-full resize-y rounded-lg px-3 py-2 text-[12.5px] leading-relaxed"
            />
          </section>
        </div>

        {/* ── ④ 进入方式 ─────────────────────────────── */}
        <section className="mt-4 overflow-hidden rounded-xl border border-[var(--nv-accent)]/25 bg-[var(--nv-surface-2)]">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--nv-text-primary)]"><span className="h-3 w-[2px] rounded-full bg-[var(--nv-accent)]/70" />④ 选一种进入方式</div>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-[var(--nv-text-tertiary)]">
                小说模式：进写作台，角色卡与世界书已落库，按脉络自己写。 游戏模式：第一视角进去扮演，世界每轮都在动。
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => void enterNovel()} disabled={entering !== null} className="gap-1.5">
                {entering === "novel" ? <Icon name="loader" size={13} className="animate-spin" /> : <Icon name="book" size={13} />}
                以小说模式开始
              </Button>
              <Button size="sm" onClick={() => void enterGame()} disabled={entering !== null} className="gap-1.5">
                {entering === "game" ? <Icon name="loader" size={13} className="animate-spin" /> : <Icon name="gamepad" size={13} />}
                以游戏模式开演
              </Button>
            </div>
          </div>
          <p className="border-t border-[var(--nv-border-2)] px-4 py-2 text-[10px] leading-relaxed text-[var(--nv-text-muted)]">
            剧情是脉络不是剧本：不去阻止，该来的那天照样来；只要你改变了成因，世界就按蝴蝶效应自然演化，不硬拽回原作。
          </p>
        </section>
      </div>
    </div>
  );
}
