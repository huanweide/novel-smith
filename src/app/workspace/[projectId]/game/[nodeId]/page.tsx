"use client";

/**
 * 游戏模式页面 —— 沉浸式互动文本冒险
 *
 * 路由：/workspace/[projectId]/game/[nodeId]
 * 与 workspace 主页面分离的独立游玩界面。
 *
 * 视觉（2026-11-27）：默认 **纸本「朱墨」**（data-game-theme="paper"），
 * 与游戏本页（/gamesaga）同一套材质；苍青/白昼/黑夜三套旧皮肤仍可从右上角手动切换。
 * 此前默认 night（紫罗兰虚空玻璃），从工作台点「游戏模式」进来是另一套观感，已作废。
 *
 * 拆分说明：类型/常量/状态逻辑已迁至 @/components/game/page/{types,constants,useGamePage}，
 * 本文件只保留加载态早返回与主 JSX 编排。
 */

import { asArray } from "@/lib/utils";
import { useState, useEffect, useCallback, useRef, useMemo, useId } from "react";
import { useParams, useRouter } from "next/navigation";
import GameCanvas from "@/components/game/GameCanvas";
import GameParticles, { type GameParticlesHandle } from "@/components/game/GameParticles";
import { CompareModeModal } from "@/components/workspace/CompareModeModal";
import GameOutlineEditor from "@/components/game/GameOutlineEditor";
import { PointerGlow } from "@/components/game/PointerGlow";
import { Icon, type IconName } from "@/components/ui/icons";
import { EmptyState, LoadingDots } from "@/components/ui/States";
import { Modal } from "@/components/ui/Modal";
import { confirmDialog, toastInfo } from "@/components/ui/toast";
import { describeStreamError, describeHttpError } from "@/lib/stream-error";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import type { GameOption, GameEntity, GameItem } from "@/core/game/types";
import { reconcileFromSummary, applyFrontendItemChanges } from "@/core/game/reconcile";
import { useGamePage } from "@/components/game/page/useGamePage";
import type { GameState, TurnRecord } from "@/components/game/page/types";
import { QUICK_ACTIONS, LEFT_TABS, RIGHT_TABS } from "@/components/game/page/constants";
import { buildIntentDeck } from "@/core/game/intent-deck";

