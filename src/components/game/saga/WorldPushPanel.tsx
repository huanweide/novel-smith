"use client";

/**
 * 世界推演（独立面板）
 *
 * 用户 2026-11-15 定调：我只是扮演我这个人，正文里不需要写世界。
 * 所以世界的事全部放在这扇「可开可不开」的窗里；关掉时页面上一点世界态都不剩。
 *
 * 数据来源只有两处，都不编：
 *  - 已有轮次（turns）→ 事件 / 故事线 / 回声，全部是确定性投影，刷新重算全等；
 *  - /api/game/scene 的地图格子 → 「谁在此地」，与地图页同源，不另猜在场。
 *
 * 这里没有「叙事者 GM」的模型调用：面板不新增正文、不新建人物、不写第二份世界状态。
 * 玩家能做的两件事：换观察点（纯看）、写一句牵引（复用已有 action 通道）。
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  buildWorldPush, canContact, type RawTurn, type WorldGenre,
} from "@/core/game/world-simulation";

/**
 * 面板与引擎走**同一条链**（2026-11-17）：
 * 推演状态存在游戏会话的 extensions 里，引擎每 N 轮自动走一拍，这里只是它的一个窗口。
 * 上一轮把推演算在 useState 里是错的——刷新就没了，玩家走到那儿正文也不知道。
 */

/** 从 /api/game/world/tick 拿回来的世界态（已按玩家知情过滤） */
interface WorldApiEvent {
  id: string;
  tick: number;
  round: number;
  scope: "local" | "faction" | "global";
  place: string;
  text: string;
  importance: "notable" | "major";
  awareness: "present" | "witness" | "heard";
  source: string;
}
interface WorldApi {
  tick: number;
  every: number;
  events: WorldApiEvent[];
  /** 这一拍刚成真的（POST tick 后才有） */
  fresh?: WorldApiEvent[];
  totals: { all: number; major: number };
  here: Array<{ path: string; value: unknown }>;
  facts: string;
  pending: { intents: number; consequences: number };
  notice?: string;
}

interface PlaceState {
  current?: string;
  known?: string[];
  visits?: Record<string, number>;
}

interface Props {
  sessionId: string | null;
  sagaId: string;
  turns: RawTurn[];
  places: PlaceState;
  /** 牵引：写一句想让故事往哪边偏，走已有的 custom 行动通道 */
  onPull?: (text: string) => void;
  onClose?: () => void;
}

const EVENT_CAP = 50;
const MESSAGE_CAP = 50;

const GENRES: Array<{ key: WorldGenre; label: string }> = [
  { key: "modern", label: "现代" },
  { key: "xianxia", label: "修仙" },
  { key: "wuxia", label: "武侠" },
  { key: "scifi", label: "科幻" },
  { key: "other", label: "未定" },
];

const KIND_LABEL: Record<string, string> = {
  main: "主线", side: "支线", incident: "事例",
};
const STAGE_LABEL: Record<string, string> = {
  seed: "刚起头", growing: "正在长", settled: "暂且静了",
};
const ECHO_LABEL: Record<string, string> = {
  you: "你", world: "世", time: "时", attempt: "回执", inspect: "打量",
};

function Section({ title, hint, count, children }: {
  title: string; hint?: string; count?: number; children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-b border-[var(--nv-border-2)]/60 pb-2.5">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-baseline gap-2 py-2 text-left"
      >
        <span className="font-serif text-[12px] tracking-[0.18em] text-[var(--nv-text-primary)]">{title}</span>
        {typeof count === "number" && <span className="font-mono text-[10px] text-[var(--nv-text-tertiary)]">{count}</span>}
        {hint && <span className="truncate text-[9px] text-[var(--nv-text-muted)]">{hint}</span>}
        <span className="ml-auto text-[10px] text-[var(--nv-text-muted)]">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="space-y-1.5 pb-1">{children}</div>}
    </section>
  );
}

