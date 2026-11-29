"use client";

/**
 * 游戏本 · 故事线工作台（2026-11-29）
 *
 * 用户原话：「我让你学的是这个前端到后端……小说模块模式很多闪光点可复用模块，
 * 请你细致 1:1 复刻即可」——配图是小说模式的「故事线工作台」模态：
 *   头部：图标 + 标题 + 右侧「生成中… 10%」+ ✕
 *   左栏：树（主线 › 支线），空态是「还没有故事线 / 让 AI 基于你的大纲自动规划…」
 *   右栏：未选时只有一句「请选择左侧故事线以查看详情」，选中后四个页签
 *
 * 所以这一版不再把故事线塞在 392px 的抽屉里（那里只放得下一列），
 * 改成同款两栏模态。**照抄的是结构与交互**（两栏、四页签、空态文案、
 * 生成中态、按钮按下缩一档），配色仍走游戏本的纸本朱墨——
 * 用户另一条硬规矩：「前端不要花里胡哨，每样东西都要有理由」。
 *
 * 数据与动作完全复用叙事账本（/api/game/saga/[id]/narrative），
 * 没有第二套真相：
 *   draftLines → 草稿（不落库）→ 留下才 createLine
 */

import { useEffect, useMemo, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Icon } from "@/components/ui/icons";
import {
  EVENT_KIND_LABEL,
  LINE_STATUS_LABEL,
  LINE_STYLE_HINT,
  LINE_STYLE_LABEL,
  LINE_TYPE_LABEL,
  type SagaLineEvent,
  type SagaLineStyle,
} from "@/core/game/narrative/types";
import { computeStorylineProgress } from "@/core/game/narrative/storyline";
import { sortLinesForWorkbench } from "@/core/game/narrative/grow";
import {
  CAUSAL_STATUS_LABEL,
  collectCausalItems,
  isOpenCausal,
  type CausalItem,
} from "@/core/game/narrative/causal-view";
import { Empty, LineRow, Sect, useLedger } from "./NarrativePanels";

interface Props {
  sagaId: string;
  open: boolean;
  onClose: () => void;
  /** 每轮结束后父级 load() 会递增，用来触发重新拉取 */
  refreshKey?: number;
  /**
   * 从抽屉某个入口进来时落在哪个页签（2026-11-29）。
   * 抽屉的「因果」页只留一句统计 + 入口，点进来就该直接看到因果，
   * 而不是先落到总纲再让人自己找。
   */
  initialTab?: Tab;
}

type Tab = "elements" | "timeline" | "clues" | "causal";
const TABS: Array<[Tab, string]> = [
  ["elements", "总纲"],
  ["timeline", "时间轴"],
  ["clues", "线索"],
  ["causal", "因果"],
];

const ELEMENT_LABELS: Record<string, string> = {
  origin: "起因", process: "经过", result: "结果",
  desire: "欲望", obstacle: "阻碍", action: "行动", twist: "意外", turn: "转折", ending: "结局",
};

const STYLE_ORDER: SagaLineStyle[] = ["core", "weave", "slow"];

interface Draft {
  title: string;
  description: string;
  type: "main" | "side";
  visibility: "open" | "hidden";
  cast?: string[];
  elements?: Record<string, string>;
  beats?: Array<{ title: string; content?: string }>;
}