export default function GamePage() {
  const { params, router, projectId, nodeId, state, setState, customInput, setCustomInput, turns, setTurns, rightTab, setRightTab, leftTab, setLeftTab, endingNarrative, setEndingNarrative, showOutlineEditor, setShowOutlineEditor, nodeOutline, setNodeOutline, chapterBrief, showTutorial, setShowTutorial, lorebook, setLorebook, gameCharacters, actionTarget, setActionTarget, customActions, addCustomAction, removeCustomAction, showEndConfirm, setShowEndConfirm, autoConfirmEnabled, setAutoConfirmEnabled, leftDrawerOpen, setLeftDrawerOpen, rightDrawerOpen, setRightDrawerOpen, leftDrawerRef, rightDrawerRef, leftDrawerTitleId, rightDrawerTitleId, streamRef, autoAdvance, setAutoAdvance, autoAdvanceRef, autoTimerRef, statusRef, particlesRef, discoveryIdRef, discoveries, setDiscoveries, concept, setConcept, conceptLoading, setConceptLoading, conceptError, setConceptError, gameTheme, setGameTheme, denoise, setDenoise, paused, setPaused, newItemKeys, setNewItemKeys, newItemKeysRef, trades, setTrades, tradeIdRef, audioCtxRef, backpackFilter, setBackpackFilter, playItemChime, flagNewItems, flagTrades, initGame, fireDiscoveries, handleConcept, handleStart, reconcileWithBackend, handleAction, handleStop, handleEnd, handleBack, compareState, compareBusy, handleCompareKeep, closeCompare, showStartScreen } = useGamePage();

  // 目标指定选择器开关（阿游 R-目标：行动针对角色/物品）
  const [showTargetPicker, setShowTargetPicker] = useState(false);
  // 出发前写的「你想怎么开场」：直接作为 concept 传给开局接口（会参与世界书选卡与开场）
  const [openingIdea, setOpeningIdea] = useState("");
  /**
   * 字数的口径（2026-11-27）：未开局时显示「本章已有多少字」，不是 0。
   * 真机：准备页写着「已有 53 字，从结尾接着写」，顶栏与右栏却都写 0——
   * 同一屏两个数字互相打脸，玩家会以为这一章是空的、开写会把旧正文清掉。
   */
  const shownWords = state.currentRound === 0 ? chapterBrief.existingWords : state.totalWords;
  // 自定义语义输入（跑团化：玩家自定义快捷动作 chips）
  const [showCustomActionInput, setShowCustomActionInput] = useState(false);
  const [customActionDraft, setCustomActionDraft] = useState("");

  /**
   * 六张牌（2026-11-27 从游戏本抄过来）：把"此刻能做什么"具象成能点的牌。
   *
   * 空输入框等于把创作的活派回给玩家——多数人只会写「继续」。
   *
   * 数据源按可靠度排（真机踩过：第 1 轮 entities 是空的，只剩两张兜底牌）：
   *   1. **项目角色卡**——本项目正式资产，"去找他"这类牌本来就承认他不在跟前；
   *   2. **本局实体**——AI 这几轮登记的人与地方，轮次越多越准；
   *   3. **背包**——确定在身上的东西。
   *
   * 两处**故意不给**（宁可少给不可乱给）：
   *   · **世界书不出地点牌**：地理条目的标题常是大类名（"九域三十六州地理"），
   *     拼出「去九域三十六州地理」就是假牌；地点只认 AI 真登记过的 location 实体。
   *   · **不判"谁在场"**：node 路径没有场景取证（那是游戏本的 scene.ts），
   *     硬猜会把不在场的人摆到眼前，所以人物一律按「去找他」出牌。
   */
  const intentCards = useMemo(() => {
    const items = asArray<GameItem>(state.items).slice(0, 6).map((i) => ({ name: i.name, quantity: i.quantity }));
    const ents = asArray<GameEntity>(state.entities);
    const entPlaces = ents.filter((e) => e.type === "location").map((e) => ({ name: e.name }));
    const entPeople = ents.filter((e) => e.type === "character").map((e) => ({ name: e.name }));
    const cardPeople = asArray<{ name: string }>(gameCharacters).map((c) => ({ name: c.name }));

    const dedupe = (list: Array<{ name: string }>) => {
      const seen = new Set<string>();
      return list.filter((x) => {
        if (!x.name || seen.has(x.name)) return false;
        seen.add(x.name);
        return true;
      });
    };
    return buildIntentDeck({
      items,
      places: dedupe(entPlaces).slice(0, 3),
      elsewhere: dedupe([...entPeople, ...cardPeople]).slice(0, 3),
    }, 6)
      /**
       * 去掉两张兜底牌（看四周 / 歇一口气）：这个页面本来就有「观察 / 休息」快捷动作，
       * 兜底牌和它们说的是同一件事，摆两遍只是占地方。
       * （在只有牌、没有动作行的场景里，兜底仍然必要——所以是这里过滤，不是删牌库那两条。）
       */
      .filter((c) => c.id !== "self:look" && c.id !== "self:rest");
  }, [state.items, state.entities, gameCharacters]);

  // ── 加载状态 ────────────────────────────────────────────
  if (state.status === "loading") {
    return (
      <div className="flex h-screen items-center justify-center bg-[var(--nv-void)]">
        <div className="surface-floating flex flex-col items-center gap-4 rounded-2xl px-12 py-14">
          <Icon name="gamepad" size={42} className="animate-pulse text-[var(--nv-creative)]" />
          <p className="text-lg text-[var(--nv-text-secondary)]">正在初始化游戏模式...</p>
          <LoadingDots label="接入故事引擎" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-game-theme={gameTheme}
      className="game-root flex h-screen flex-col overflow-hidden font-sans text-[var(--nv-text-secondary)] animate-in fade-in"
    >
      <GameParticles ref={particlesRef} theme={gameTheme} denoise={denoise} paused={paused} />

      {/* 顶部进度条：开场 / 每轮生成 / 导出时显示（v0.46.78） */}
      {(state.status === "generating" || state.status === "ending") && (
        <div className="fixed left-0 right-0 top-0 z-[60] h-1 bg-[var(--nv-surface-2)]">
          <div className="nf-progress-indeterminate h-full w-1/3 rounded-r bg-gradient-to-r from-[var(--nv-creative)] to-[var(--nv-accent)]" />
        </div>
      )}

      {/* 导出覆盖层：收束并写入正文时（v0.46.78） */}
      {state.status === "ending" && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--nv-void)]/70 backdrop-blur-sm">
          <div className="surface-floating flex flex-col items-center gap-4 rounded-2xl px-12 py-14">
            <Icon name="loader" size={36} className="animate-spin text-[var(--nv-creative)]" />
            <p className="text-base text-[var(--nv-text-secondary)]">正在收束并导出本章正文…</p>
            <div className="h-1 w-48 overflow-hidden rounded bg-[var(--nv-surface-2)]">
              <div className="nf-progress-indeterminate h-full w-1/3 rounded bg-[var(--nv-creative)]" />
            </div>
          </div>
        </div>
      )}

      {/* 检测发现提示层（v0.46.78） */}
      {discoveries.length > 0 && (
        <div className="pointer-events-none fixed left-1/2 top-20 z-40 flex -translate-x-1/2 flex-col items-center gap-2">
          {discoveries.map((d) => (
            <div
              key={d.id}
              className="nf-discovery-pill flex items-center gap-1.5 rounded-full border bg-[var(--nv-surface-1)]/90 px-3 py-1 text-xs font-medium shadow-lg backdrop-blur-sm"
              style={{ borderColor: d.color, color: d.color }}
            >
              <Icon name="sparkles" size={12} />
              发现：{d.label}
            </div>
          ))}
        </div>
      )}
      {/* 交易/买卖检测提示（C 任务） */}
      {trades.length > 0 && (
        <div className="pointer-events-none fixed left-1/2 top-32 z-40 flex -translate-x-1/2 flex-col items-center gap-2">
          {trades.map((t) => (
            <div
              key={t.id}
              className="trade-pill flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium shadow-lg"
            >
              <Icon name="coins" size={12} />
              {t.label}
            </div>
          ))}
        </div>
      )}

      {/* ═══ 玩法说明（原「首次进入自动弹窗」；2026-11-27 起改为准备页里手动打开） ═══ */}
      {showTutorial && (
        <Modal
          open
          onClose={() => setShowTutorial(false)}
          bare
          panelClassName="max-w-lg"
          labelledBy="game-tutorial-title"
        >
          <div className="p-6">
            <div className="mb-3 flex items-center gap-2">
              <Icon name="gamepad" size={22} className="text-[var(--nv-creative)]" />
              <h2 id="game-tutorial-title" className="text-lg font-bold text-[var(--nv-text-primary)]">玩着写 · 怎么玩</h2>
            </div>
            <div className="space-y-3 text-sm leading-relaxed text-[var(--nv-text-secondary)]">
              <p>
                这一程就是这一章：AI 每轮写一段，你给下一步，剧情随之推进——边玩边把正文写出来。
              </p>
              <div className="border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">四步：</p>
                <p className="text-xs">① 在「出发前」写一句开场意图（可留空）→ 点「开写」 ② 读开场，点编号选项或自己写行动 ③ 每轮推进，物品、关系、见闻自动上屏 ④ 「结束并导出」把整程收尾成本章正文</p>
              </div>
              <div className="border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">与你的小说不冲突：</p>
                <p className="text-xs">本章已有正文会<span className="text-[var(--nv-success)]">带入游戏</span>并从结尾续接，不推翻已写情节；世界观、角色卡、章纲全部生效，与工作区设定同一份。</p>
              </div>
              <p className="text-xs text-[var(--nv-text-tertiary)]">提示：右栏可随时看背包 / 世界观 / 角色；手滑写了不如意的一轮，可以「回退」。</p>
            </div>
            <button
              onClick={() => setShowTutorial(false)}
              className="mt-5 w-full btn-primary py-2.5 text-sm font-medium"
            >
              知道了
            </button>
          </div>
        </Modal>
      )}

      {/* ═══ 顶栏 ═══ */}
      <header className="relative z-10 flex items-center justify-between border-b border-[var(--nv-border-2)] bg-[var(--nv-abyss)]/80 px-6 py-3 backdrop-blur-sm" inert={leftDrawerOpen || rightDrawerOpen}>
        <div className="flex items-center gap-4">
          <button
            onClick={handleBack}
            title="返回工作区"
            aria-label="返回工作区"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--nv-text-tertiary)] transition-colors hover:bg-[var(--nv-surface-2)] hover:text-[var(--nv-text-primary)]"
          >
            <Icon name="arrowLeft" size={18} />
          </button>
          <div>
            <h1 className="flex items-center gap-2 text-base font-semibold text-[var(--nv-text-primary)]">
              <Icon name="gamepad" size={18} className="nv-text-glow text-[var(--nv-creative)]" />
              玩着写 — {state.bookName}
            </h1>
            <p className="text-xs text-[var(--nv-text-tertiary)]">
              {/* 第 0 轮写实（原来显示「第?轮」）：未开局就说未开局，别摆一个问号 */}
              {state.currentRound > 0 ? `第${state.currentRound}轮` : "未开局"} · {state.chapterTitle}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-sm text-[var(--nv-text-tertiary)]">
          <button
            onClick={() => setShowOutlineEditor(!showOutlineEditor)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all ${
              showOutlineEditor
                ? "border-[var(--nv-info)]/50 bg-[var(--nv-info-soft)] text-[var(--nv-info)]"
                : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
            }`}
          >
            <Icon name="clipboard" size={14} /> 章纲
          </button>
          <span className="hidden sm:inline">{state.currentRound > 0 ? `轮次 ${state.currentRound}` : "未开局"}</span>
          <span className="hidden sm:inline">
            {state.currentRound === 0 ? `已有 ${chapterBrief.existingWords} 字` : `本程 ${shownWords} 字`}
          </span>
          {state.status === "playing" && (
            <button
              onClick={() => setShowEndConfirm(true)}
              className="nv-glow-strong btn-creative rounded-lg px-4 py-1.5 text-sm font-medium text-[var(--nv-text-primary)]"
            >
              结束并导出
            </button>
          )}
          {/* 游戏模式视觉：纸本「朱墨」默认（2026-11-27），另留三套旧皮肤手动切换 */}
          <div className="hidden items-center gap-1.5 md:flex">
            <div className="flex items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-0.5">
              {([
                { k: "paper", icon: "scroll", label: "纸本" },
                { k: "twilight", icon: "cloud", label: "苍青" },
                { k: "day", icon: "sun", label: "白昼" },
                { k: "night", icon: "moon", label: "黑夜" },
              ] as const).map(({ k, icon, label }) => (
                <button
                  key={k}
                  onClick={() => { setGameTheme(k); try { localStorage.setItem("nf-game-theme-v2", k); } catch { /* ignore */ } }}
                  title={`${label}模式`}
                  aria-label={`${label}模式`}
                  className={`flex h-7 w-7 items-center justify-center rounded-md transition-all ${
                    gameTheme === k
                      ? "bg-[var(--nv-creative)] text-[var(--nv-text-primary)]"
                      : "text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                  }`}
                >
                  <Icon name={icon} size={14} />
                </button>
              ))}
            </div>
            <button
              onClick={() => { const n = !denoise; setDenoise(n); try { localStorage.setItem("nf-game-denoise", n ? "1" : "0"); } catch { /* ignore */ } }}
              title={denoise ? "降噪：已开启（粒子已压缩）" : "降噪：关闭"}
              aria-label="降噪开关"
              className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-all ${
                denoise ? "border-[var(--nv-creative)] text-[var(--nv-creative)]" : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
              }`}
            >
              <Icon name="sliders" size={14} />
            </button>
            <button
              onClick={() => { const n = !paused; setPaused(n); try { localStorage.setItem("nf-game-paused", n ? "1" : "0"); } catch { /* ignore */ } }}
              title={paused ? "粒子已停动（点击恢复）" : "停动粒子（点击冻结）"}
              aria-label="停动开关"
              className={`flex h-7 w-7 items-center justify-center rounded-lg border transition-all ${
                paused ? "border-[var(--nv-creative)] text-[var(--nv-creative)]" : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
              }`}
            >
              <Icon name={paused ? "play" : "pause"} size={14} />
            </button>
          </div>
          {/* 窄屏：抽屉切换 */}
          <button
            onClick={() => setLeftDrawerOpen(o => !o)}
            className="lg:hidden flex items-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] px-3 py-1.5 text-xs text-[var(--nv-text-tertiary)] transition-all hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)] active:scale-95"
            title="切换左栏（窄屏）"
            aria-label="切换左栏（窄屏）"
          >
            <Icon name="sliders" size={13} />
          </button>
          <button
            onClick={() => setRightDrawerOpen(o => !o)}
            className="lg:hidden flex items-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] px-3 py-1.5 text-xs text-[var(--nv-text-tertiary)] transition-all hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)] active:scale-95"
            title="切换右栏（窄屏）"
            aria-label="切换右栏（窄屏）"
          >
            <Icon name="grid" size={13} />
          </button>
        </div>
      </header>

      {/* ═══ 主体三栏 ═══ */}
      <div className="relative z-10 flex flex-1 overflow-hidden">
        {/* 左侧栏 */}
        <aside
          ref={leftDrawerRef}
          tabIndex={-1}
          role={leftDrawerOpen ? "dialog" : undefined}
          aria-modal={leftDrawerOpen ? "true" : undefined}
          aria-labelledby={leftDrawerOpen ? leftDrawerTitleId : undefined}
          className={`flex w-52 shrink-0 flex-col border-r border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] fixed inset-y-0 left-0 z-40 max-w-[85vw] h-full transition-transform duration-200 ${leftDrawerOpen ? "translate-x-0" : "-translate-x-full"} lg:static lg:z-auto lg:h-auto lg:shrink-0 lg:w-52 lg:translate-x-0 lg:transition-none`}
        >
          <h2 id={leftDrawerTitleId} className="sr-only">游戏侧栏</h2>
          <div className="flex border-b border-[var(--nv-border-2)]">
            {LEFT_TABS.map(({ key, label, icon }) => (
              <button
                key={key}
                onClick={() => setLeftTab(key)}
                className={`flex flex-1 items-center justify-center gap-1 py-2.5 text-xs font-medium transition-colors ${
                  leftTab === key
                    ? "border-b-2 border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                    : "border-b-2 border-transparent text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                }`}
              >
                <Icon name={icon} size={13} /> {label}
              </button>
            ))}
          </div>
          <div className="custom-scrollbar flex-1 overflow-y-auto p-3 text-xs">
            {leftTab === "plot" && (
              <div>
                <p className="mb-2 font-medium text-[var(--nv-text-primary)]">情节进度</p>
                <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-[var(--nv-surface-2)]">
                  <div
                    className="h-full rounded-full bg-[var(--nv-creative)] transition-all duration-700"
                    style={{ width: `${state.plotProgress}%` }}
                  />
                </div>
                <p className="text-right text-[var(--nv-creative)]">{state.plotProgress}%</p>
                {turns.length === 0 && (
                  <p className="mt-4 leading-relaxed text-[var(--nv-text-muted)]">开局后，这里按轮次记下你走过的每一步</p>
                )}
                {turns.map((t) => (
                  <div key={t.round} className="mt-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1.5">
                    <p className="text-[var(--nv-creative)]">第{t.round}轮</p>
                    <p className="mt-0.5 line-clamp-2 text-[var(--nv-text-tertiary)]">{t.playerAction}</p>
                  </div>
                ))}
              </div>
            )}
            {leftTab === "characters" && (
              <div>
                <p className="mb-2 font-medium text-[var(--nv-text-primary)]">本章角色</p>
                {state.entities.filter((e) => e.type === "角色").length === 0 && (
                  <p className="italic text-[var(--nv-text-muted)]">暂无角色数据</p>
                )}
                {state.entities
                  .filter((e) => e.type === "角色")
                  .map((e) => (
                    <div
                      key={e.name}
                      className="mt-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1.5"
                    >
                      <p className="flex items-center gap-1.5 text-[var(--nv-text-primary)]">
                        <Icon name="user" size={12} className="text-[var(--nv-text-tertiary)]" />
                        {e.name}
                      </p>
                      <p className="mt-0.5 text-[var(--nv-text-muted)]">{e.description}</p>
                    </div>
                  ))}
              </div>
            )}
            {leftTab === "factions" && (
              <div>
                <p className="mb-2 font-medium text-[var(--nv-text-primary)]">涉及势力</p>
                {state.entities.filter((e) => e.type === "势力").length === 0 && (
                  <p className="italic text-[var(--nv-text-muted)]">暂无势力数据</p>
                )}
                {state.entities
                  .filter((e) => e.type === "势力")
                  .map((e) => (
                    <div
                      key={e.name}
                      className="mt-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1.5"
                    >
                      <p className="flex items-center gap-1.5 text-[var(--nv-text-primary)]">
                        <Icon name="building" size={12} className="text-[var(--nv-text-tertiary)]" />
                        {e.name}
                      </p>
                    </div>
                  ))}
              </div>
            )}
          </div>
          {/* 左侧底部控制 */}
          <div className="space-y-2 border-t border-[var(--nv-border-2)] p-3">
            <button
              onClick={async () => {
                // 回退：先确认再动手——撤回会连带删掉本轮正文/物品/实体，误点即丢内容
                if (turns.length <= 1) return;
                const lastRound = turns[turns.length - 1].round;
                const ok = await confirmDialog({
                  title: `撤回第 ${lastRound} 轮？`,
                  description:
                    "这一轮的正文、物品变动与实体都会一并删除，回退后可以换一个行动重来。",
                  confirmText: "撤回本轮",
                  cancelText: "保留",
                  danger: true,
                });
                if (!ok) return;

                const sid = state.sessionId;
                const newTurns = turns.slice(0, -1);
                setTurns(newTurns);
                // 后端没摘要/请求失败时的兜底：按前端剩余轮次重建，保证不崩
                const fallbackToLocal = () => {
                  const newNarrative = newTurns.map((t) => t.narrative).join("\n\n");
                  setState((s) => ({
                    ...s,
                    narrative: newNarrative,
                    currentRound: newTurns.length,
                    options: [],
                  }));
                  toastInfo(`已回退到第 ${newTurns.length} 轮，换个行动重来`);
                };

                if (!sid) {
                  fallbackToLocal();
                  return;
                }
                try {
                  const res = await fetch(`/api/game/state?sessionId=${encodeURIComponent(sid)}&round=${lastRound}`, { method: "DELETE" });
                  const data = await res.json().catch(() => null);
                  // P1：优先用后端 rollback 后的权威摘要整体覆盖前端态，避免错位（字数虚高/背包残留）
                  if (data?.ok && data?.summary) {
                    const sm = data.summary;
                    setState((s) => ({
                      ...s,
                      currentRound: sm.currentRound,
                      totalWords: sm.totalWords,
                      plotProgress: sm.plotProgress,
                      items: sm.items || [],
                      entities: sm.entities || [],
                      narrative: sm.narrative || newTurns.map((t) => t.narrative).join("\n\n"),
                      options: sm.options || [],
                    }));
                    toastInfo(`已回退到第 ${sm.currentRound} 轮，换个行动重来`);
                  } else {
                    fallbackToLocal();
                  }
                } catch {
                  // 后端回退失败不阻断前端回退，但导出前建议刷新对账
                  fallbackToLocal();
                }
              }}
              disabled={turns.length <= 1}
              className="w-full rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] py-1.5 text-xs font-medium text-[var(--nv-text-secondary)] transition-all hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)] active:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
            >
              回退
            </button>
            <button
              onClick={() => {
                const next = !autoAdvance;
                setAutoAdvance(next);
                autoAdvanceRef.current = next;
                if (!next && autoTimerRef.current) clearTimeout(autoTimerRef.current);
              }}
              disabled={state.status !== "playing"}
              className={`w-full rounded-lg border py-1.5 text-xs font-medium transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-30 ${
                autoAdvance
                  ? "border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                  : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
              }`}
              title="开启后每轮结束自动推进剧情；点停止生成即暂停"
            >
              {autoAdvance ? "● 自动推进中" : "自动推进"}
            </button>
          </div>
        </aside>

        {/* 主画布 */}
        <main className="flex flex-1 flex-col overflow-hidden" inert={leftDrawerOpen || rightDrawerOpen}>
                    {showStartScreen ? (
            /* 出发前（2026-11-27）：从工作台点「玩着写」进来，先交代这一程接的是什么，
               再让玩家写一句开场意图。原先是空壳卡片（只有一个图标和「开写」），
               点进来不知道接的哪一章、会不会覆盖已有正文、这一程会带谁。 */
            <div className="custom-scrollbar flex flex-1 justify-center overflow-y-auto px-6 py-10">
              <div className="w-full max-w-2xl">
                <p className="text-[11px] font-medium tracking-[0.22em] text-[var(--nv-text-muted)]">
                  出发前
                </p>
                <h2 className="mt-2 text-[26px] font-semibold leading-snug text-[var(--nv-text-primary)] [font-family:var(--nv-prose-font)]">
                  {state.chapterTitle}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--nv-text-secondary)]">
                  这一程不是另写一篇——它就是这一章。你走一步，AI 写一段；点「结束并导出」，整程自动收尾成正文。
                </p>

                <div className="mt-6 grid gap-px border border-[var(--nv-border-2)] bg-[var(--nv-border-2)] sm:grid-cols-2">
                  <section className="bg-[var(--nv-abyss)] p-4">
                    <h3 className="mb-2.5 text-[13px] font-semibold text-[var(--nv-text-primary)]">这一章的底子</h3>
                    <dl className="space-y-2 text-[13px] leading-relaxed text-[var(--nv-text-secondary)]">
                      <div className="flex gap-2">
                        <dt className="w-8 shrink-0 text-[var(--nv-text-muted)]">正文</dt>
                        <dd>
                          {chapterBrief.existingWords > 0
                            ? `已有 ${chapterBrief.existingWords} 字，从结尾接着写`
                            : "还是空的，这一程就是开头"}
                        </dd>
                      </div>
                      {nodeOutline && (
                        <div className="flex gap-2">
                          <dt className="w-8 shrink-0 text-[var(--nv-text-muted)]">章纲</dt>
                          <dd className="line-clamp-2">{nodeOutline.replace(/\s+/g, " ").slice(0, 72)}</dd>
                        </div>
                      )}
                      <div className="flex gap-2">
                        <dt className="w-8 shrink-0 text-[var(--nv-text-muted)]">人物</dt>
                        <dd>
                          {chapterBrief.cast.length > 0
                            ? `${chapterBrief.cast.map((c) => c.name).join("、")}（按正文是否出现登场）`
                            : "项目里还没有角色卡，AI 会按章纲造人"}
                        </dd>
                      </div>
                      <div className="flex gap-2">
                        <dt className="w-8 shrink-0 text-[var(--nv-text-muted)]">设定</dt>
                        <dd>
                          {chapterBrief.loreTotal > 0
                            ? `${chapterBrief.loreTotal} 条世界设定${chapterBrief.geoTotal > 0 ? `，其中地点 ${chapterBrief.geoTotal} 处` : ""}`
                            : "还没有世界书条目"}
                        </dd>
                      </div>
                    </dl>
                  </section>

                  <section className="bg-[var(--nv-abyss)] p-4">
                    <h3 className="mb-2.5 text-[13px] font-semibold text-[var(--nv-text-primary)]">这一程怎么玩</h3>
                    <ol className="space-y-2 text-[13px] leading-relaxed text-[var(--nv-text-secondary)]">
                      <li className="flex gap-2">
                        <span className="shrink-0 font-mono text-[var(--nv-creative)]">一</span>
                        点编号选项，或自己写一句行动
                      </li>
                      <li className="flex gap-2">
                        <span className="shrink-0 font-mono text-[var(--nv-creative)]">二</span>
                        递帖、送礼、探秘境、占据点都在右栏
                      </li>
                      <li className="flex gap-2">
                        <span className="shrink-0 font-mono text-[var(--nv-creative)]">三</span>
                        手滑就「回退」上一轮，会先问一次
                      </li>
                    </ol>
                    <button
                      onClick={() => setShowTutorial(true)}
                      className="mt-3 flex items-center gap-1 text-[12px] text-[var(--nv-text-tertiary)] underline-offset-2 hover:text-[var(--nv-creative)] hover:underline"
                    >
                      <Icon name="info" size={12} /> 详细玩法
                    </button>
                  </section>
                </div>

                <div className="mt-6">
                  <label htmlFor="opening-idea" className="text-[13px] font-medium text-[var(--nv-text-primary)]">
                    你想怎么开场
                    <span className="ml-2 font-normal text-[var(--nv-text-muted)]">可留空</span>
                  </label>
                  <textarea
                    id="opening-idea"
                    value={openingIdea}
                    onChange={(e) => setOpeningIdea(e.target.value)}
                    rows={3}
                    maxLength={200}
                    placeholder="例如：从打烊后在后厨翻出半截带血的袖子写起。留空就按章纲和已有正文自己开。"
                    className="input-glass mt-2 w-full resize-none px-3 py-2.5 text-[14px] leading-relaxed text-[var(--nv-text-primary)] placeholder:text-[var(--nv-text-muted)]"
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-[11px] text-[var(--nv-text-muted)]">
                      写一句会改变开场取哪几条世界设定
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleConcept}
                        disabled={conceptLoading}
                        className="flex items-center gap-1.5 border border-[var(--nv-border-2)] px-4 py-2 text-[13px] font-medium text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Icon name="lightbulb" size={14} />
                        {conceptLoading ? "构思中…" : concept ? "换一个" : "让 AI 想一个"}
                      </button>
                      <button
                        onClick={() => handleStart(openingIdea.trim() || undefined)}
                        className="btn-creative px-8 py-2 text-[15px] font-medium"
                      >
                        开写
                      </button>
                    </div>
                  </div>
                </div>

                {concept && (
                  <div className="mt-5 border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-4">
                    <p className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-[var(--nv-text-primary)]">
                      <Icon name="sparkles" size={12} className="text-[var(--nv-creative)]" /> AI 想好的开场
                    </p>
                    <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--nv-text-secondary)]">{concept}</p>
                    <div className="mt-3 flex gap-2">
                      <button
                        onClick={() => handleStart(concept)}
                        className="btn-creative px-4 py-1.5 text-xs font-medium"
                      >
                        用这段开场
                      </button>
                      <button
                        onClick={() => setConcept(null)}
                        className="border border-[var(--nv-border-2)] px-4 py-1.5 text-xs font-medium text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)]"
                      >
                        不要这段
                      </button>
                    </div>
                  </div>
                )}
                {conceptError && (
                  <p className="mt-3 text-sm text-[var(--nv-danger)]">{conceptError}</p>
                )}
                {state.status === "ended" && (
                  <div className="mt-5 border-t border-[var(--nv-border-2)] pt-4">
                    <p className="mb-2 text-[12px] text-[var(--nv-text-muted)]">这一程已收尾，正文已写进本章。</p>
                    <button
                      onClick={handleBack}
                      className="border border-[var(--nv-border-3)] px-6 py-2 text-sm font-medium text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)]"
                    >
                      返回工作区查看正文
                    </button>
                  </div>
                )}
                {state.error && (
                  <p className="mt-4 text-sm text-[var(--nv-danger)]">{state.error}</p>
                )}
              </div>
            </div>
          ) : (
            /* 游戏进行中 */
            <>
              <div className="custom-scrollbar flex-1 overflow-y-auto p-6">
                <GameCanvas
                  turns={turns}
                  lastNarrative={state.lastNarrative}
                  isStreaming={state.status === "generating"}
                  entities={state.entities}
                  items={state.items}
                />
              </div>

              {/* 选项区 */}
              {state.options.length > 0 && state.status === "playing" && (
                <div className="px-6 pb-3">
                {/* 第一轮给一句「怎么动手」：准备页写过一次，但很多人直接点开写，
                    进来面对四个选项 + 六张牌 + 输入框容易愣住。只在这一轮出现。 */}
                {state.currentRound === 1 && (
                  <p className="mx-auto mb-2 max-w-[42rem] text-[11px] text-[var(--nv-text-muted)]">
                    点一个选项，或在下面直接写你想做的事——两种都算你的行动。
                  </p>
                )}
                <div className="mx-auto grid max-w-[42rem] grid-cols-2 gap-3">
                  {state.options.map((opt) => (
                    <PointerGlow key={opt.index} className="rounded-xl">
                      <button
                        key={opt.index}
                        onClick={() =>
                          handleAction("option", `选择：${opt.text}`, opt.index, actionTarget || undefined)
                        }
                        className="group flex h-full w-full items-start gap-2.5 rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-3 text-left text-sm text-[var(--nv-text-secondary)] transition-all hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] active:scale-[0.98]"
                      >
                        {/* 汉字序号（纸本定稿：编号是"一、二、三"，不是"1."）——等宽栈在宋体旁太机械 */}
                        <span className="shrink-0 text-[var(--nv-creative)] [font-family:var(--zm-kai,var(--nv-prose-font))]">
                          {["一", "二", "三", "四", "五", "六"][opt.index - 1] ?? opt.index}
                        </span>
                        <span>{opt.text}</span>
                      </button>
                    </PointerGlow>
                  ))}
                </div>
                </div>
              )}
            </>
          )}
        </main>

        {/* 右侧信息面板 */}
        <aside
          ref={rightDrawerRef}
          tabIndex={-1}
          role={rightDrawerOpen ? "dialog" : undefined}
          aria-modal={rightDrawerOpen ? "true" : undefined}
          aria-labelledby={rightDrawerOpen ? rightDrawerTitleId : undefined}
          className={`flex w-64 shrink-0 flex-col border-l border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] fixed inset-y-0 right-0 z-40 max-w-[85vw] h-full transition-transform duration-200 ${rightDrawerOpen ? "translate-x-0" : "translate-x-full"} lg:static lg:z-auto lg:h-auto lg:shrink-0 lg:w-64 lg:translate-x-0 lg:transition-none`}
        >
          <h2 id={rightDrawerTitleId} className="sr-only">游戏信息面板</h2>
          <div className="flex border-b border-[var(--nv-border-2)]">
            {RIGHT_TABS.map(({ key, label, icon }) => (
              <button
                key={key}
                onClick={() => setRightTab(key)}
                className={`flex flex-1 items-center justify-center gap-1 py-2.5 text-xs font-medium transition-colors ${
                  rightTab === key
                    ? "border-b-2 border-[var(--nv-creative)] bg-[var(--nv-creative-soft)] text-[var(--nv-creative)]"
                    : "border-b-2 border-transparent text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                }`}
              >
                <Icon name={icon} size={13} /> {key === "text" ? "概览" : label}
              </button>
            ))}
          </div>
          <div className="custom-scrollbar flex-1 overflow-y-auto p-3 text-xs">
            {rightTab === "text" && (
              /* 概览（2026-11-27）：这里原来把正文整篇又贴了一遍——主画布就在左边，
                 右栏重复一份只挤掉真正该在这儿的「报数」。改成只报数，不重复正文。 */
              <div>
                <p className="mb-2.5 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                  <Icon name="clipboard" size={14} className="text-[var(--nv-creative)]" /> 这一程
                </p>
                <div className="mb-1.5 h-1.5 w-full overflow-hidden bg-[var(--nv-surface-2)]">
                  <div
                    className="h-full bg-[var(--nv-creative)] transition-all duration-700"
                    style={{ width: `${Math.min(100, (shownWords / 3000) * 100)}%` }}
                  />
                </div>
                <p className="mb-3 text-right text-[10px] text-[var(--nv-text-muted)]">
                  {Math.min(100, Math.round((shownWords / 3000) * 100))}% · 目标 3000
                </p>
                <dl className="space-y-1.5 text-[11px] leading-relaxed text-[var(--nv-text-secondary)]">
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--nv-text-muted)]">轮次</dt>
                    <dd>{state.currentRound || "未开局"}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--nv-text-muted)]">本程字数</dt>
                    <dd>{state.currentRound === 0 ? 0 : state.totalWords}</dd>
                  </div>
                  {chapterBrief.existingWords > 0 && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-[var(--nv-text-muted)]">本章已有</dt>
                      <dd>{chapterBrief.existingWords} 字</dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--nv-text-muted)]">背包</dt>
                    <dd>{asArray<GameItem>(state.items).length} 件</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[var(--nv-text-muted)]">登场</dt>
                    <dd>{asArray<GameEntity>(state.entities).length} 条</dd>
                  </div>
                </dl>
                {chapterBrief.existingTail && state.currentRound === 0 && (
                  <div className="mt-4 border-t border-[var(--nv-border-2)] pt-3">
                    <p className="mb-1.5 text-[10px] tracking-wider text-[var(--nv-text-muted)]">本章已有正文 · 末尾</p>
                    <div className="whitespace-pre-wrap border-l-2 border-[var(--nv-border-2)] pl-2 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                      {chapterBrief.existingTail}
                    </div>
                    <p className="mt-2 text-[10px] text-[var(--nv-text-muted)]">这一程从这段之后接着写</p>
                  </div>
                )}
              </div>
            )}
            {rightTab === "backpack" && (
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                    <Icon name="backpack" size={14} className="text-[var(--nv-creative)]" /> 当前背包
                  </p>
                  {/* 全部物品 / 角色物品 两类切换（C 任务） */}
                  <div className="flex items-center gap-0.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-0.5">
                    {([
                      { k: "all", label: "全部" },
                      { k: "char", label: "角色物品" },
                    ] as const).map(({ k, label }) => (
                      <button
                        key={k}
                        onClick={() => setBackpackFilter(k)}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium transition-all ${
                          backpackFilter === k
                            ? "bg-[var(--nv-creative)] text-[var(--nv-text-primary)]"
                            : "text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {(() => {
                  const visibleItems =
                    backpackFilter === "char"
                      ? state.items.filter((i) => i.owner && i.owner !== "主角")
                      : state.items;
                  // 新获得物品高亮 + 「新」徽章（滑入背包时显现）
                  const itemCls = (i: GameItem) =>
                    newItemKeys.has(`${i.name}|${i.owner || "主角"}`) ? "item-detected relative" : "";
                  return visibleItems.length === 0 ? (
                    <p className="italic text-[var(--nv-text-muted)]">
                      {backpackFilter === "char" ? "暂无归属角色的物品" : "背包空空如也，在冒险中获取物品吧"}
                    </p>
                  ) : (
                  <div className="space-y-2">
                    {(() => {
                      const consumables = visibleItems.filter(
                        (i) => i.category === "consumable" || i.category === "other"
                      );
                      // FIX：装备/任务/货币同样只在过滤后的 visibleItems 内取（原先用全量 state.items，
                      // 「角色物品」tab 下这三组会漏出未归属物品）
                      const equipment = visibleItems.filter(
                        (i) => i.category === "equipment"
                      );
                      const questItems = visibleItems.filter(
                        (i) => i.category === "quest"
                      );
                      const currency = visibleItems.filter(
                        (i) => i.category === "currency"
                      );
                      // 道具刻印行动（跑团化）：背包物品一键作为「使用物品」行动发送
                      const useItem = (i: GameItem, verb: "使用" | "装备") =>
                        handleAction("use_item", `${verb}：${i.name}`, undefined, actionTarget || undefined, i.name);
                      return (
                        <>
                          {consumables.length > 0 && (
                            <>
                              <p className="mt-1 text-[10px] uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                                【消耗品】
                              </p>
                              {consumables.map((i, idx) => (
                                <div
                                  key={idx}
                                  className={`group flex items-center justify-between gap-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1 ${itemCls(i)}`}
                                >
                                  <div className="min-w-0">
                                    <span className="text-[var(--nv-text-primary)]">{i.name}</span>
                                    <span className="ml-2 text-[var(--nv-creative)]">
                                      ×{i.quantity}
                                    </span>
                                    <p className="mt-0.5 text-[10px] text-[var(--nv-text-muted)]">
                                      {i.source}{i.owner ? ` · 归属：${i.owner}` : ""}
                                    </p>
                                  </div>
                                  <button
                                    onClick={() => useItem(i, "使用")}
                                    disabled={state.status !== "playing"}
                                    title={`作为行动使用「${i.name}」`}
                                    className="shrink-0 rounded-md border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[10px] text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    使用
                                  </button>
                                </div>
                              ))}
                            </>
                          )}
                          {equipment.length > 0 && (
                            <>
                              <p className="mt-3 text-[10px] uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                                【装备】
                              </p>
                              {equipment.map((i, idx) => (
                                <div
                                  key={idx}
                                  className={`group flex items-center justify-between gap-2 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1 ${itemCls(i)}`}
                                >
                                  <div className="min-w-0">
                                    <span className="text-[var(--nv-text-primary)]">{i.name}</span>
                                    <span className="ml-2 text-[var(--nv-success)]">
                                      ×{i.quantity}
                                    </span>
                                    {i.owner && (
                                      <p className="mt-0.5 text-[10px] text-[var(--nv-text-muted)]">归属：{i.owner}</p>
                                    )}
                                  </div>
                                  <button
                                    onClick={() => useItem(i, "装备")}
                                    disabled={state.status !== "playing"}
                                    title={`作为行动装备「${i.name}」`}
                                    className="shrink-0 rounded-md border border-[var(--nv-border-2)] px-1.5 py-0.5 text-[10px] text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    {i.equipped ? "已装备" : "装备"}
                                  </button>
                                </div>
                              ))}
                            </>
                          )}
                          {questItems.length > 0 && (
                            <>
                              <p className="mt-3 text-[10px] uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                                【任务道具】
                              </p>
                              {questItems.map((i, idx) => (
                                <div
                                  key={idx}
                                  className={`rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1 ${itemCls(i)}`}
                                >
                                  <span className="text-[var(--nv-warning)]">{i.name}</span>
                                  {i.owner && (
                                    <p className="mt-0.5 text-[10px] text-[var(--nv-text-muted)]">归属：{i.owner}</p>
                                  )}
                                </div>
                              ))}
                            </>
                          )}
                          {currency.length > 0 && (
                            <>
                              <p className="mt-3 text-[10px] uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                                【货币】
                              </p>
                              {currency.map((i, idx) => (
                                <div
                                  key={idx}
                                  className={`rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1 ${itemCls(i)}`}
                                >
                                  <span className="text-accent-label">{i.name}</span>
                                  <span className="ml-2 text-accent-label">
                                    ×{i.quantity}
                                  </span>
                                  {i.owner && (
                                    <p className="mt-0.5 text-[10px] text-[var(--nv-text-muted)]">归属：{i.owner}</p>
                                  )}
                                </div>
                              ))}
                            </>
                          )}
                        </>
                      );
                    })()}
                  </div>
                ); })()}
              </div>
            )}
            {rightTab === "world" && (
              <div>
                <p className="mb-3 flex items-center gap-1.5 font-medium text-[var(--nv-text-primary)]">
                  <Icon name="globe" size={14} className="text-[var(--nv-creative)]" /> 世界设定
                </p>
                {lorebook.length === 0 && !nodeOutline ? (
                  <EmptyState
                    icon="globe"
                    title="还没有世界设定"
                    description="在 workspace 的世界书与章节大纲中添加设定，将在此实时呈现"
                  />
                ) : (
                  <div className="space-y-3">
                    {nodeOutline && (
                      <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-3">
                        <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                          <Icon name="book" size={12} /> 本章大纲
                        </p>
                        <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--nv-text-secondary)]">
                          {nodeOutline}
                        </p>
                      </div>
                    )}
                    {lorebook.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--nv-text-tertiary)]">
                          世界书 ({lorebook.length})
                        </p>
                        {lorebook.map((e) => (
                          <div
                            key={e.id}
                            className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] p-3 transition-colors hover:border-[var(--nv-creative-soft)]"
                          >
                            <p className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--nv-text-primary)]">
                              <span className="truncate">{e.title}</span>
                              {e.category && e.category !== "custom" && (
                                <span className="shrink-0 rounded-full bg-[var(--nv-creative-soft)] px-2 py-0.5 text-[10px] text-[var(--nv-creative)]">
                                  {e.category}
                                </span>
                              )}
                            </p>
                            <p className="mt-1.5 line-clamp-4 text-[11px] leading-relaxed text-[var(--nv-text-tertiary)]">
                              {e.content}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* 右侧底部：原来这里再放一个「结束并导出」，与顶栏同一个动作重复，
              且比顶栏更醒目（朱色整条），一屏两个同名主按钮反而让人犹豫。
              动作收归顶栏，右栏这条留给「这一程的进度」一句话。 */}
          <div className="border-t border-[var(--nv-border-2)] px-3 py-2 text-[11px] text-[var(--nv-text-muted)]">
            第 {state.currentRound} 轮 · 共 {shownWords} 字
          </div>
        </aside>
        {/* 窄屏抽屉遮罩 */}
        {(leftDrawerOpen || rightDrawerOpen) && (
          <div aria-hidden="true" className="fixed inset-0 z-30 bg-[var(--nv-veil)] lg:hidden" onClick={() => { setLeftDrawerOpen(false); setRightDrawerOpen(false); }} />
        )}
      </div>

      {/* ═══ 章纲编辑器浮层 ═══ */}
      {showOutlineEditor && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--nv-veil)] backdrop-blur-[2px]">
          <div className="h-[85vh] max-h-[800px] w-[900px]">
            <GameOutlineEditor
              projectId={projectId}
              nodeId={nodeId}
              chapterTitle={state.chapterTitle}
              currentOutline={nodeOutline}
              onOutlineSaved={(outline) => {
                setNodeOutline(outline);
              }}
              onClose={() => setShowOutlineEditor(false)}
            />
          </div>
        </div>
      )}

      {/* ═══ v3.1.133 对比模式：导出后若该章原有正文非空，左右并排二选一 ═══ */}
      <CompareModeModal
        open={!!compareState}
        originalContent={compareState?.original || ""}
        newContent={compareState?.next || ""}
        modeLabel="游戏模式导出"
        busy={compareBusy}
        onKeep={handleCompareKeep}
        onClose={closeCompare}
      />

      {/* ═══ 结束并导出 · 影子确认浮层（游戏模式设置预览） ═══ */}
      {showEndConfirm && (
        <Modal
          open
          onClose={() => setShowEndConfirm(false)}
          bare
          panelClassName="max-w-md"
          labelledBy="game-end-confirm-title"
        >
          <div className="p-6">
            <div className="mb-3 flex items-center gap-2">
              <Icon name="alert" size={22} className="text-[var(--nv-creative)]" />
              <h2 id="game-end-confirm-title" className="text-lg font-bold text-[var(--nv-text-primary)]">
                结束并导出 · 游戏模式
              </h2>
            </div>
            <div className="space-y-3 text-sm leading-relaxed text-[var(--nv-text-secondary)]">
              <p>
                这一程 <span className="font-medium text-[var(--nv-creative)]">{state.totalWords}</span> 字、
                <span className="font-medium text-[var(--nv-creative)]">{state.currentRound}</span> 轮互动叙事。
                确认后，整程会拼上收束段，<span className="text-[var(--nv-text-primary)]">写进本章正文</span>。
              </p>
              {/* 口径要说准：这里的数字是本程字数（不含本章原有），而导出对已有正文走的是
                  「左右对比、由作者选留哪一边」，不是「保留原有前置」——两句话说反了会让人误判。 */}
              {chapterBrief.existingWords > 0 ? (
                <p className="text-xs text-[var(--nv-text-tertiary)]">
                  本章原有 <span className="font-medium text-[var(--nv-text-secondary)]">{chapterBrief.existingWords}</span> 字：
                  导出后会打开左右对比，由你选择保留原文还是这一程。
                </p>
              ) : (
                <p className="text-xs text-[var(--nv-text-tertiary)]">
                  本章还没有正文，这一程将直接成为本章内容。
                </p>
              )}
              <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 space-y-1.5">
                <p className="text-xs font-medium text-[var(--nv-text-primary)]">导出设置（游戏模式）</p>
                <p className="flex items-center justify-between text-xs">
                  <span>智能审阅（自动定稿）</span>
                  <span className={autoConfirmEnabled ? "text-[var(--nv-success)]" : "text-[var(--nv-text-tertiary)]"}>
                    {autoConfirmEnabled ? "已开启" : "已关闭"}
                  </span>
                </p>
                <p className="text-[11px] text-[var(--nv-text-tertiary)]">
                  {autoConfirmEnabled
                    ? "开启且质量达标将自动定稿；否则进入待确认状态，由你在工作区手动定稿。"
                    : "导出后进入待确认状态，由你在工作区手动定稿。"}
                </p>
              </div>
              <p className="text-xs text-[var(--nv-text-tertiary)]">
                提示：导出后可随时回到工作区对正文精修，不会影响已生成的游戏叙事。
              </p>
            </div>
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => setShowEndConfirm(false)}
                className="flex-1 rounded-xl border border-[var(--nv-border-2)] py-2.5 text-sm font-medium text-[var(--nv-text-secondary)] transition-all hover:border-[var(--nv-border-3)] hover:text-[var(--nv-text-primary)] active:scale-95"
              >
                再想想
              </button>
              <button
                onClick={() => { setShowEndConfirm(false); handleEnd(); }}
                className="nv-glow-strong btn-creative flex-1 rounded-xl py-2.5 text-sm font-medium text-[var(--nv-text-primary)] transition-all active:scale-95"
              >
                确认导出
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ═══ 底部动作栏 ═══ */}
      {(state.status === "playing" || state.status === "generating") && (
        <footer className="relative z-10 border-t border-[var(--nv-border-2)] bg-[var(--nv-abyss)]/80 px-4 py-3 backdrop-blur-sm">
          {/* 目标指定条（阿游 R-目标）：为快捷动作/自定义输入/选项附加交互对象 */}
          <div className="mx-auto mb-2 flex max-w-[42rem] items-center gap-2">
            <div className="relative">
              {actionTarget ? (
                <span className="flex items-center gap-1.5 rounded-lg border border-[var(--nv-creative-soft)] bg-[var(--nv-creative-soft)] px-2.5 py-1 text-xs text-[var(--nv-text-primary)]">
                  <Icon name="target" size={12} className="text-[var(--nv-creative)]" />
                  目标：{actionTarget}
                  <button
                    onClick={() => setActionTarget("")}
                    title="清除目标"
                    className="ml-0.5 text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-danger)]"
                  >
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ) : (
                <button
                  onClick={() => setShowTargetPicker((v) => !v)}
                  disabled={state.status !== "playing"}
                  title="指定本次行动的交互对象（角色/物品）"
                  className="flex items-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] px-2.5 py-1 text-xs text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Icon name="target" size={12} /> 指定目标
                </button>
              )}
              {showTargetPicker && !actionTarget && (
                <div className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] p-3 shadow-xl">
                  <TargetPicker
                    characters={gameCharacters}
                    entities={asArray<GameEntity>(state.entities)}
                    items={asArray<GameItem>(state.items)}
                    onPick={(name) => { setActionTarget(name); setShowTargetPicker(false); }}
                    onClose={() => setShowTargetPicker(false)}
                  />
                </div>
              )}
            </div>
            {actionTarget && (
              <button
                onClick={() => setShowTargetPicker((v) => !v)}
                className="text-xs text-[var(--nv-text-muted)] transition-colors hover:text-[var(--nv-text-secondary)]"
              >
                换目标
              </button>
            )}
          </div>

          {/* 快捷动作按钮（2026-11-27 压扁）：原来是竖排图标 + 文字、每个 ~60px 高，
              六个占掉整行 60px，正文只剩五行就够不着了。改成横排小 chip，正文多出两行。 */}
          <div className="mx-auto flex max-w-[42rem] gap-1.5">
            {QUICK_ACTIONS.map((action) => (
              <PointerGlow key={action.type} className="flex-1 rounded-lg">
                <button
                  key={action.type}
                  onClick={() => handleAction(action.type, action.label, undefined, actionTarget || undefined)}
                  disabled={state.status !== "playing"}
                  title={action.desc}
                  className="group flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-1 py-1.5 text-[var(--nv-text-secondary)] transition-all hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Icon name={action.icon as IconName} size={13} className="transition-colors group-hover:text-[var(--nv-creative)]" />
                  <span className="text-[11px]">{action.label}</span>
                </button>
              </PointerGlow>
            ))}
          </div>

          {/* 自定义语义 chips（跑团化）：玩家自己的快捷动作，点击即作为自定义行动发送 */}
          {(customActions.length > 0 || showCustomActionInput) && (
            <div className="mx-auto mt-2 flex max-w-[42rem] flex-wrap items-center gap-1.5">
              {customActions.map((ca) => (
                <span key={ca} className="group flex items-center gap-1 rounded-full border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] py-1 pl-2.5 pr-1 text-xs text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative-soft)]">
                  <button
                    onClick={() => handleAction("custom", ca, undefined, actionTarget || undefined)}
                    disabled={state.status !== "playing"}
                    title={`自定义行动：${ca}`}
                    className="disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {ca}
                  </button>
                  <button
                    onClick={() => removeCustomAction(ca)}
                    title="删除该语义"
                    className="text-[var(--nv-text-muted)] opacity-0 transition-opacity hover:text-[var(--nv-danger)] group-hover:opacity-100"
                  >
                    <Icon name="x" size={10} />
                  </button>
                </span>
              ))}
              <button
                onClick={() => setShowCustomActionInput((v) => !v)}
                disabled={state.status !== "playing"}
                title="添加自定义行动语义（如：偷袭、说服、讨要物品）"
                className="rounded-full border border-dashed border-[var(--nv-border-3)] px-2.5 py-1 text-xs text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                + 语义
              </button>
              {showCustomActionInput && (
                <input
                  autoFocus
                  type="text"
                  value={customActionDraft}
                  onChange={(e) => setCustomActionDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && customActionDraft.trim()) {
                      addCustomAction(customActionDraft.trim());
                      setCustomActionDraft("");
                      setShowCustomActionInput(false);
                    } else if (e.key === "Escape") {
                      setShowCustomActionInput(false);
                      setCustomActionDraft("");
                    }
                  }}
                  onBlur={() => { setShowCustomActionInput(false); setCustomActionDraft(""); }}
                  placeholder="输入语义后回车（如：偷袭）"
                  maxLength={20}
                  className="w-44 rounded-full border border-[var(--nv-creative-soft)] bg-[var(--nv-surface-2)] px-3 py-1 text-xs text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)]"
                />
              )}
            </div>
          )}
          {customActions.length === 0 && !showCustomActionInput && (
            <div className="mx-auto mt-2 flex max-w-[42rem]">
              <button
                onClick={() => setShowCustomActionInput(true)}
                disabled={state.status !== "playing"}
                title="添加自定义行动语义（如：偷袭、说服、讨要物品）"
                className="rounded-full border border-dashed border-[var(--nv-border-3)] px-2.5 py-1 text-xs text-[var(--nv-text-muted)] transition-colors hover:border-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                + 自定义语义
              </button>
            </div>
          )}

          {/* 六张牌（2026-11-27 从游戏本抄来）：此刻能做什么，点一下就发。
              只用确定存在的东西出牌（背包物件 / 正文出现过的地名与人），盘不会空——buildIntentDeck 有兜底牌。 */}
          {state.status === "playing" && intentCards.length > 0 && (
            <div className="mx-auto mt-3 flex max-w-[42rem] flex-wrap gap-1.5">
              {intentCards.map((c) => (
                <button
                  key={c.id}
                  onClick={() => handleAction(c.actionType, c.actionText, undefined, c.target, c.targetItem)}
                  disabled={state.status !== "playing"}
                  title={`${c.actionText}${c.hint ? ` · ${c.hint}` : ""}${c.cost ? ` · ${c.cost}` : ""}`}
                  className="flex items-baseline gap-1.5 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2.5 py-1.5 text-xs transition-colors hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-surface-3)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="text-[var(--nv-creative)]">{c.verb}</span>
                  <span className="text-[var(--nv-text-primary)]">{c.object}</span>
                  {c.cost && <span className="text-[10px] text-[var(--nv-text-muted)]">{c.cost}</span>}
                  {c.risk && <span className="text-[10px] text-[var(--nv-accent)]">险</span>}
                </button>
              ))}
            </div>
          )}

          {/* 文本输入框 */}
          <div className="mx-auto mt-3 flex max-w-[42rem] gap-3">
            <input
              type="text"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && customInput.trim()) {
                  handleAction("custom", customInput.trim(), undefined, actionTarget || undefined);
                }
              }}
              placeholder={actionTarget ? `对「${actionTarget}」的行动…` : "描述你想要的剧情发展，或输入角色的行动..."}
              disabled={state.status !== "playing"}
              className="flex-1 rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-2.5 text-sm text-[var(--nv-text-primary)] outline-none transition-colors placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative-soft)] disabled:cursor-not-allowed disabled:opacity-40"
            />
            <button
              onClick={() => {
                if (customInput.trim()) handleAction("custom", customInput.trim(), undefined, actionTarget || undefined);
              }}
              disabled={state.status !== "playing" || !customInput.trim()}
              className="nv-glow-strong btn-creative rounded-lg px-4 py-2.5 text-sm font-medium text-[var(--nv-text-primary)] transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
            >
              发送
            </button>
            {(state.status as string) === "generating" && (
              <button
                onClick={handleStop}
                className="flex items-center gap-1.5 rounded-lg bg-[var(--nv-danger-soft)] px-4 py-2.5 text-sm font-medium text-[var(--nv-danger)] transition-all hover:bg-[var(--nv-danger)] hover:text-[var(--nv-text-primary)] active:scale-95"
              >
                <Icon name="stop" size={14} /> 停止
              </button>
            )}
          </div>
        </footer>
      )}

      {/* 已结束状态底部 */}
      {state.status === "ended" && (
        <footer className="relative z-10 border-t border-[var(--nv-border-2)] bg-[var(--nv-abyss)]/80 px-6 py-4 text-center backdrop-blur-sm">
          {state.exportStatus === "confirmed" ? (
            <p className="mb-3 flex items-center justify-center gap-2 text-[var(--nv-success)]">
              <Icon name="check" size={16} />
              章节已导出并自动定稿{state.exportQuality != null ? `（质量分 ${state.exportQuality}）` : ""}，返回工作区查看
            </p>
          ) : state.exportStatus === "drafting" ? (
            <p className="mb-3 flex items-center justify-center gap-2 text-accent-label">
              <Icon name="alert" size={16} />
              章节已导出，待你手动确认（智能审阅关闭或质量未达标），返回工作区处理
            </p>
          ) : (
            <p className="mb-3 flex items-center justify-center gap-2 text-[var(--nv-success)]">
              <Icon name="check" size={16} /> 章节已导出并保存为正文，返回工作区查看
            </p>
          )}
          <button
            onClick={handleBack}
            className="btn-primary rounded-lg px-8 py-2.5 text-sm font-medium text-[var(--nv-text-primary)]"
          >
            返回工作区
          </button>
        </footer>
      )}
    </div>
  );
}

