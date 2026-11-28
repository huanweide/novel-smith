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
}

function useLedger(sagaId: string, refreshKey?: number) {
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
function Sect({ title, extra, children }: { title: string; extra?: string; children?: React.ReactNode }) {
  return (
    <div className="nv-sect">
      <p className="nv-sect-h">{title}{extra && <span>　{extra}</span>}</p>
      {children}
    </div>
  );
}

function Empty({ text }: { text: string }) {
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

  const act = async (body: Record<string, unknown>, key?: string) => {
    setBusy(key || "act");
    setErr(null);
    try { await patch(body); } catch (e: any) { setErr(e?.message || "操作失败"); }
    finally { setBusy(null); }
  };

  if (loading) return <Empty text="正在翻开叙事账本…" />;
  if (error) return <Empty text={error} />;
  if (!data) return <Empty text="暂无叙事账本" />;

  const { ledger, stage, summary } = data;
  const mains = ledger.storylines.filter((s) => s.type === "main");
  const sides = ledger.storylines.filter((s) => s.type === "side");
  const selected = ledger.storylines.find((s) => s.id === selectedId) || mains[0] || ledger.storylines[0] || null;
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
          <Sect title="故事线" extra={`${mains.length} 主线 · ${sides.length} 支线`}>
            {ledger.storylines.length === 0 ? (
              <Empty text="还没有故事线。你做过的事会自动长成一条线，也可以自己开一条。" />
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
                placeholder="新开一条支线（不写就是不派任务）"
                onChange={(e) => setNewLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newLine.trim()) {
                    act({ action: "createLine", title: newLine.trim(), type: "side" }, "newLine");
                    setNewLine("");
                  }
                }}
              />
            </div>
          </Sect>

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
                    转为{selected.type === "main" ? "支线" : "主线"}
                  </button>
                </div>
                {(() => {
                  const p = computeStorylineProgress(selected);
                  return <p className="nv-hint">要素进度：{p.label}</p>;
                })()}
              </Sect>

              <Sect title="章节时间轴" extra={`${timeline.length} 条`}>
                {timeline.length === 0 ? (
                  <Empty text="时间轴会在你行动时自动记录关键节点——先去做点什么，回来就能看到它长出来。" />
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
                  <Empty text="伏笔、物证、人物备注都可以记在这里——别漏掉自己挖的坑。" />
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
                placeholder="自己埋一条伏笔（写一句想以后收的事）"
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

function LineRow({ line, child, selected, onPick }: { line: SagaStoryline; child?: boolean; selected: boolean; onPick: () => void }) {
  const p = computeStorylineProgress(line);
  return (
    <button className={`nv-line-row${child ? " child" : ""}${selected ? " on" : ""}`} onClick={onPick}>
      <span className="nv-line-type">{LINE_TYPE_LABEL[line.type]}</span>
      <span className="nv-line-title">{line.title}</span>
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
  /**
   * 导入的回执要说人话（2026-11-28）：
   * 「新收 0 条、补全 0 条」和「点了个没反应的按钮」在界面上长得一模一样——
   * 玩家会以为自己点错了，然后反复点。
   */
  const importSay = (r: { added?: number; filled?: number; scanned?: number }) => {
    const added = r?.added ?? 0;
    const filled = r?.filled ?? 0;
    const scanned = r?.scanned ?? 0;
    if (!scanned) return "没找到可搬的素材——这本还没有世界书条目或表格。";
    if (!added && !filled) return `看了 ${scanned} 条素材，都已经在了，没有要补的。`;
    return `新收 ${added} 条${filled ? `、补全 ${filled} 条` : ""}（共看 ${scanned} 条素材）。`;
  };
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
            常驻 {residentN} · 按需 {approved.length - residentN}
            {pendingN > 0 ? ` · 待定 ${pendingN}` : ""}
          </span>
        </div>
        <p className="nv-stage-note">
          作者已经写好的设定都在这里：进游戏那一刻整库搬过来，之后改哪条、下一轮 AI 就用哪条。
          「常驻」每轮都带；「按需」只有正文写到它才带——位置有限，骨相才配常驻。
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

      {/* ② 召回预览：让"会不会被用上"变成看得见的事 */}
      <div className="nv-mat-probe">
        <div className="nv-mat-probe-row">
          <span className="nv-mat-probe-k">会带哪几条</span>
          <input
            className="nv-input"
            value={probe}
            placeholder="写一句你打算做的事，比如「我去天临城北宅」"
            onChange={(e) => setProbe(e.target.value)}
          />
        </div>
        {probe.trim() ? (
          probed.length === 0 ? (
            <p className="nv-mat-probe-out">一条都不命中——本轮只会带常驻设定。换个具体的名字试试。</p>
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
                  <span className={`nv-mat-d${c.depth <= 2 ? " res" : ""}`}>{c.depth <= 2 ? "常驻" : "按需"}</span>
                  {/* 「会带」而不是「命中」：常驻的卡这轮会被带，不代表这轮提到了它。
                      标"命中"会让八条常驻都亮红标，玩家以为句句都在提这些名字。 */}
                  {hit && <span className="nv-mat-hit">会带</span>}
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
                      placeholder="这条设定是什么？写清「是什么」就够，AI 自己会用它。"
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
                            c.depth <= 2 ? "改成按需：提到才带。" : "改成常驻：每轮都带。",
                          )
                        }
                        title="常驻每轮都进提示词；按需只有正文写到才进。位置有限，别让太多东西常驻。"
                      >
                        {c.depth <= 2 ? "改按需" : "改常驻"}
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

      <div className="nv-add-row">
        <input
          className="nv-input"
          value={newCard}
          placeholder="加一条自己的设定（名字就够，类别自动归）"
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
