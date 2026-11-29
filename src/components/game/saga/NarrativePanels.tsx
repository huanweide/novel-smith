"use client";

/**
 * 游戏本 · 叙事系统页签（移植自小说模式）
 *
 * 「故事」：故事线树（主线/支线 + 三/七要素）、章节时间轴、线索集、因果链、
 *          伏笔五状态与收束率、跨章世界线编年、6 阶段进度。
 * 「设定」：15 类世界卡（自动登记→待审→确认），注入深度、启停、改分类。
 *
 * 抄的是小说系统 `StorylineWorkbench` 的**信息结构**：
 *   左树（主线→支线，完结沉底）+ 四区（总纲要素 / 章节时间轴 / 线索集 / 因果链）
 *   + 进度条 + 里程碑计数 + `WorldPanel` 的 15 板块 chip + 待审闸门。
 * 不抄它的 Modal 与 871 行实现——游戏本把全部内容收进左抽屉，正文区一件 UI 都不加。
 *
 * 纸本朱墨风：零圆角、单朱强调色、细墨线分组。数据走
 *   GET/PATCH /api/game/saga/[sagaId]/narrative。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ALL_WORLD_CATEGORIES,
  WORLD_CATEGORY_LABELS,
  type WorldCategory,
} from "@/lib/world-category-classifier";
import type { NarrativeStage } from "@/core/pipeline/narrative-stage";
import type {
  NarrativeLedger,
  SagaCommitment,
  SagaStoryline,
  SagaWorldCard,
} from "@/core/game/narrative/types";
import {
  COMMITMENT_STATUS_LABEL,
  DEPTH_LABEL,
  EVENT_KIND_LABEL,
  LINE_STATUS_LABEL,
  LINE_TYPE_LABEL,
  WORLD_MODULE_LABELS,
} from "@/core/game/narrative/types";
import { computePayoffStats } from "@/core/game/narrative/foreshadow";
import { computeStorylineProgress } from "@/core/game/narrative/storyline";
import { splitCausality } from "@/core/game/session-threads";
// 召回预览必须走引擎同一套选卡逻辑，否则面板说会带、实际没带
import { pickSagaLore } from "@/core/game/lore-source";

interface Props {
  sagaId: string;
  /** 每轮结束后父级 load() 会递增，用来触发重新拉取（实时演算同步） */
  refreshKey?: number;
}

interface LedgerResponse {
  ok: boolean;
  ledger: NarrativeLedger;
  stage: NarrativeStage;
  summary: string;
  /** 素材搬过没有（2026-11-28）：false = 作者写的设定还没进这张卡池 */
  seeded?: boolean;
  /** 还能搬进来多少条（世界书条数 + 表格张数） */
  seedable?: number;
  /** 此刻在哪（召回预览要拼进票据，贴着引擎的口径） */
  here?: string;
  /** 因果种子（与账本同一信封）；老接口可能没有，按空数组处理 */
  causality?: Array<{ subject: string; description?: string; plantedRound?: number; triggered?: boolean }>;
  /** 能不能看见暗线（上帝/GM 视角才有）；普通视角后端已经过滤掉了 */
  canSeeHidden?: boolean;
  /** 线的走法（2026-11-29）：工作台三选一读它 */
  lineStyle?: "weave" | "slow" | "core";
}

/**
 * 导入的回执要说人话（2026-11-28）：
 * 「新收 0 条、补全 0 条」和「点了个没反应的按钮」在界面上长得一模一样——
 * 玩家会以为自己点错了，然后反复点。
 *
 * 提到模块级是因为世界卡工作台也要说同样的话：两个界面各写一份，
 * 迟早一个说「补全 2 条」另一个说「更新 2 条」。
 */
export function describeImport(r: { added?: number; filled?: number; scanned?: number }): string {
  const added = r?.added ?? 0;
  const filled = r?.filled ?? 0;
  const scanned = r?.scanned ?? 0;
  if (!scanned) return "未找到可导入素材：本项目暂无世界书条目或表格。";
  if (!added && !filled) return `看了 ${scanned} 条素材，都已经在了，没有要补的。`;
  return `新收 ${added} 条${filled ? `、补全 ${filled} 条` : ""}（共看 ${scanned} 条素材）。`;
}

export function useLedger(sagaId: string, refreshKey?: number) {
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/narrative`);
      if (!res.ok) throw new Error("读取叙事账本失败");
      const j = await res.json();
      setData(j);
      setError(null);
    } catch (e: any) {
      setError(e?.message || "读取失败");
    } finally {
      setLoading(false);
    }
  }, [sagaId]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const patch = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/narrative`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j?.error || "操作失败");
    }
    // 回执要带出来（2026-11-28）：有的动作光看"账本变了"分不清"新增了"还是"补全了"，
    // 甚至分不清到底有没有生效。老调用方不读返回值，不受影响。
    const receipt = await res.json().catch(() => ({}));
    await load();
    return receipt as { ok?: boolean; added?: number; filled?: number; scanned?: number };
  }, [sagaId, load]);

  return { data, loading, error, reload: load, patch };
}