/**
 * 目标选择器（阿游 R-目标）：从角色卡 / 场景实体 / 背包物品中选本次行动的交互对象。
 * 纯展示组件：候选列表 + 点击回调，不含状态。
 */
function TargetPicker({
  characters,
  entities,
  items,
  onPick,
  onClose,
}: {
  characters: Array<{ name: string; role: string }>;
  entities: GameEntity[];
  items: GameItem[];
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const seen = new Set<string>();
  const groups: Array<{ label: string; entries: Array<{ name: string; hint: string }> }> = [];

  const push = (label: string, name: string, hint: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    let g = groups.find((x) => x.label === label);
    if (!g) { g = { label, entries: [] }; groups.push(g); }
    g.entries.push({ name, hint });
  };

  for (const c of characters.slice(0, 12)) push("角色卡", c.name, c.role || "");
  const ENTITY_TYPES = new Set(["角色", "生物", "势力", "地点"]);
  for (const e of entities.slice(0, 20)) {
    if (ENTITY_TYPES.has(e.type || "") || (e.type || "").includes("角色") || (e.type || "").includes("生物")) {
      push("场景实体", e.name, e.type || "其他");
    }
  }
  for (const it of items.slice(0, 12)) push("背包物品", it.name, `×${it.quantity}`);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-[var(--nv-text-primary)]">选择行动目标</span>
        <button onClick={onClose} className="text-[var(--nv-text-muted)] hover:text-[var(--nv-text-secondary)]" title="关闭">
          <Icon name="x" size={12} />
        </button>
      </div>
      <div className="max-h-52 space-y-2 overflow-y-auto">
        {groups.length === 0 && (
          <p className="py-2 text-xs text-[var(--nv-text-muted)]">暂无可选对象——先观察或探索，实体出现后可指定</p>
        )}
        {groups.map((g) => (
          <div key={g.label}>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-[var(--nv-text-muted)]">{g.label}</p>
            <div className="flex flex-wrap gap-1.5">
              {g.entries.map((e) => (
                <button
                  key={`${g.label}-${e.name}`}
                  onClick={() => onPick(e.name)}
                  title={e.hint}
                  className="rounded-lg border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-1 text-xs text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative-soft)] hover:bg-[var(--nv-creative-soft)] hover:text-[var(--nv-text-primary)]"
                >
                  {e.name}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