export function StoryWorkbench({ sagaId, open, onClose, refreshKey, initialTab }: Props) {
  const { data, loading, error, patch } = useLedger(sagaId, refreshKey);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab || "elements");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [newLine, setNewLine] = useState("");
  const [clue, setClue] = useState("");
  const [draftOpen, setDraftOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftBusy, setDraftBusy] = useState(false);
  /** 线的走法（2026-11-29）：与设置里那些世界开关同一处存储，工作台直接改 */
  const [lineStyle, setLineStyle] = useState<SagaLineStyle>("core");
  const [styleBusy, setStyleBusy] = useState(false);
  /** 已完结的线收在底部（用户：「完成的收录掉放后面」） */
  const [doneOpen, setDoneOpen] = useState(false);
  /**
   * 因果（2026-11-29）：能自己记一颗因，也能把它生成故事线。
   * 输入分开三个字段而不是一个文本框——「涉及谁」是分组与开线的标题来源，
   * 混在描述里就得靠猜。
   */
  const [seedSubject, setSeedSubject] = useState("");
  const [seedDesc, setSeedDesc] = useState("");
  const [causalDoneOpen, setCausalDoneOpen] = useState(false);
  const [seedMsg, setSeedMsg] = useState<string | null>(null);
  /**
   * 把「只有标题的线」填清楚（2026-11-29 用户：
   * 「有 ai 填充的 ui，能够把故事填充清楚，而不是单独建立个标题」）。
   * 先出预览（不落库），玩家点了「写入」才补空白。
   */
  const [fillBusy, setFillBusy] = useState(false);
  const [fillLineId, setFillLineId] = useState("");
  const [fillDetail, setFillDetail] = useState<{
    description?: string;
    cast?: string[];
    elements?: Record<string, string>;
    beats?: Array<{ title: string; content?: string }>;
  } | null>(null);
  const [fillMsg, setFillMsg] = useState<string | null>(null);

  useEffect(() => {
    if (data?.lineStyle) setLineStyle(data.lineStyle);
  }, [data?.lineStyle]);

  const pickStyle = async (next: SagaLineStyle) => {
    if (next === lineStyle || styleBusy) return;
    const prev = lineStyle;
    setLineStyle(next);
    setStyleBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world: { lineStyle: next } }),
      });
      if (!res.ok) throw new Error("没存上——再点一次");
    } catch (e: any) {
      setLineStyle(prev);
      setErr(e?.message || "没存上");
    } finally {
      setStyleBusy(false);
    }
  };

  const act = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    setErr(null);
    try {
      await patch(body);
    } catch (e: any) {
      setErr(e?.message || "操作失败");
    } finally {
      setBusy(null);
    }
  };

  /** 起线草稿：调一次模型，不落库——玩家不点「留下」，这些线不会吃后续事件 */
  const genDrafts = async () => {
    setDraftBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/narrative`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "draftLines", brief: brief.trim() }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) throw new Error(j?.error || "没起出来");
      const list: Draft[] = Array.isArray(j.drafts) ? j.drafts : [];
      setDrafts(list);
      if (list.length === 0) setErr("这次没想出可用的线——换个说法再试，或自己开一条。");
    } catch (e: any) {
      setErr(e?.message || "没起出来");
    } finally {
      setDraftBusy(false);
    }
  };

  const ledger = data?.ledger;
  const openLines = useMemo(() => (ledger?.storylines || []).filter((s) => s.visibility !== "hidden"), [ledger]);
  const hiddenLines = useMemo(() => (ledger?.storylines || []).filter((s) => s.visibility === "hidden"), [ledger]);
  /**
   * 活跃的在前、已完结的收在后面（2026-11-29 用户：「完成的收录掉放后面」）。
   * 排序在纯函数里做，工作台只负责画——两处各排一次必漂。
   */
  const sortedOpen = useMemo(() => sortLinesForWorkbench(openLines), [openLines]);
  const activeOpen = sortedOpen.filter((s) => s.status === "active");
  const doneOpenLines = sortedOpen.filter((s) => s.status !== "active");
  const mains = activeOpen.filter((s) => s.type === "main");
  const sides = activeOpen.filter((s) => s.type === "side");
  const hiddenActive = hiddenLines.filter((s) => s.status === "active");
  const hiddenDone = hiddenLines.filter((s) => s.status !== "active");
  const selected = (ledger?.storylines || []).find((s) => s.id === selectedId) || null;
  /**
   * 因果与伏笔合成一份（2026-11-29）。
   * 以前这里只有 splitCausality（种子），伏笔五状态是另一套、且界面已经没了；
   * 现在同一条因只出现一次，状态取同源伏笔，归线按 lineId。
   */
  const causalItems = useMemo(
    () => collectCausalItems(ledger?.commitments, data?.causality as any, ledger?.storylines),
    [ledger, data?.causality],
  );
  const causalOpen = causalItems.filter(isOpenCausal);
  const causalDone = causalItems.filter((i) => !isOpenCausal(i));
  /** 归到当前选中这条线的 */
  const causalHere = selected ? causalOpen.filter((i) => i.lineId === selected.id) : [];
  /** 归到别的线的（换条线才看得到，不在这里堆） */
  const causalElsewhere = causalOpen.filter((i) => i.lineId && i.lineId !== selected?.id);
  /** 未归线：可以开成新线，也可以挂到当前这条线上 */
  const causalUnlined = causalOpen.filter((i) => !i.lineId);

  const addSeed = async () => {
    const subject = seedSubject.trim();
    const description = seedDesc.trim();
    if (!subject || description.length < 2) {
      setErr("写清「涉及谁」和「是什么事」——两样都要有。");
      return;
    }
    setBusy("seed");
    setErr(null);
    setSeedMsg(null);
    try {
      await patch({
        action: "addSeed",
        subject,
        description,
        ...(selected ? { lineId: selected.id } : {}),
      });
      setSeedSubject("");
      setSeedDesc("");
      setSeedMsg(selected ? "已记录，归入本条线" : "已记录，尚未归线");
      setTab("causal");
    } catch (e: any) {
      setErr(e?.message || "没记上");
    } finally {
      setBusy(null);
    }
  };

  const seedToLine = async (item: CausalItem) => {
    setBusy(`line-${item.id}`);
    setErr(null);
    setSeedMsg(null);
    try {
      const r: any = await patch({ action: "seedToLine", id: item.id, title: item.subject });
      setSeedMsg(r?.reused ? `《${item.subject}》已存在，因果已归入该线` : `已生成故事线《${item.subject}》`);
      if (r?.lineId) setSelectedId(String(r.lineId));
    } catch (e: any) {
      setErr(e?.message || "没开成");
    } finally {
      setBusy(null);
    }
  };

  const linkSeed = async (item: CausalItem) => {
    if (!selected) return;
    setBusy(`link-${item.id}`);
    setErr(null);
    try {
      await patch({ action: "linkSeedToLine", id: item.id, lineId: selected.id });
      setSeedMsg(`已归入《${selected.title}》`);
    } catch (e: any) {
      setErr(e?.message || "没挂上");
    } finally {
      setBusy(null);
    }
  };

  const closeSeed = async (item: CausalItem) => {
    setBusy(`close-${item.id}`);
    setErr(null);
    try {
      await patch({ action: "closeSeed", id: item.id });
      setSeedMsg("已标记为已了结");
    } catch (e: any) {
      setErr(e?.message || "没销成");
    } finally {
      setBusy(null);
    }
  };

  /** 一条因果的样子：本线的、没归线的、已了的、记在别线上的，共用这一套 */
  const causalRow = (it: CausalItem, actions: boolean) => (
    <div className="nv-causal-row" key={it.id}>
      <p className="nv-causal-top">
        <em className={`nv-causal-st ${it.status}`}>{CAUSAL_STATUS_LABEL[it.status]}</em>
        <span className="nv-causal-sub">关于「{it.subject}」</span>
        {it.lineTitle && it.lineTitle !== it.subject && it.lineId !== selected?.id && (
          <span className="nv-causal-line">{it.lineTitle}</span>
        )}
        {it.triggeredBy === "player" && <span className="nv-causal-by">手标</span>}
      </p>
      <p className="nv-causal-desc">{it.description}</p>
      {actions && (
        <div className="nv-seed-acts">
          {it.hasSeed && !it.lineId && (
            <button disabled={busy !== null} onClick={() => void seedToLine(it)}>
              生成故事线
            </button>
          )}
          {it.hasSeed && !it.lineId && selected && (
            <button disabled={busy !== null} onClick={() => void linkSeed(it)}>
              归入本条线
            </button>
          )}
          {it.hasSeed && (
            <button disabled={busy !== null} onClick={() => void closeSeed(it)}>
              标记已了
            </button>
          )}
        </div>
      )}
    </div>
  );

  /**
   * 因果页签（2026-11-29）。
   *
   * 抽成变量而不是留在「选中某条线」的分支里，因为它必须能脱离选中存在：
   * 从抽屉「因果」入口进来时玩家还没选线，但「未归线因」和「记一颗因」
   * 必须立刻能用——不然点进来看到的是一句「从左侧选择一条故事线」，
   * 而左侧根本没有一条为这颗因存在的线。
   */
  const causalPane = (
    <Sect title="因果与伏笔" extra={`${causalOpen.length} 未了结 · ${causalDone.length} 已了结`}>
      <p className="nv-hint">
        因果可仅作记录，亦可生成故事线；生成后纳入该线时间轴。
      </p>

      {selected && (
        <>
          <p className="nv-wb-group">本条线的因果</p>
          {causalHere.length === 0 ? (
            <Empty text="本条线暂无未了结的因果。" />
          ) : (
            causalHere.map((it) => causalRow(it, true))
          )}
        </>
      )}

      {causalUnlined.length > 0 && (
        <>
          <p className="nv-wb-group">未归线</p>
          {causalUnlined.map((it) => causalRow(it, true))}
        </>
      )}

      {causalElsewhere.length > 0 && (
        <>
          <p className="nv-wb-group">
            {selected ? `归入其他线 · ${causalElsewhere.length}` : `已归线 · ${causalElsewhere.length}`}
          </p>
          {causalElsewhere.map((it) => causalRow(it, true))}
        </>
      )}

      {causalOpen.length === 0 && causalDone.length === 0 && (
        <Empty text="暂无未了结的因果。" />
      )}

      <div className="nv-add-row nv-seed-add">
        <input
          className="nv-input"
          value={seedSubject}
          placeholder="涉及人物、势力或地点"
          onChange={(e) => setSeedSubject(e.target.value)}
        />
        <input
          className="nv-input"
          value={seedDesc}
          placeholder={selected ? "事由，保存后归入本条线" : "事由，可暂不归线"}
          onChange={(e) => setSeedDesc(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void addSeed();
          }}
        />
        <button disabled={busy !== null} onClick={() => void addSeed()}>
          记录因果
        </button>
      </div>
      {seedMsg && <p className="nv-hint">{seedMsg}</p>}

      {causalDone.length > 0 && (
        <button className="nv-wb-done" onClick={() => setCausalDoneOpen((v) => !v)}>
          {causalDoneOpen ? "收起已了结" : `已了结 ${causalDone.length} 条 · 展开`}
        </button>
      )}
      {causalDoneOpen && causalDone.map((it) => causalRow(it, false))}
    </Sect>
  );

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    // 换了选中的线就把上一条的填充预览丢掉——否则会把 A 的要素写到 B 上
    setFillDetail(null);
    setFillMsg(null);
  }, [selectedId]);

  const genFill = async () => {
    if (!selected) return;
    setFillBusy(true);
    setErr(null);
    setFillMsg(null);
    try {
      const r: any = await patch({ action: "draftLineDetail", lineId: selected.id });
      if (!r?.detail) throw new Error(r?.error || "这次没补出来——换个说法再试");
      setFillLineId(selected.id);
      setFillDetail(r.detail);
    } catch (e: any) {
      setErr(e?.message || "没补出来");
    } finally {
      setFillBusy(false);
    }
  };

  const applyFill = async () => {
    if (!fillDetail || !fillLineId) return;
    setFillBusy(true);
    setErr(null);
    try {
      const r: any = await patch({ action: "applyLineDetail", lineId: fillLineId, detail: fillDetail });
      const filled: string[] = Array.isArray(r?.filled) ? r.filled : [];
      setFillMsg(
        filled.length
          ? `补上了：${filled.map((f) => ELEMENT_LABELS[f] || f).join("、")}`
          : "这条线该有的都写着了，没有空白要补",
      );
      setFillDetail(null);
    } catch (e: any) {
      setErr(e?.message || "写入失败");
    } finally {
      setFillBusy(false);
    }
  };

  const timeline: SagaLineEvent[] = selected
    ? selected.events.filter((e) => e.kind !== "CLUE").sort((a, b) => a.position - b.position)
    : [];
  const clues = selected ? selected.events.filter((e) => e.kind === "CLUE") : [];
  const elementKeys = selected?.type === "main"
    ? ["origin", "process", "result"]
    : ["desire", "obstacle", "action", "result", "twist", "turn", "ending"];

  return (
    <Modal
      open={open}
      onClose={onClose}
      bare
      labelledBy="game-wb-title"
      panelClassName="nv-wb w-full max-w-[min(1180px,96vw)] h-[92vh] flex flex-col overflow-hidden"
    >
      {/* 头部：与小说工作台同构——左标题、右生成 + 关闭 */}
      <div className="nv-wb-head">
        <h2 id="game-wb-title" className="nv-wb-title">
          <Icon name="bookmarked" size={17} /> 故事线工作台
        </h2>
        <div className="nv-wb-head-acts">
          <button
            className="nv-wb-gen"
            disabled={draftBusy}
            onClick={() => setDraftOpen(true)}
            title="给一句话要求（如：一条暗线，京城皇权争夺），让 AI 把要素、人物、脉络一起补全"
          >
            {draftBusy ? (
              <>
                <Icon name="loader" size={13} className="animate-spin" /> 生成中…
              </>
            ) : (
              <>
                <Icon name="bot" size={13} /> AI 生成故事线
              </>
            )}
          </button>
          <button className="nv-wb-x" onClick={onClose} aria-label="关闭" title="关闭">
            <Icon name="x" size={15} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="nv-wb-empty">正在翻开叙事账本…</div>
      ) : error ? (
        <div className="nv-wb-empty">{error}</div>
      ) : (
        <div className="nv-wb-body">
          {/* 左栏：树 + 建线。空态文案照小说工作台 */}
          <aside className="nv-wb-left">
            {/* 线的走法（2026-11-29）：只决定引擎开新线的门槛，不影响正文 */}
            <div className="nv-wb-style">
              <p className="nv-wb-style-h">线的走法</p>
              <div className="nv-wb-style-opts">
                {STYLE_ORDER.map((k) => (
                  <button
                    key={k}
                    className={lineStyle === k ? "on" : ""}
                    disabled={styleBusy}
                    onClick={() => void pickStyle(k)}
                    title={LINE_STYLE_HINT[k]}
                  >
                    {LINE_STYLE_LABEL[k]}
                  </button>
                ))}
              </div>
              <p className="nv-wb-style-hint">{LINE_STYLE_HINT[lineStyle]}</p>
            </div>
            {ledger && ledger.storylines.length === 0 ? (
              <div className="nv-wb-zero">
                <span className="nv-wb-zero-ico"><Icon name="bookmarked" size={22} /></span>
                <p className="nv-wb-zero-t">还没有故事线</p>
                <p className="nv-wb-zero-d">
                  让 AI 根据已经发生的事，提几条可以记成线的。
                  它不一定与主角有关——也可能是主角一直不知道的暗线。
                </p>
                <button className="nv-wb-zero-btn" disabled={draftBusy} onClick={() => { setDraftOpen(true); void genDrafts(); }}>
                  {draftBusy ? "生成中…" : "AI 自动生成"}
                </button>
              </div>
            ) : (
              <div className="nv-wb-tree">
                {mains.map((m) => (
                  <div key={m.id}>
                    <LineRow line={m} selected={selectedId === m.id} onPick={() => { setSelectedId(m.id); }} />
                    {sides.filter((s) => s.parentId === m.id).map((s) => (
                      <LineRow key={s.id} line={s} child selected={selectedId === s.id} onPick={() => { setSelectedId(s.id); }} />
                    ))}
                  </div>
                ))}
                {sides.filter((s) => !mains.some((m) => m.id === s.parentId)).map((s) => (
                  <LineRow key={s.id} line={s} child selected={selectedId === s.id} onPick={() => { setSelectedId(s.id); }} />
                ))}
                {data?.canSeeHidden && hiddenActive.length > 0 && (
                  <>
                    <p className="nv-wb-group">暗线 · 仅上帝视角可见</p>
                    {hiddenActive.map((s) => (
                      <LineRow key={s.id} line={s} selected={selectedId === s.id} onPick={() => { setSelectedId(s.id); }} />
                    ))}
                  </>
                )}
                {/* 已完结的收在底部（2026-11-29）：不删、不抢正在走的线的位置 */}
                {doneOpenLines.length + hiddenDone.length > 0 && (
                  <>
                    <button className="nv-wb-done" onClick={() => setDoneOpen((x) => !x)}>
                      {doneOpen ? "收起已完结" : `已完结 ${doneOpenLines.length + hiddenDone.length} 条`}
                    </button>
                    {doneOpen &&
                      [...doneOpenLines, ...(data?.canSeeHidden ? hiddenDone : [])].map((s) => (
                        <LineRow
                          key={s.id}
                          line={s}
                          selected={selectedId === s.id}
                          onPick={() => { setSelectedId(s.id); }}
                        />
                      ))}
                  </>
                )}
              </div>
            )}

            <div className="nv-wb-newline">
              <input
                className="nv-input"
                value={newLine}
                placeholder="新建故事线，例：盐铁改制"
                onChange={(e) => setNewLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  const t = newLine.trim();
                  if (!t) return;
                  setNewLine("");
                  void act({ action: "createLine", title: t, type: "side", visibility: "open" }, "newLine");
                }}
              />
            </div>

            {/* 草稿：一句话要求 → 候选卡 → 留下/不要 */}
            {draftOpen && (
              <div className="nv-wb-draft">
                <div className="nv-wb-draft-row">
                  <input
                    className="nv-input"
                    value={brief}
                    placeholder="描述期望的故事线，如：暗线，京城皇权争夺"
                    onChange={(e) => setBrief(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !draftBusy) { e.preventDefault(); void genDrafts(); } }}
                  />
                  <button className="nv-wb-mini" disabled={draftBusy} onClick={() => void genDrafts()}>
                    {draftBusy ? "…" : "起线"}
                  </button>
                </div>
                {drafts.map((d, i) => (
                  <div className="nv-wb-draft-card" key={`${d.title}-${i}`}>
                    <p className="nv-wb-draft-t">
                      {d.title}
                      <span>{d.type === "main" ? "主线" : "旁线"} · {d.visibility === "hidden" ? "暗" : "明"}</span>
                    </p>
                    {d.description && <p className="nv-wb-draft-d">{d.description}</p>}
                    {/* 第一条路要的东西（2026-11-29）：要素 / 涉及人物 / 发展脉络，不写结局 */}
                    {!!d.cast?.length && (
                      <p className="nv-wb-draft-cast">人物：{d.cast.join("、")}</p>
                    )}
                    {!!d.elements && Object.keys(d.elements).length > 0 && (
                      <ul className="nv-wb-draft-el">
                        {Object.entries(d.elements).map(([k, v]) => (
                          <li key={k}><em>{ELEMENT_LABELS[k] || k}</em>{v}</li>
                        ))}
                      </ul>
                    )}
                    {!!d.beats?.length && (
                      <p className="nv-wb-draft-beats">脉络：{d.beats.map((b) => b.title).join(" → ")}</p>
                    )}
                    <div className="nv-wb-draft-acts">
                      <button
                        disabled={busy !== null}
                        onClick={async () => {
                          await act({
                            action: "createLine",
                            title: d.title,
                            type: d.type,
                            description: d.description,
                            visibility: d.visibility,
                            origin: "ai",
                            elements: d.elements || {},
                            cast: d.cast || [],
                            beats: d.beats || [],
                          }, `d${i}`);
                          setDrafts((prev) => prev.filter((_, k) => k !== i));
                        }}
                      >
                        留下
                      </button>
                      <button disabled={busy !== null} onClick={() => setDrafts((prev) => prev.filter((_, k) => k !== i))}>
                        不要
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>

          {/* 右栏：未选一句提示；选中后四页签。因果例外——它不依赖选中（见 causalPane） */}
          <section className="nv-wb-right">
            {!selected && tab !== "causal" ? (
              <div className="nv-wb-pick">请选择左侧故事线以查看详情</div>
            ) : !selected ? (
              causalPane
            ) : (
              <>
                <div className="nv-wb-detail-head">
                  <div className="min-w-0">
                    <p className="nv-wb-detail-t">
                      {selected.title}
                      {selected.visibility === "hidden" && <em>暗</em>}
                    </p>
                    <p className="nv-wb-detail-m">
                      {LINE_TYPE_LABEL[selected.type]} · {LINE_STATUS_LABEL[selected.status]} · {selected.events.length} 条记录
                      {selected.description ? ` · ${selected.description}` : ""}
                    </p>
                  </div>
                </div>

                <div className="nv-wb-tabs">
                  {TABS.map(([k, label]) => (
                    <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>
                  ))}
                </div>

                {err && <p className="nv-err">{err}</p>}

                {tab === "elements" && (
                  <Sect title="总纲" extra={selected.type === "main" ? "三要素" : "七要素"}>
                    <div className="nv-elems">
                      {elementKeys.map((k) => {
                        const v = selected.sevenElements?.[k] || "";
                        return (
                          <div className="nv-elem" key={k}>
                            <span className="nv-elem-k">{ELEMENT_LABELS[k]}</span>
                            <span className={`nv-elem-v${v ? "" : " empty"}`}>{v || "待长出来"}</span>
                          </div>
                        );
                      })}
                    </div>
                    {!!selected.cast?.length && (
                      <p className="nv-wb-cast">涉及人物：{selected.cast.join("、")}</p>
                    )}
                    {!!selected.beats?.length && (
                      <div className="nv-wb-beats">
                        <p className="nv-wb-beats-h">发展脉络<em>还没发生 · 只给走向，不写结局</em></p>
                        <ol>
                          {selected.beats.map((b, i) => (
                            <li key={i}>{b.title}{b.content ? `——${b.content}` : ""}</li>
                          ))}
                        </ol>
                      </div>
                    )}
                    <div className="nv-wb-acts">
                      {selected.status === "active" && (
                        <button disabled={fillBusy || busy !== null} onClick={() => void genFill()}>
                          {fillBusy ? "正在补…" : "AI 补全本条线"}
                        </button>
                      )}
                      {selected.status === "active" && (
                        <button disabled={busy !== null} onClick={() => void act({ action: "completeLine", lineId: selected.id }, "done")}>
                          标记完结并回填要素
                        </button>
                      )}
                      <button
                        disabled={busy !== null}
                        onClick={() => void act({ action: "switchLineType", lineId: selected.id, type: selected.type === "main" ? "side" : "main" }, "type")}
                      >
                        转为{selected.type === "main" ? "旁线" : "主线"}
                      </button>
                      <button
                        disabled={busy !== null}
                        onClick={() => void act({
                          action: "setLineVisibility",
                          lineId: selected.id,
                          visibility: selected.visibility === "hidden" ? "open" : "hidden",
                        }, "vis")}
                      >
                        {selected.visibility === "hidden" ? "转为明线" : "转为暗线"}
                      </button>
                    </div>
                    <p className="nv-hint">要素进度：{computeStorylineProgress(selected).label}</p>

                    {/* AI 填充预览（2026-11-29）：先看，再决定写不写；写入只补空白 */}
                    {fillDetail && fillLineId === selected.id && (
                      <div className="nv-fill">
                        <p className="nv-fill-h">AI 补的内容<em>只补空白，已写的不动</em></p>
                        {fillDetail.description && <p className="nv-fill-d">{fillDetail.description}</p>}
                        {!!fillDetail.cast?.length && (
                          <p className="nv-fill-cast">人物：{fillDetail.cast.join("、")}</p>
                        )}
                        {!!fillDetail.elements && Object.keys(fillDetail.elements).length > 0 && (
                          <ul className="nv-fill-el">
                            {Object.entries(fillDetail.elements).map(([k, v]) => (
                              <li key={k}><em>{ELEMENT_LABELS[k] || k}</em>{v}</li>
                            ))}
                          </ul>
                        )}
                        {!!fillDetail.beats?.length && (
                          <p className="nv-fill-beats">脉络：{fillDetail.beats.map((b) => b.title).join(" → ")}</p>
                        )}
                        <div className="nv-fill-acts">
                          <button disabled={fillBusy} onClick={() => void applyFill()}>
                            {fillBusy ? "写入中…" : "写入"}
                          </button>
                          <button disabled={fillBusy} onClick={() => setFillDetail(null)}>不要</button>
                        </div>
                      </div>
                    )}
                    {fillMsg && <p className="nv-hint">{fillMsg}</p>}
                  </Sect>
                )}

                {tab === "timeline" && (
                  <Sect title="时间轴" extra={`${timeline.length} 条`}>
                    {timeline.length === 0 ? (
                      <Empty text="暂无记录。本轮发生的事将自动归入故事线。" />
                    ) : (
                      <ol className="nv-timeline">
                        {timeline.slice(-30).map((e) => (
                          <li key={e.id}>
                            <span className="nv-tl-k">{EVENT_KIND_LABEL[e.kind]}</span>
                            <span className="nv-tl-t">{e.title || e.content}</span>
                            {e.tag && <em>{e.tag}</em>}
                            <span className="nv-tl-r">第 {e.round} 轮</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </Sect>
                )}

                {tab === "clues" && (
                  <Sect title="线索" extra={`${clues.length} 条`}>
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
                        value={clue}
                        placeholder="记一条线索"
                        onChange={(e) => setClue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                          const t = clue.trim();
                          if (!t) return;
                          setClue("");
                          void act({ action: "addClue", lineId: selected.id, content: t }, "clue");
                        }}
                      />
                    </div>
                  </Sect>
                )}

                {tab === "causal" && causalPane}
              </>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