/** 细线小标题：纸本里不用卡片，靠界栏线分组 */
export function Sect({ title, extra, children }: { title: string; extra?: string; children?: React.ReactNode }) {
  return (
    <div className="nv-sect">
      <p className="nv-sect-h">{title}{extra && <span>　{extra}</span>}</p>
      {children}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="nv-empty">{text}</p>;
}

// ─── 故事页 ────────────────────────────────────────────────────

type StoryView = "lines" | "payoff" | "chronicle";

export function NarrativeStoryPanel({ sagaId, refreshKey }: Props) {
  const { data, loading, error, patch } = useLedger(sagaId, refreshKey);
  const [view, setView] = useState<StoryView>("lines");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clueInput, setClueInput] = useState("");
  const [newLine, setNewLine] = useState("");
  const [newPayoff, setNewPayoff] = useState("");
  const [err, setErr] = useState<string | null>(null);
  /** 起线草稿（2026-11-29）：先出草稿、玩家挑，确认才落库——照小说模式那条链 */
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftBrief, setDraftBrief] = useState("");
  const [drafts, setDrafts] = useState<Array<{ title: string; description: string; type: "main" | "side"; visibility: "open" | "hidden" }>>([]);
  const [draftBusy, setDraftBusy] = useState(false);

  const act = async (body: Record<string, unknown>, key?: string) => {
    setBusy(key || "act");
    setErr(null);
    try { await patch(body); } catch (e: any) { setErr(e?.message || "操作失败"); }
    finally { setBusy(null); }
  };

  /**
   * 起线草稿（2026-11-29）：调一次模型，**不落库**。
   *
   * 为什么非要草稿这一层：AI 猜出来的线会立刻开始吃后续事件（锚词挂线），
   * 玩家若连否掉的机会都没有，等于让模型替他决定"这故事由哪几条线组成"。
   */
  const genDrafts = async () => {
    setDraftBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/narrative`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "draftLines", brief: draftBrief.trim() }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) throw new Error(j?.error || "没起出来");
      const list = Array.isArray(j.drafts) ? j.drafts : [];
      setDrafts(list);
      if (list.length === 0) setErr("未生成可用故事线，请调整描述后重试。");
    } catch (e: any) {
      setErr(e?.message || "没起出来");
    } finally {
      setDraftBusy(false);
    }
  };

  const adoptDraft = async (d: (typeof drafts)[number], i: number) => {
    await act(
      {
        action: "createLine",
        title: d.title,
        type: d.type,
        description: d.description,
        visibility: d.visibility,
        origin: "ai",
      },
      `draft${i}`,
    );
    // 只有真的落库成功才从草稿里拿掉（act 内部失败只 setErr，不抛）
    setDrafts((prev) => prev.filter((_, k) => k !== i));
  };

  if (loading) return <Empty text="正在翻开叙事账本…" />;
  if (error) return <Empty text={error} />;
  if (!data) return <Empty text="暂无叙事账本" />;

  const { ledger, stage, summary } = data;
  /**
   * 分组（2026-11-29）：先按"明/暗"分，再按"主线/旁线"分。
   *
   * 用户原话：「故事线不是真正主线支线，支持自定义与自我生成线（小说界面都有）
   * ……支线不一定与主角有关，可能是暗线，只会默默出结果，可能主角一直不知道」。
   * 所以界面上必须分开的两件事：
   *   · 明线（主角能感知）——主线 + 旁线，玩家看得到；
   *   · 暗线（主角不知道）——只有上帝视角能看见，普通视角连标题都不出现（后端已过滤）。
   */
  const openLines = ledger.storylines.filter((s) => s.visibility !== "hidden");
  const hiddenLines = ledger.storylines.filter((s) => s.visibility === "hidden");
  const mains = openLines.filter((s) => s.type === "main");
  const sides = openLines.filter((s) => s.type === "side");
  const selected = ledger.storylines.find((s) => s.id === selectedId) || mains[0] || openLines[0] || null;
  const stats = computePayoffStats(ledger.commitments);
  // 因果种子拆成「埋着的 / 已经回响」——这是玩家自己埋下的伏笔，和账本里的
  // commitments 不是同一批数据：前者由引擎在剧情里种，后者是五状态台账。
  const seeds = splitCausality((data.causality ?? []).filter((s) => !!s?.subject));
  const timeline = selected
    ? selected.events.filter((e) => e.kind !== "CLUE").sort((a, b) => a.position - b.position)
    : [];
  const clues = selected ? selected.events.filter((e) => e.kind === "CLUE") : [];
  const elementKeys = selected?.type === "main"
    ? ["origin", "process", "result"]
    : ["desire", "obstacle", "action", "result", "twist", "turn", "ending"];
  const elementLabels: Record<string, string> = {
    origin: "起因", process: "经过", result: "结果",
    desire: "欲望", obstacle: "阻碍", action: "行动", twist: "意外", turn: "转折", ending: "结局",
  };

  return (
    <div className="nv-panel">
      {/* 阶段进度：6 阶段抄小说系统，游戏本永远不自动进高潮/收尾 */}
      <div className="nv-stage">
        <div className="nv-stage-row">
          <span className="nv-stage-k">全书阶段</span>
          <span className="nv-stage-v">{stage.label}</span>
          <span className="nv-stage-pct">{stage.percent}%</span>
        </div>
        <div className="nv-stage-bar"><i style={{ width: `${stage.percent}%` }} /></div>
        <p className="nv-stage-note">{summary}</p>
      </div>

      {/* 三视图：故事线 / 伏笔 / 世界线。用文字切换，不做一堆按钮 */}
      <div className="nv-subtabs">
        {([
          ["lines", `故事线 ${ledger.storylines.length}`],
          ["payoff", `伏笔 ${stats.pending + stats.partial}`],
          ["chronicle", `世界线 ${ledger.chronicle.length}`],
        ] as const).map(([k, label]) => (
          <button key={k} className={view === k ? "on" : ""} onClick={() => setView(k)}>{label}</button>
        ))}
      </div>

      {err && <p className="nv-err">{err}</p>}

      {/* ── 故事线：左树 + 四区 ── */}
      {view === "lines" && (
        <>
          <Sect title="明线" extra={`${mains.length} 主线 · ${sides.length} 旁线`}>
            {openLines.length === 0 ? (
              <Empty text="暂无故事线。已发生的事将自动归线；如需其他走向，可自行创建。" />
            ) : (
              <div className="nv-line-tree">
                {mains.map((m) => (
                  <div key={m.id}>
                    <LineRow line={m} selected={selected?.id === m.id} onPick={() => setSelectedId(m.id)} />
                    {sides.filter((s) => s.parentId === m.id).map((s) => (
                      <LineRow key={s.id} line={s} child selected={selected?.id === s.id} onPick={() => setSelectedId(s.id)} />
                    ))}
                  </div>
                ))}
                {sides.filter((s) => !mains.some((m) => m.id === s.parentId)).map((s) => (
                  <LineRow key={s.id} line={s} child selected={selected?.id === s.id} onPick={() => setSelectedId(s.id)} />
                ))}
              </div>
            )}
            <div className="nv-add-row">
              <input
                className="nv-input"
                value={newLine}
                placeholder="新建故事线，例：盐铁改制"
                onChange={(e) => setNewLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newLine.trim()) {
                    act({ action: "createLine", title: newLine.trim(), type: "side", visibility: "open" }, "newLine");
                    setNewLine("");
                  }
                }}
              />
              <button
                className="nv-draft-toggle"
                onClick={() => setDraftOpen((v) => !v)}
                aria-expanded={draftOpen}
                title="基于已发生的事生成故事线草稿，供玩家筛选"
              >
                {draftOpen ? "收起" : "让它起线"}
              </button>
            </div>

            {/* 起线草稿：一句话要求 → 三张候选 → 留下 / 不要。不落库就不吃后续事件 */}
            {draftOpen && (
              <div className="nv-draft">
                <div className="nv-draft-row">
                  <input
                    className="nv-input"
                    value={draftBrief}
                    placeholder="期望的故事线，可留空。例：盐铁改制暗线"
                    onChange={(e) => setDraftBrief(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !draftBusy) { e.preventDefault(); void genDrafts(); }
                    }}
                  />
                  <button className="nv-draft-go" disabled={draftBusy} onClick={() => void genDrafts()}>
                    {draftBusy ? "在想…" : "起线"}
                  </button>
                </div>
                {drafts.map((d, i) => (
                  <div className="nv-draft-card" key={`${d.title}-${i}`}>
                    <p className="nv-draft-t">
                      {d.title}
                      <span>
                        {d.type === "main" ? "主线" : "旁线"} · {d.visibility === "hidden" ? "暗" : "明"}
                      </span>
                    </p>
                    {d.description && <p className="nv-draft-d">{d.description}</p>}
                    <div className="nv-draft-acts">
                      <button disabled={busy !== null} onClick={() => void adoptDraft(d, i)}>留下</button>
                      <button disabled={busy !== null} onClick={() => setDrafts((prev) => prev.filter((_, k) => k !== i))}>
                        不要
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Sect>

          {/* 暗线：主角不知道的线。只有上帝视角能拿到（后端已过滤），这里再标一句为什么看得见 */}
          {data.canSeeHidden && hiddenLines.length > 0 && (
            <Sect title="暗线" extra={`${hiddenLines.length} 条 · 仅上帝视角可见`}>
              <div className="nv-line-tree">
                {hiddenLines.map((s) => (
                  <LineRow key={s.id} line={s} selected={selected?.id === s.id} onPick={() => setSelectedId(s.id)} />
                ))}
              </div>
              <p className="nv-hint">这些线主角不知道，但它们自己在往前走。要让它变成明线，就在下面点「转为明线」。</p>
            </Sect>
          )}

          {selected && (
            <>
              <Sect title="总纲" extra={selected.type === "main" ? "三要素" : "七要素"}>
                <div className="nv-elems">
                  {elementKeys.map((k) => {
                    const v = selected.sevenElements?.[k] || "";
                    return (
                      <div className="nv-elem" key={k}>
                        <span className="nv-elem-k">{elementLabels[k]}</span>
                        <span className={`nv-elem-v${v ? "" : " empty"}`}>{v || "待长出来"}</span>
                      </div>
                    );
                  })}
                </div>
                {selected.type === "main" && (
                  <p className="nv-hint">主线用起因/经过/结果提纲挈领；结局不预填。</p>
                )}
                <div className="nv-line-actions">
                  {selected.status === "active" && (
                    <button disabled={busy !== null} onClick={() => act({ action: "completeLine", lineId: selected.id }, "complete")}>
                      标记完结（自动回填要素）
                    </button>
                  )}
                  <button disabled={busy !== null} onClick={() => act({ action: "switchLineType", lineId: selected.id, type: selected.type === "main" ? "side" : "main" }, "switch")}>
                    转为{selected.type === "main" ? "旁线" : "主线"}
                  </button>
                  {/* 明暗（2026-11-29）：主角知不知道这条线。改的只是记账口径，不动事件。 */}
                  <button
                    disabled={busy !== null}
                    onClick={() =>
                      act(
                        {
                          action: "setLineVisibility",
                          lineId: selected.id,
                          visibility: selected.visibility === "hidden" ? "open" : "hidden",
                        },
                        "vis",
                      )
                    }
                    title={
                      selected.visibility === "hidden"
                        ? "改成明线：主角之后能察觉这条线的存在"
                        : "改成暗线：主角不知道它在走，只有上帝视角看得见"
                    }
                  >
                    {selected.visibility === "hidden" ? "转为明线" : "转为暗线"}
                  </button>
                </div>
                {(() => {
                  const p = computeStorylineProgress(selected);
                  return <p className="nv-hint">要素进度：{p.label}</p>;
                })()}
              </Sect>

              <Sect title="章节时间轴" extra={`${timeline.length} 条`}>
                {timeline.length === 0 ? (
                  <Empty text="行动时自动记录关键节点。" />
                ) : (
                  <ol className="nv-timeline">
                    {timeline.slice(-12).map((e) => (
                      <li key={e.id}>
                        <span className="nv-tl-k">{EVENT_KIND_LABEL[e.kind]}</span>
                        <span className="nv-tl-t">{e.title || e.content}</span>
                        {e.tag && <em>{e.tag}</em>}
                      </li>
                    ))}
                  </ol>
                )}
              </Sect>

              <Sect title="线索集" extra={`${clues.length} 条`}>
                {clues.length === 0 ? (
                  <Empty text="伏笔、物证与人物备注均可记录于此。" />
                ) : (
                  <div className="nv-clues">
                    {clues.map((c) => (
                      <p key={c.id}><em>[{c.tag || "未分类"}]</em>{c.content}</p>
                    ))}
                  </div>
                )}
                <div className="nv-add-row">
                  <input
                    className="nv-input"
                    value={clueInput}
                    placeholder="记一条线索"
                    onChange={(e) => setClueInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && clueInput.trim()) {
                        act({ action: "addClue", lineId: selected.id, content: clueInput.trim() }, "clue");
                        setClueInput("");
                      }
                    }}
                  />
                </div>
              </Sect>
            </>
          )}
        </>
      )}

      {/* ── 伏笔：五状态 + 收束率 ── */}
      {view === "payoff" && (
        <>
          <div className="nv-payoff">
            <div className="nv-stage-row">
              <span className="nv-stage-k">收束率</span>
              <span className="nv-stage-v">{Math.round(stats.payoffRate * 100)}%</span>
            </div>
            <div className="nv-stage-bar"><i style={{ width: `${Math.round(stats.payoffRate * 100)}%` }} /></div>
            <p className="nv-stage-note">
              共 {stats.total} 条 · {stats.pending} 待收 · {stats.partial} 部分收 · {stats.fulfilled} 已收 · {stats.voided} 悬空
            </p>
          </div>
          {/* 因果种子：玩家埋下的「因」按有没有回响分两节；空的一节不显示 */}
          {(seeds.planted.length > 0 || seeds.paid.length > 0) && (
            <Sect title="因果种子" extra={`${seeds.planted.length + seeds.paid.length} 条`}>
              {seeds.planted.length > 0 && (
                <div className="nv-pay-group">
                  <p className="nv-pay-gh">埋着的　{seeds.planted.length}</p>
                  {seeds.planted.map((s, i) => (
                    <div className="nv-pay-row" key={`planted-${i}-${s.subject}`}>
                      <p className="nv-pay-desc">{s.description || s.subject}</p>
                      <p className="nv-pay-meta">
                        {s.plantedRound != null ? `第${s.plantedRound}轮埋的 · ` : ""}还没回响
                      </p>
                    </div>
                  ))}
                </div>
              )}
              {seeds.paid.length > 0 && (
                <div className="nv-pay-group opacity-60">
                  <p className="nv-pay-gh">已经回响　{seeds.paid.length}</p>
                  {seeds.paid.map((s, i) => (
                    <div className="nv-pay-row" key={`paid-${i}-${s.subject}`}>
                      <p className="nv-pay-desc">{s.description || s.subject}</p>
                      <p className="nv-pay-meta">
                        {s.plantedRound != null ? `第${s.plantedRound}轮埋的 · ` : ""}已经回响
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </Sect>
          )}

          {/* 本程线索（2026-11-27）：这一程到底留下了什么。
              玩家跑四轮"背包 0、关系 0"，不是没留下，是没人给他算过。
              一样都没有就整节不出现——不许写「本程一片空白」这种废话。 */}
          {(((data as any).threads?.total as number) || 0) > 0 && (
            <Sect title="本程线索" extra={String((data as any).threads?.line || "")}>
              {(
                [
                  ["items", "东西"],
                  ["relations", "关系"],
                  ["places", "地方"],
                  ["facts", "大事"],
                ] as const
              ).map(([key, label]) => {
                const arr = ((data as any).threads?.[key] || []) as Array<{ text: string }>;
                if (!arr.length) return null;
                return (
                  <div className="nv-pay-group" key={key}>
                    <p className="nv-pay-gh">{label}　{arr.length}</p>
                    {arr.slice(0, 6).map((t, i) => (
                      <div className="nv-pay-row" key={`${key}-${i}`}>
                        <p className="nv-pay-desc">{t.text}</p>
                      </div>
                    ))}
                  </div>
                );
              })}
            </Sect>
          )}

          <Sect title="伏笔" extra="按状态分组">
            <div className="nv-add-row">
              <input
                className="nv-input"
                value={newPayoff}
                placeholder="记录一条伏笔"
                onChange={(e) => setNewPayoff(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newPayoff.trim()) {
                    act({ action: "addCommitment", description: newPayoff.trim() }, "newPayoff");
                    setNewPayoff("");
                  }
                }}
              />
            </div>
            {ledger.commitments.length === 0 ? (
              <Empty text="还没有埋下伏笔。种下的因会自己长成伏笔，被兑现时自动回收。" />
            ) : (
              (["pending", "detected", "partially_fulfilled", "fulfilled", "voided"] as const).map((status) => {
                const list = ledger.commitments.filter((c) => c.status === status);
                if (list.length === 0) return null;
                return (
                  <div className="nv-pay-group" key={status}>
                    <p className="nv-pay-gh">{COMMITMENT_STATUS_LABEL[status]}　{list.length}</p>
                    {list.map((c) => (
                      <CommitRow key={c.id} c={c} busy={busy !== null} onSet={(s) => act({ action: "setCommitment", id: c.id, status: s }, c.id)} />
                    ))}
                  </div>
                );
              })
            )}
          </Sect>
        </>
      )}

      {/* ── 世界线：跨章编年 ── */}
      {view === "chronicle" && (
        <Sect title="这条世界线走过的地方" extra={`${ledger.chronicle.length} 章`}>
          {ledger.chronicle.length === 0 ? (
            <Empty text="一本游戏本就是一条世界线。每章走过的地方会按时间排在这里。" />
          ) : (
            <ol className="nv-chronicle">
              {ledger.chronicle.map((c) => (
                <li key={c.id}>
                  <span className="nv-ch-n">第 {c.chapterIndex + 1} 章</span>
                  <span className="nv-ch-t">{c.chapterTitle}</span>
                  {c.worldTime && <em>{c.worldTime}</em>}
                  <p>{c.summary}</p>
                  {c.keyEvents.length > 0 && <p className="nv-ch-ev">大事：{c.keyEvents.join(" · ")}</p>}
                </li>
              ))}
            </ol>
          )}
        </Sect>
      )}
    </div>
  );
}

export function LineRow({ line, child, selected, onPick }: { line: SagaStoryline; child?: boolean; selected: boolean; onPick: () => void }) {
  const p = computeStorylineProgress(line);
  return (
    <button className={`nv-line-row${child ? " child" : ""}${selected ? " on" : ""}`} onClick={onPick}>
      <span className="nv-line-type">{LINE_TYPE_LABEL[line.type]}</span>
      <span className="nv-line-title">{line.title}</span>
      {/* 暗线（2026-11-29）：只有上帝视角会看到这一格；一个「暗」字就够，不另外解释 */}
      {line.visibility === "hidden" && <span className="nv-line-vis">暗</span>}
      <span className="nv-line-status">
        {line.status !== "active" ? LINE_STATUS_LABEL[line.status] : `${line.events.filter((e) => e.kind !== "CLUE").length} 事`}
      </span>
      {line.type === "side" && <span className="nv-line-pct">{p.overallPercent}%</span>}
    </button>
  );
}

function CommitRow({ c, busy, onSet }: { c: SagaCommitment; busy: boolean; onSet: (s: string) => void }) {
  return (
    <div className="nv-pay-row">
      <p className="nv-pay-desc">{c.description}</p>
      <p className="nv-pay-meta">
        第{c.plantedRound}轮埋下 · {c.source === "causality" ? "由因果种子自动登记" : c.source}
        {c.fulfilledRound ? ` · 第${c.fulfilledRound}轮收` : ""}
      </p>
      {(c.status === "pending" || c.status === "detected" || c.status === "partially_fulfilled") && (
        <div className="nv-pay-btns">
          <button disabled={busy} onClick={() => onSet("fulfilled")}>标记已收</button>
          <button disabled={busy} onClick={() => onSet("voided")}>作废</button>
        </div>
      )}
    </div>
  );
}

// ─── 世界页：素材池（2026-11-28 重做）──────────────────────────
//
// 旧版是「15 类 chip + 卡片列表 + 待确认」——像一张要玩家自己填的空表。
// 现在它是一本**已经写好的书**：作者的世界书条目、结构化表格行，进游戏那一刻就搬进这里。
// 玩家要做的是"改哪一条"，不是"从零建世界"。
//
// 三个真问题按顺序回答：
//   ① 这里一共有多少东西？（统计头：常驻 / 提到才带 / 待确认）
//   ② 我改的那条真的会被用上吗？（召回预览：输一句话，看会带哪几条）
//   ③ 怎么改？（点一行展开，改完就生效——下一轮走的就是这份）

/** 「🗺 地理」→「地理」：一格只放两个字，表格才不挤 */
function shortCat(cat: WorldCategory): string {
  const raw = String(WORLD_CATEGORY_LABELS[cat] || "");
  const cn = raw.replace(/[^\u4e00-\u9fa5]/g, "");
  return cn.slice(0, 2) || "其它";
}

export function NarrativeLorePanel({ sagaId, refreshKey }: Props) {
  const { data, loading, error, patch } = useLedger(sagaId, refreshKey);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<WorldCategory | "all">("all");
  const [probe, setProbe] = useState("");
  /**
   * 召回预览默认收起（2026-11-29 用户：「显示不全」「用语不好」）。
   *
   * 它是个**验证工具**，不是日常动作：玩家十次打开世界页，九次是来改某一条，
   * 一次才是来问"这句话会带哪几条"。默认摊开一个输入框，等于把工具当门面——
   * 一屏先被它吃掉两行，真正的列表反而看不见。
   * 收成一行小字，想验的人点开，不验的人当它不存在。
   */
  const [probeOpen, setProbeOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", content: "", keys: "", category: "custom" as WorldCategory });
  const [newCard, setNewCard] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const cards = data?.ledger.worldCards || [];

  const act = async (
    body: Record<string, unknown>,
    key: string,
    say?: string | ((r: { added?: number; filled?: number; scanned?: number }) => string),
  ) => {
    setBusy(key);
    setErr(null);
    setNote(null);
    try {
      const r = await patch(body);
      if (say) setNote(typeof say === "function" ? say(r) : say);
    } catch (e: any) {
      setErr(e?.message || "操作失败");
    } finally {
      setBusy(null);
    }
  };

  /** 点行 = 展开 + 把这张卡装进草稿。不写 useEffect：切行这一刻装一次就够，
   *  否则每轮 reload（refreshKey 变）都会把玩家正在打的字冲掉。 */
  const toggleOpen = (c: SagaWorldCard) => {
    if (openId === c.id) {
      setOpenId(null);
      return;
    }
    setOpenId(c.id);
    setDraft({
      title: c.title,
      content: c.content || "",
      keys: (c.keys || []).join("、"),
      category: c.category,
    });
  };

  const approved = cards.filter((c) => c.reviewStatus === "approved" && c.enabled);
  const residentN = approved.filter((c) => c.depth <= 2).length;
  const pendingN = cards.filter((c) => c.reviewStatus === "pending").length;

  /**
   * 召回预览走的是**引擎同一套**选卡逻辑（pickSagaLore，同一组预算参数），不是界面上另算一份。
   * 两边各算一次，迟早会漂成"面板说会带、实际没带"。
   *
   * 2026-11-28 补：票据不能只有玩家手写的那一句。引擎喂的是「处境 + 最近两轮」，
   * 只拿一句话算，常驻卡会显得比实际少——玩家一对比就以为预览在骗人。
   * 这里把"身在哪儿"拼进去，尽量贴着引擎的票据。
   * 但**必须玩家真的写了字才算**：把处境单独当票据，会让空输入框也冒出一排「会带」，
   * 那不是预览，那是噪音。
   */
  const here = data?.here || "";
  const probeTicket = [probe.trim(), here].filter(Boolean).join("\n");
  const importSay = describeImport;
  const probed = useMemo(
    () => (probe.trim() ? pickSagaLore(cards, [], probeTicket).cards : []),
    [cards, probeTicket, probe],
  );
  const hitIds = new Set(probed.map((c) => c.id));

  const needle = q.trim();
  const shown = cards.filter((c) => {
    if (cat !== "all" && c.category !== cat) return false;
    if (!needle) return true;
    return (
      c.title.includes(needle) ||
      (c.content || "").includes(needle) ||
      (c.keys || []).some((k) => k.includes(needle))
    );
  });
  const sorted = [...shown].sort((a, b) => {
    // 待确认的沉底：它们压根不进提示词，混在能用的卡中间只会让人以为"世界就这样"
    const pa = a.reviewStatus === "pending" ? 1 : 0;
    const pb = b.reviewStatus === "pending" ? 1 : 0;
    if (pa !== pb) return pa - pb;
    const ha = hitIds.has(a.id) ? 0 : 1;
    const hb = hitIds.has(b.id) ? 0 : 1;
    if (ha !== hb) return ha - hb;
    const ra = a.depth <= 2 ? 0 : 1;
    const rb = b.depth <= 2 ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return a.title.localeCompare(b.title, "zh");
  });

  if (loading) return <Empty text="正在翻开世界…" />;
  if (error) return <Empty text={error} />;
  if (!data) return <Empty text="暂无世界素材" />;

  const open = cards.find((c) => c.id === openId) || null;

  return (
    <div className="nv-panel">
      <div className="nv-stage">
        <div className="nv-stage-row">
          <span className="nv-stage-k">世界素材</span>
          <span className="nv-stage-v">{cards.length} 条</span>
          <span className="nv-mat-kpi">
            每轮都带 {residentN} · 提到才带 {approved.length - residentN}
            {pendingN > 0 ? ` · 待定 ${pendingN}` : ""}
          </span>
        </div>
        {/* 一行说清它是什么。旧版三行里有一句「位置有限，骨相才配常驻」——
            「骨相」是行话，玩家不知道那是"地理/势力/力量体系"的意思，等于没说。 */}
        <p className="nv-stage-note">
          作者写好的设定都在这儿。改哪一条，下一轮 AI 就按哪一条来。
        </p>
      </div>

      {/* 老存档的账本只有游玩中自动登记的几张，作者那一整本还没搬进来——
          这里必须说清楚：否则玩家改不到看不见的那些，还以为世界就这么大。 */}
      {data.seeded === false && (data.seedable || 0) > 0 && (
        <div className="nv-mat-miss">
          <p>
            还有 <em>{data.seedable}</em> 条作者写好的设定没搬进来（现在这张表只有游玩中自动登记的）。
          </p>
          <button
            disabled={busy === "import"}
            onClick={() => act({ action: "importMaterials" }, "import", importSay)}
          >
            全部搬进来
          </button>
        </div>
      )}

      {/* ② 召回预览：收成一行。点开才占位置——它不是门面，是验证工具 */}
      <div className="nv-mat-probe">
        <button
          className="nv-mat-probe-toggle"
          onClick={() => setProbeOpen((v) => !v)}
          aria-expanded={probeOpen}
        >
          <span className="nv-mat-probe-k">会带哪几条</span>
          <span className="nv-mat-probe-lead">
            {probe.trim() && !probeOpen ? `已试「${probe.trim()}」` : "输入试探内容"}
          </span>
          <span className="nv-mat-probe-caret">{probeOpen ? "收起" : "试试"}</span>
        </button>
        {probeOpen && (
          <div className="nv-mat-probe-body">
            <input
              className="nv-input"
              value={probe}
              placeholder="比如：我去北门城楼"
              autoFocus
              onChange={(e) => setProbe(e.target.value)}
            />
            {probe.trim() ? (
              probed.length === 0 ? (
                <p className="nv-mat-probe-out">一条都不命中——本轮只会带每轮都带的设定。换个具体的名字试试。</p>
              ) : (
                <p className="nv-mat-probe-out">
                  <em>{probed.length} 条</em>
                  {probed.slice(0, 8).map((c) => (
                    <span key={c.id} className="nv-mat-chip">{c.title}</span>
                  ))}
                  {probed.length > 8 && <span className="nv-mat-chip">…</span>}
                </p>
              )
            ) : null}
          </div>
        )}
      </div>

      {/* ③ 工具行 */}
      <div className="nv-mat-tools">
        <input
          className="nv-input"
          value={q}
          placeholder="搜名字 / 正文 / 关键词"
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className="nv-mat-sel"
          value={cat}
          onChange={(e) => setCat(e.target.value as WorldCategory | "all")}
          aria-label="按类别筛选"
        >
          <option value="all">全部类别</option>
          {ALL_WORLD_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {shortCat(c)}（{cards.filter((x) => x.category === c).length}）
            </option>
          ))}
        </select>
      </div>

      {err && <p className="nv-err">{err}</p>}
      {note && <p className="nv-mat-note">{note}</p>}

      {cards.length === 0 ? (
        <Empty text="还没有素材。点上面「再导一次」把作者写的设定搬进来。" />
      ) : sorted.length === 0 ? (
        <Empty text="没有匹配的条目。清掉搜索词或换个别类看看。" />
      ) : (
        <div className="nv-mat-list">
          {sorted.map((c) => {
            const on = c.id === openId;
            const hit = hitIds.has(c.id);
            return (
              <div key={c.id} className={`nv-mat-item${on ? " on" : ""}${c.reviewStatus === "pending" ? " pend" : ""}${c.enabled ? "" : " off"}`}>
                <button className="nv-mat-row" onClick={() => toggleOpen(c)}>
                  <span className="nv-mat-t">{c.title}</span>
                  <span className="nv-mat-cat">{shortCat(c.category)}</span>
                  <span className={`nv-mat-d${c.depth <= 2 ? " res" : ""}`}>{c.depth <= 2 ? "每轮" : "提到"}</span>
                  {/* 「会带」而不是「命中」：每轮都带的卡这轮会被带，不代表这轮提到了它。
                      标"命中"会让八条常驻都亮红标，玩家以为句句都在提这些名字。 */}
                  {hit && <span className="nv-mat-hit">用上</span>}
                  {c.reviewStatus === "pending" && <span className="nv-mat-pend">待定</span>}
                </button>

                {on && (
                  <div className="nv-mat-edit">
                    <label className="nv-mat-field">
                      <span>名</span>
                      <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                    </label>
                    <label className="nv-mat-field">
                      <span>类</span>
                      <select
                        value={draft.category}
                        onChange={(e) => setDraft({ ...draft, category: e.target.value as WorldCategory })}
                      >
                        {ALL_WORLD_CATEGORIES.map((c2) => (
                          // 去掉 emoji：纸本里一排彩色符号比字还抢眼，版式会散
                          <option key={c2} value={c2}>
                            {WORLD_CATEGORY_LABELS[c2].replace(/^\S+\s*/, "")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="nv-mat-field">
                      <span>词</span>
                      <input
                        value={draft.keys}
                        placeholder="触发词，用、分隔"
                        onChange={(e) => setDraft({ ...draft, keys: e.target.value })}
                      />
                    </label>
                    <textarea
                      className="nv-mat-body"
                      rows={5}
                      value={draft.content}
                      placeholder="该条目的内容。叙事会据此理解世界。"
                      onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                    />
                    <div className="nv-mat-btns">
                      <button
                        disabled={busy === c.id}
                        onClick={() =>
                          act(
                            {
                              action: "patchCard",
                              id: c.id,
                              patch: {
                                title: draft.title.trim(),
                                category: draft.category,
                                content: draft.content,
                                keys: draft.keys.split(/[、,，\s]+/).filter(Boolean),
                              },
                            },
                            c.id,
                            "改好了，下一轮就按这条来。",
                          )
                        }
                      >
                        存
                      </button>
                      <button
                        disabled={busy === c.id}
                        onClick={() =>
                          act(
                            { action: "patchCard", id: c.id, patch: { depth: c.depth <= 2 ? 3 : 2 } },
                            c.id,
                            c.depth <= 2 ? "改成提到才带：正文写到才用。" : "改成每轮都带：每轮都进提示词。",
                          )
                        }
                        title="每轮携带：始终注入；按需携带：正文提及时注入。"
                      >
                        {c.depth <= 2 ? "改提到才带" : "改每轮都带"}
                      </button>
                      <button
                        disabled={busy === c.id}
                        onClick={() =>
                          act({ action: "patchCard", id: c.id, patch: { enabled: !c.enabled } }, c.id, c.enabled ? "停用了。" : "启用了。")
                        }
                      >
                        {c.enabled ? "停用" : "启用"}
                      </button>
                      {c.reviewStatus === "pending" && (
                        <button disabled={busy === c.id} onClick={() => act({ action: "approveCard", id: c.id }, c.id, "确认收录。")}>
                          确认
                        </button>
                      )}
                      <button
                        className="nv-mat-del"
                        disabled={busy === c.id}
                        onClick={() => {
                          if (typeof window !== "undefined" && !window.confirm(`删掉「${c.title}」？这条设定就不会再进正文了。`)) return;
                          setOpenId(null);
                          act({ action: "deleteCard", id: c.id }, c.id, "删了。");
                        }}
                      >
                        删
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 工具动作沉到底部（2026-11-29）：它们是低频动作，摆在统计下面会把列表往下推，
          一屏就看不到几张卡。放在「加一条」旁边，找的时候在同一个地方。 */}
      <div className="nv-mat-acts">
        <button
          disabled={busy === "import"}
          onClick={() => act({ action: "importMaterials" }, "import", importSay)}
          title="把作者写的世界书条目和表格行再搬一次进来（只补空白，不覆盖）"
        >
          再导一次
        </button>
        {pendingN > 0 && (
          <button disabled={busy === "approve"} onClick={() => act({ action: "bulkApprove" }, "approve", "全部确认了。")}>
            全确认（{pendingN}）
          </button>
        )}
      </div>

      <div className="nv-add-row">
        <input
          className="nv-input"
          value={newCard}
          placeholder="新增条目（名称即可，分类自动判定）"
          onChange={(e) => setNewCard(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
            const t = newCard.trim();
            if (!t) return;
            setNewCard("");
            act({ action: "addCard", title: t, category: cat === "all" ? undefined : cat }, "new", "加好了。");
          }}
        />
      </div>
    </div>
  );
}