export function WorldPushPanel({ sessionId, sagaId, turns, places, onPull, onClose }: Props) {
  const [genre, setGenre] = useState<WorldGenre>("xianxia");
  const [focus, setFocus] = useState("");
  const [pullText, setPullText] = useState("");
  const [peopleByPlace, setPeopleByPlace] = useState<Record<string, string[]>>({});
  /** 世界态：来自服务端（与引擎自动推演同一份），不是本地模拟 */
  const [world, setWorld] = useState<WorldApi | null>(null);
  const [busy, setBusy] = useState(false);
  /** 种子入口：没有因，世界就长不出东西——这是「好玩」的起点 */
  const [seedMode, setSeedMode] = useState<"intent" | "consequence">("consequence");
  const [seedText, setSeedText] = useState("");

  /**
   * 城里的动静（2026-11-27）：有人给你挂了赏格、立了规矩、记了账，但**没人告诉你**。
   * 只有你走到那个地方，这里才会出现一条「告示墙今天围了几个人」。
   * 想看清写的什么，自己点「凑近看」——这个入口的价值全在"要你主动"。
   */
  const [marks, setMarks] = useState<Array<{ id: string; kind: string; hint: string; notice: string; seen: boolean }>>([]);
  const [openMark, setOpenMark] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!sessionId) { setMarks([]); return; }
    fetch(`/api/game/world/marks?sessionId=${encodeURIComponent(sessionId)}`)
      .then((r) => r.json())
      .then((d) => { if (alive) setMarks(d?.ok ? d.marks || [] : []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [sessionId, turns.length]);

  /** 拉一次世界态（不推进世界）。面板打开、每轮结束后各来一次。 */
  const pullWorld = useCallback(async () => {
    if (!sessionId) { setWorld(null); return; }
    try {
      const r = await fetch(`/api/game/world/tick?sessionId=${encodeURIComponent(sessionId)}`);
      const d = await r.json();
      if (d?.ok) setWorld(d as WorldApi);
    } catch { /* 网络抖动不该让面板崩；下一次轮询会补上 */ }
  }, [sessionId]);

  /** 改世界：tick / seed / setEvery / reset。全部落库——面板不是预览器。 */
  const pushWorld = useCallback(async (body: Record<string, unknown>) => {
    if (!sessionId) return;
    setBusy(true);
    try {
      const r = await fetch("/api/game/world/tick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, ...body }),
      });
      const d = await r.json();
      if (d?.ok) setWorld(d as WorldApi);
    } catch { /* 同上 */ } finally { setBusy(false); }
  }, [sessionId]);

  useEffect(() => { void pullWorld(); }, [pullWorld, turns.length]);

  const sowSeed = () => {
    const raw = seedText.trim();
    if (!raw) return;
    const parts = raw.split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
    if (seedMode === "intent") {
      const [faction, place, want] = parts;
      if (!faction || !want) return;
      void pushWorld({ action: "seed", mode: "intent", text: [faction, place || places.current || "", want].join("｜") });
    } else {
      const [text, nRaw, placeRaw] = parts;
      if (!text) return;
      const n = Number(nRaw);
      const after = Number.isFinite(n) && n > 0 ? Math.floor(n) : 2;
      void pushWorld({
        action: "seed",
        mode: "consequence",
        text: [text, String(after), placeRaw || places.current || ""].join("｜"),
      });
    }
    setSeedText("");
  };

  // 世界观是玩家/设定给的，不让引擎猜；只存在本机，零迁移。
  const genreKey = `nv-world-genre:${sagaId || "default"}`;
  useEffect(() => {
    try {
      const saved = localStorage.getItem(genreKey) as WorldGenre | null;
      if (saved && GENRES.some((g) => g.key === saved)) setGenre(saved);
    } catch { /* 隐私模式下 localStorage 不可用，用默认值即可 */ }
  }, [genreKey]);

  useEffect(() => {
    if (!sessionId) { setPeopleByPlace({}); return; }
    let alive = true;
    fetch(`/api/game/scene?sessionId=${encodeURIComponent(sessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d?.map?.cells) return;
        const next: Record<string, string[]> = {};
        for (const c of d.map.cells as Array<{ place?: string; people?: Array<{ name: string; isPlayer?: boolean }> }>) {
          if (!c.place) continue;
          next[c.place] = (c.people || []).filter((p) => !p.isPlayer && p.name).map((p) => p.name);
        }
        setPeopleByPlace(next);
      })
      .catch(() => { /* 拉不到就沿用上一次的在场数据——网络抖动不该让「认识的人」归零 */ });
    return () => { alive = false; };
  }, [sessionId, turns.length]);

  const knownPeople = useMemo(
    () => Array.from(new Set(Object.values(peopleByPlace).flat())),
    [peopleByPlace]
  );

  // 纯投影：不写状态、不调模型。turns 一变就重算，刷新后结果逐字段全等。
  const view = useMemo(() => buildWorldPush({
    turns,
    places,
    knownPeople,
    peopleByPlace,
    genre,
    focusPlace: focus,
    seed: 20261115,
  }), [turns, places, knownPeople, peopleByPlace, genre, focus]);

  // 列表倒序与上限在这里一次算好：千轮存档不再全量进 DOM，也不再每次 render 重跑 reverse
  const shownEvents = useMemo(() => view.events.slice(-EVENT_CAP).reverse(), [view]);
  const shownMessages = useMemo(() => view.messages.slice(-MESSAGE_CAP).reverse(), [view]);
  const shownEchoes = useMemo(() => view.echoes.slice(-16).reverse(), [view]);

  const gate = canContact({
    known: knownPeople.length > 0,
    accepted: false,
    channelOpen: view.skin.remoteEnabled,
  });

  return (
    <div className="flex h-full flex-col">
      {/* 头部：这扇窗是可看可不看的，先说清楚 */}
      <div className="relative shrink-0 border-b border-[var(--nv-border-2)] px-4 py-3">
        {onClose && (
          <button onClick={onClose} className="absolute right-3 top-3 text-sm text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]" title="收起（世界照旧自己长）">✕</button>
        )}
        <p className="font-serif text-[15px] tracking-[0.32em] text-[var(--nv-text-primary)]">世 界 推 演</p>
        <p className="mt-1 text-[10px] leading-4 text-[var(--nv-text-tertiary)]">
          {view.notice}<br />
          看，不需要行动。换观察点只换你站的地方，不写正文、不改世界。
        </p>
      </div>

      {/* 工具条：世界观 / 观察点 / 牵引 */}
      <div className="shrink-0 space-y-2 border-b border-[var(--nv-border-2)] px-4 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 text-[9px] tracking-widest text-[var(--nv-text-muted)]">世界观</span>
          {GENRES.map((g) => (
            <button
              key={g.key}
              onClick={() => {
                setGenre(g.key);
                try { localStorage.setItem(genreKey, g.key); } catch { /* 忽略 */ }
              }}
              className={`border px-1.5 py-0.5 text-[10px] transition-colors ${
                genre === g.key
                  ? "border-[var(--nv-creative)] text-[var(--nv-creative)]"
                  : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
              }`}
            >{g.label}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[9px] tracking-widest text-[var(--nv-text-muted)]">去哪里看</span>
          <button
            onClick={() => setFocus("")}
            className={`border px-1.5 py-0.5 text-[10px] ${
              !focus ? "border-[var(--nv-creative)] text-[var(--nv-creative)]" : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)]"
            }`}
          >全景</button>
          {view.places.map((p) => (
            <button
              key={p}
              onClick={() => setFocus(focus === p ? "" : p)}
              className={`max-w-[120px] truncate border px-1.5 py-0.5 text-[10px] ${
                focus === p ? "border-[var(--nv-creative)] text-[var(--nv-creative)]" : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)]"
              }`}
              title={p}
            >{p}</button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            value={pullText}
            onChange={(e) => setPullText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && pullText.trim() && onPull) { onPull(pullText.trim()); setPullText(""); }
            }}
            disabled={!onPull}
            placeholder={onPull ? "牵引：想让故事往哪边偏（可留空）" : "开局之后才能牵引故事"}
            className="min-w-0 flex-1 border border-[var(--nv-border-2)] bg-transparent px-2 py-1 font-serif text-[11px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)] disabled:opacity-50"
          />
          <button
            onClick={() => { if (pullText.trim() && onPull) { onPull(pullText.trim()); setPullText(""); } }}
            disabled={!onPull || !pullText.trim()}
            className="shrink-0 border border-[var(--nv-border-2)] px-2 py-1 text-[10px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)] disabled:opacity-40"
          >牵引</button>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void pushWorld({ action: "tick" })}
            disabled={busy || !sessionId}
            className="shrink-0 border border-[var(--nv-border-2)] px-2 py-1 text-[10px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)] disabled:opacity-40"
            title="世界在自己的拍上推演一格：确定性结算，同拍同果，会写进存档——下一轮正文就知道这里出过什么事"
          >{busy ? "走…" : "让世界走一步"}</button>
          <span className="min-w-0 flex-1 text-[9px] leading-3 text-[var(--nv-text-muted)]">
            已推演 {world?.tick ?? 0} 拍 · 每 {world?.every ?? 3} 轮自动走一拍（不看它也在走）
          </span>
        </div>
        {/* 自动推演节奏：世界不依赖玩家推进，但节奏得能调——关掉就完全静止 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[9px] tracking-widest text-[var(--nv-text-muted)]">自动推演</span>
          {[0, 1, 3, 6, 12].map((n) => (
            <button
              key={n}
              onClick={() => void pushWorld({ action: "setEvery", every: n })}
              disabled={busy || !sessionId}
              className={`border px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-40 ${
                (world?.every ?? 3) === n
                  ? "border-[var(--nv-creative)] text-[var(--nv-creative)]"
                  : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
              }`}
            >{n === 0 ? "关" : `每${n}轮`}</button>
          ))}
        </div>
        {/* 种子：世界不会凭空长东西，先种一个因，走一步才会长 */}
        <div className="space-y-1 border-t border-[var(--nv-border-2)]/60 pt-2">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[9px] tracking-widest text-[var(--nv-text-muted)]">种因</span>
            {(["consequence", "intent"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setSeedMode(m)}
                className={`border px-1.5 py-0.5 text-[10px] transition-colors ${
                  seedMode === m
                    ? "border-[var(--nv-creative)] text-[var(--nv-creative)]"
                    : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)]"
                }`}
              >{m === "consequence" ? "种后果" : "种意图"}</button>
            ))}
            <span className="ml-auto truncate text-[9px] text-[var(--nv-text-muted)]">
              {seedMode === "consequence" ? "会发生什么｜几拍后｜地点（可省）" : "势力｜地点｜想做什么"}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") sowSeed(); }}
              placeholder={seedMode === "consequence" ? "例：清河宗被屠了满门｜2｜清河山" : "例：黑风寨｜东市｜盘下一间铺子"}
              className="min-w-0 flex-1 border border-[var(--nv-border-2)] bg-transparent px-2 py-1 font-serif text-[11px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]"
            />
            <button
              onClick={sowSeed}
              disabled={!seedText.trim()}
              className="shrink-0 border border-[var(--nv-border-2)] px-2 py-1 text-[10px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)] disabled:opacity-40"
            >种下</button>
          </div>
          {((world?.pending.intents ?? 0) > 0 || (world?.pending.consequences ?? 0) > 0) && (
            <p className="text-[9px] text-[var(--nv-text-tertiary)]">
              已种 {world?.pending.intents ?? 0} 条意图 · {world?.pending.consequences ?? 0} 条后果；走一步才长。后果到期必出，意图有机会兑现。
            </p>
          )}
          {world?.notice && (
            <p className="text-[9px] leading-4 text-[var(--nv-creative)]/80">{world.notice}</p>
          )}
        </div>
      </div>

      {/* 内容：世界自己长的东西，全部在这里 */}
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-2 text-xs">
        {/* 城里的动静：只在你脚下这块地方出现，而且第一眼只给环境异常。
            没人会告诉你"你被通缉了"——那种写法把暗流变成了公告。 */}
        {marks.length > 0 && (
          <Section title="城 里 的 动 静" hint="只在你脚下的地方 · 要不要看清，你自己定" count={marks.length}>
            {marks.map((m) => (
              <div key={m.id} className="border-l border-[var(--nv-border-2)] pl-2.5">
                <p className="text-[11px] leading-5 text-[var(--nv-text-secondary)]">{m.hint || (m.seen ? m.notice : "")}</p>
                {!m.seen && m.notice && (
                  <button
                    onClick={() => setOpenMark(openMark === m.id ? null : m.id)}
                    className="mt-0.5 text-[10px] text-[var(--nv-creative)] transition-opacity hover:opacity-75"
                  >
                    {openMark === m.id ? "合上" : "凑近看"}
                  </button>
                )}
                {openMark === m.id && (
                  <p
                    className="mt-1 border-l-2 border-[var(--nv-border-2)] pl-2 text-[10.5px] leading-5 text-[var(--nv-text-tertiary)]"
                    style={{ fontFamily: "var(--zm-kai)" }}
                  >
                    {m.notice}
                  </p>
                )}
              </div>
            ))}
          </Section>
        )}
        {/* 世界大事：推演出来**已经发生**的事，按重要性分级。
            村口老人死了不在这里（那条判据是 minor，压根不记），
            宗门被屠了才在这里——而且它已经写进存档，正文必须与之相符。 */}
        <Section
          title="世 界 大 事"
          hint={world ? `已发生 ${world.totals.all} 件 · 你知道 ${world.events.length} 件` : (sessionId ? "拉取中" : "还没开局")}
          count={world?.events.length}
        >
          {!world && (
            <p className="text-[10px] text-[var(--nv-text-muted)]">
              {sessionId ? "还没有世界态（开局要走一轮）。" : "还没开局：进一章开始游玩，世界才会自己走。"}
            </p>
          )}
          {world && world.events.length === 0 && (
            <p className="text-[10px] leading-4 text-[var(--nv-text-muted)]">
              这世界还没发生过你知道的大事。不是没有——是<b>你还不知道</b>：信息不是大家共享的，得走到那儿、或者有人告诉你。
            </p>
          )}
          {world?.events.slice(0, 20).map((e) => (
            <div key={e.id} className={`border-l pl-2.5 ${e.importance === "major" ? "border-[var(--nv-creative)]" : "border-[var(--nv-border-2)]"}`}>
              <p className="flex items-baseline gap-1.5">
                <span className={`shrink-0 text-[9px] ${e.importance === "major" ? "text-[var(--nv-creative)]" : "text-[var(--nv-text-muted)]"}`}>
                  {e.importance === "major" ? "大变" : "要闻"}
                </span>
                <span className="min-w-0 flex-1 text-[11px] leading-5 text-[var(--nv-text-secondary)]">{e.text}</span>
              </p>
              <p className="text-[9px] text-[var(--nv-text-tertiary)]">
                {e.place || "不在某处"} · {e.awareness === "present" ? "你当时在场" : e.awareness === "witness" ? "你到这儿看见了" : "听来的"}
                {" · "}第 {e.round} 轮起
              </p>
            </div>
          ))}
          {(world?.here.length ?? 0) > 0 && (
            <p className="mt-1 border-l border-[var(--nv-creative)]/40 py-1 pl-2.5 text-[9px] leading-4 text-[var(--nv-text-secondary)]">
              此处现状：
              {world!.here.map((h) => String(h.value)).join("；")}
            </p>
          )}
        </Section>

        <Section title="故 事 线" hint="从已发生的事里长出来" count={view.threads.length}>
          {view.threads.length === 0 && <p className="text-[10px] text-[var(--nv-text-muted)]">还没有聚成线的事。</p>}
          {view.threads.map((th) => (
            <div key={th.id} className="border-l border-[var(--nv-creative)]/40 pl-2.5">
              <p className="flex items-baseline gap-1.5">
                <span className="shrink-0 text-[9px] text-[var(--nv-creative)]">{KIND_LABEL[th.kind]}</span>
                <span className="font-serif text-[11.5px] text-[var(--nv-text-primary)]">{th.title}</span>
                <span className="ml-auto shrink-0 text-[9px] text-[var(--nv-text-muted)]">{STAGE_LABEL[th.stage]}</span>
              </p>
              <p className="mt-0.5 text-[9px] leading-4 text-[var(--nv-text-tertiary)]">
                第 {th.fromRound} 轮起 · 见于第 {th.evidenceRounds.join("、")} 轮
                {th.actors.length > 0 && ` · 牵涉 ${th.actors.join("、")}`}
              </p>
            </div>
          ))}
        </Section>

        <Section title="此 时 此 地" hint={focus ? `只看「${focus}」` : "局部小事，不广而告之"} count={view.events.length}>
          {view.events.length === 0 && <p className="text-[10px] text-[var(--nv-text-muted)]">这里还没有可陈列的事。</p>}
          {shownEvents.map((e) => (
            <div key={e.id} className="border-l border-[var(--nv-border-2)] pl-2.5">
              <p className="text-[11px] leading-5 text-[var(--nv-text-secondary)]">{e.text}</p>
              <p className="text-[9px] text-[var(--nv-text-tertiary)]">
                第 {e.round} 轮 · {e.place || "所在未明"} · {e.scope === "global" ? "天下皆知" : e.audience.length ? `此地 ${e.audience.length} 人知情` : "不知谁在场"}
              </p>
            </div>
          ))}
          {world?.fresh?.length ? (
            <p className="border-l border-dashed border-[var(--nv-creative)]/30 py-1 pl-2.5 text-[9px] leading-4 text-[var(--nv-text-muted)]">
              这一拍刚成真 {world.fresh.length} 件。
            </p>
          ) : null}
        </Section>

        <Section title="往 来" hint={`${view.skin.privateLabel} / ${view.skin.groupLabel} · 对某个人说话，去他的角色卡`} count={view.messages.length}>
          {!gate.allowed && (
            <p className="text-[10px] leading-4 text-[var(--nv-text-muted)]">
              还没有往来：{gate.reason}。先在世界里认识人，或换个有往来方式的世界观。
            </p>
          )}
          {view.messages.length === 0 && gate.allowed && (
            <p className="text-[10px] text-[var(--nv-text-muted)]">暂时没人递话过来。</p>
          )}
          {shownMessages.map((m) => (
            <div key={m.id} className="border-l border-[var(--nv-creative)]/30 pl-2.5">
              <p className="text-[9px] text-[var(--nv-text-tertiary)]">
                第 {m.round} 轮 · {m.channel === "group" ? view.skin.groupLabel : view.skin.privateLabel} · {m.form}
              </p>
              <p className="mt-0.5 text-[11px] leading-5 text-[var(--nv-text-secondary)]">
                <span className="text-[var(--nv-text-primary)]">{m.from}</span>
                <span className="mx-1 text-[var(--nv-text-muted)]">→</span>
                {m.to}：{m.text}
              </p>
            </div>
          ))}
          <p className="pt-1 text-[9px] leading-4 text-[var(--nv-text-muted)]">
            这里只陈列世界递过来的话。要主动找人，去人物卡的「递话」页——发出去不会当场有回音，他也要等到下一回往来才接。
          </p>
        </Section>

        <Section title="回 声" hint="原先贴在正文下的结算，搬来这里" count={view.echoes.length}>
          {view.echoes.length === 0 && <p className="text-[10px] text-[var(--nv-text-muted)]">这一轮没有需要交代的结算。</p>}
          {shownEchoes.map((e, i) => (
            <p key={`${e.round}-${i}`} className="flex gap-2 text-[10px] leading-5 text-[var(--nv-text-tertiary)]">
              <span className="shrink-0 text-[var(--nv-creative)]/80">{ECHO_LABEL[e.kind]}</span>
              <span className="min-w-0 flex-1">{e.text}</span>
              <span className="shrink-0 opacity-60">{e.round}</span>
            </p>
          ))}
        </Section>

        <Section title="时 间 说 法" hint="只列叙事里写过的，不算时间轴" count={view.timeClues.length}>
          {view.timeClues.length === 0
            ? <p className="text-[10px] text-[var(--nv-text-muted)]">正文没写时间。引擎不替它推。</p>
            : <p className="font-serif text-[11px] leading-6 text-[var(--nv-text-secondary)]">{view.timeClues.join(" · ")}</p>}
        </Section>

        <p className="pb-3 pt-3 text-[9px] leading-4 text-[var(--nv-text-muted)]">
          已记 {view.recorded} 轮（只是计数，不是「第几日」）。<br />
          这里陈列的是<b>已经发生</b>的世界大事——它会写进存档，正文必须与之相符。
          你看到补全不了的部分，不是因为没发生，是因为你<b>还不知道</b>。
        </p>
      </div>
    </div>
  );
}
