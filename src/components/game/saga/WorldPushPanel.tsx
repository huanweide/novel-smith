"use client";

/**
 * 世界推演（独立面板）· 2026-12-01 重排
 *
 * 定调（用户 2026-12-01）：
 *  - 这扇窗是**作者的窗**：主角不知道的事，也在这里推演出来给作者看（标「尚不知情」）。
 *    正文层不沾这些——信息差的铁律只在正文注入生效，作者窗不替正文保密。
 *  - 不设无意义的选项：删「世界观」选择（从正文关键词自动判）、删「去哪看」过滤、
 *    删手动推演按钮（世界每轮都自动走一拍，手动按钮只产困惑）、
 *    种因合成一个输入框（旧的双模式玩家看不懂区别，已删）。
 *  - 排版有主次：大事记是主角区（大字），其余次区（小一号），低价值的投影区不再堆进来。
 *
 * 数据来源只有两处，都不编：
 *  - /api/game/world/tick 的事件簿（作者窗：含主角尚不知情的大事）；
 *  - /api/game/scene 的地图格子 → 「谁在此地」，与地图页同源。
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  buildWorldPush, canContact, type RawTurn, type WorldGenre,
} from "@/core/game/world-simulation";

/** 从 /api/game/world/tick 拿回来的世界态（作者窗：含尚不知情的事件） */
interface WorldApiEvent {
  id: string;
  tick: number;
  round: number;
  scope: "local" | "faction" | "global";
  place: string;
  text: string;
  importance: "notable" | "major";
  /** 作者窗会收到 unknown：主角还不知道这件事 */
  awareness: "present" | "witness" | "heard" | "unknown";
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

const MESSAGE_CAP = 40;

const KIND_LABEL: Record<string, string> = {
  main: "主线", side: "支线", incident: "事例",
};
const STAGE_LABEL: Record<string, string> = {
  seed: "刚起头", growing: "正在长", settled: "暂且静了",
};

/** 世界观自动判：从正文关键词里认，不设选项（2026-12-01 删掉手选行） */
const GENRE_HINTS: Array<{ key: WorldGenre; words: RegExp }> = [
  { key: "xianxia", words: /修真|灵气|宗门|金丹|筑基|法诀|洞府|妖兽|灵石|仙长|道友/ },
  { key: "wuxia", words: /江湖|镖局|剑客|内力|掌门|侠|武功|轻功|门派/ },
  { key: "scifi", words: /星舰|星际|机甲|联邦|虫洞|纳米|飞船|殖民/ },
  { key: "modern", words: /手机|网络|地铁|警察|公司|大学|汽车|电梯/ },
];

function detectGenre(turns: RawTurn[]): WorldGenre {
  const text = turns.slice(-12).map((t) => t.narrative || "").join("");
  if (!text) return "other";
  for (const h of GENRE_HINTS) {
    if (h.words.test(text)) return h.key;
  }
  return "other";
}

function Section({ title, hint, count, children }: {
  title: string; hint?: string; count?: number; children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-b border-[var(--nv-border-2)]/60 pb-3">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-baseline gap-2 py-2.5 text-left"
      >
        <span className="font-serif text-[13.5px] tracking-[0.16em] text-[var(--nv-text-primary)]">{title}</span>
        {typeof count === "number" && <span className="font-mono text-[10px] text-[var(--nv-text-tertiary)]">{count}</span>}
        {hint && <span className="truncate text-[10px] text-[var(--nv-text-muted)]">{hint}</span>}
        <span className="ml-auto text-[11px] text-[var(--nv-text-muted)]">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="space-y-2 pb-1">{children}</div>}
    </section>
  );
}

export function WorldPushPanel({ sessionId, turns, places, onPull, onClose }: Props) {
  const [pullText, setPullText] = useState("");
  const [peopleByPlace, setPeopleByPlace] = useState<Record<string, string[]>>({});
  /** 世界态：来自服务端（与引擎自动推演同一份），不是本地模拟 */
  const [world, setWorld] = useState<WorldApi | null>(null);
  const [busy, setBusy] = useState(false);
  /** 种因：世界不会凭空长东西，先种一个因，两拍左右成真 */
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

  /** 改世界：setEvery / seed。全部落库——面板不是预览器。 */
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

  /** 种因：一句话（｜地点可省，省了就挂在脚下这块地方），约两拍后成真 */
  const sowSeed = () => {
    const raw = seedText.trim();
    if (!raw) return;
    const parts = raw.split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
    const text = parts[0] || "";
    if (!text) return;
    const place = parts[1] || places.current || "";
    void pushWorld({
      action: "seed",
      mode: "consequence",
      text: [text, "", place].join("｜"),
    });
    setSeedText("");
  };

  // 世界观从正文关键词自动认，不设选项；只存在本机，零迁移。
  const genre = useMemo(() => detectGenre(turns), [turns]);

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

  // 纯投影：不写状态、不调模型。只取故事线/往来/皮肤三样——大事走事件簿（作者窗），不走投影。
  const view = useMemo(() => buildWorldPush({
    turns,
    places,
    knownPeople,
    peopleByPlace,
    genre,
    focusPlace: "",
    seed: 20261115,
  }), [turns, places, knownPeople, peopleByPlace, genre]);

  const shownMessages = useMemo(() => view.messages.slice(-MESSAGE_CAP).reverse(), [view]);

  const gate = canContact({
    known: knownPeople.length > 0,
    accepted: false,
    channelOpen: view.skin.remoteEnabled,
  });

  const everyNow = world?.every ?? 3;

  return (
    <div className="flex h-full flex-col">
      {/* 头部：标题 + 状态 + 节奏 */}
      <div className="relative shrink-0 border-b border-[var(--nv-border-2)] px-5 pb-3 pt-4">
        {onClose && (
          <button onClick={onClose} className="absolute right-4 top-4 text-sm text-[var(--nv-text-tertiary)] transition-colors hover:text-[var(--nv-text-primary)]" title="收起（世界照旧自己长）">✕</button>
        )}
        <p className="font-serif text-[17px] tracking-[0.3em] text-[var(--nv-text-primary)]">世 界 推 演</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[11px] leading-4 text-[var(--nv-text-tertiary)]">
            已推演 {world?.tick ?? 0} 拍 · 不看它也在走
          </span>
          <span className="flex items-center gap-1">
            <span className="text-[10px] text-[var(--nv-text-muted)]">节奏</span>
            {[0, 1, 3, 6].map((n) => (
              <button
                key={n}
                onClick={() => void pushWorld({ action: "setEvery", every: n })}
                disabled={busy || !sessionId}
                className={`border px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-40 ${
                  everyNow === n
                    ? "border-[var(--nv-creative)] text-[var(--nv-creative)]"
                    : "border-[var(--nv-border-2)] text-[var(--nv-text-tertiary)] hover:text-[var(--nv-text-primary)]"
                }`}
              >{n === 0 ? "停" : `每${n}轮`}</button>
            ))}
          </span>
        </div>
        <p className="mt-1.5 text-[10.5px] leading-4 text-[var(--nv-text-muted)]">
          这里是世界自己长出来的事——包括主角还不知道的。他走到当地或听人说起，才会知晓。
        </p>
      </div>

      {/* 牵引 + 种因：两行工具区，各有各的用处 */}
      <div className="shrink-0 space-y-2 border-b border-[var(--nv-border-2)] px-5 py-3">
        <div className="flex items-center gap-1.5">
          <input
            value={pullText}
            onChange={(e) => setPullText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && pullText.trim() && onPull) { onPull(pullText.trim()); setPullText(""); }
            }}
            disabled={!onPull}
            placeholder={onPull ? "牵引：想让故事往哪边偏（可不填）" : "开局后方可使用牵引"}
            className="min-w-0 flex-1 border border-[var(--nv-border-2)] bg-transparent px-2.5 py-1.5 font-serif text-[12px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)] disabled:opacity-50"
          />
          <button
            onClick={() => { if (pullText.trim() && onPull) { onPull(pullText.trim()); setPullText(""); } }}
            disabled={!onPull || !pullText.trim()}
            className="shrink-0 border border-[var(--nv-border-2)] px-2.5 py-1.5 text-[11px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)] disabled:opacity-40"
          >牵引</button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            value={seedText}
            onChange={(e) => setSeedText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") sowSeed(); }}
            placeholder="种因：写一句会发生的事｜地点（可省，省了挂在脚下）"
            className="min-w-0 flex-1 border border-[var(--nv-border-2)] bg-transparent px-2.5 py-1.5 font-serif text-[12px] text-[var(--nv-text-primary)] outline-none placeholder:text-[var(--nv-text-muted)] focus:border-[var(--nv-creative)]"
          />
          <button
            onClick={sowSeed}
            disabled={!seedText.trim()}
            className="shrink-0 border border-[var(--nv-border-2)] px-2.5 py-1.5 text-[11px] text-[var(--nv-text-secondary)] transition-colors hover:border-[var(--nv-creative)] hover:text-[var(--nv-creative)] disabled:opacity-40"
          >种下</button>
        </div>
        {(world?.pending.consequences ?? 0) > 0 && (
          <p className="text-[10px] text-[var(--nv-text-tertiary)]">
            已种 {world?.pending.consequences} 条因，约两拍后成真；成真后进下面的「大事记」。
          </p>
        )}
        {world?.notice && (
          <p className="text-[10px] leading-4 text-[var(--nv-creative)]/80">{world.notice}</p>
        )}
      </div>

      {/* 内容：大事记是主角区，其余次区 */}
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-2">
        {/* 大事记：作者窗。主角不知道的也在这——标「尚不知情」。
            已发生的事写进存档，正文必须与之相符；他抵达当地或经人告知，就翻成已知。 */}
        <Section
          title="大 事 记"
          hint={world ? `已发生 ${world.totals.all} 件` : (sessionId ? "拉取中" : "还没开局")}
          count={world?.events.length}
        >
          {!world && (
            <p className="text-[11px] text-[var(--nv-text-muted)]">
              {sessionId ? "暂无世界状态，推进一轮后生成。" : "尚未开局。进入章节游玩后，世界开始运转。"}
            </p>
          )}
          {world && world.events.length === 0 && (
            <p className="text-[11px] leading-5 text-[var(--nv-text-muted)]">
              世界还没有长出大事。种一条因，或者让世界多走几拍。
            </p>
          )}
          {world?.events.slice(0, 30).map((e) => (
            <div key={e.id} className={`border-l pl-3 ${e.importance === "major" ? "border-[var(--nv-creative)]" : "border-[var(--nv-border-2)]"}`}>
              <p className="flex items-baseline gap-2">
                <span className={`shrink-0 font-serif text-[11px] ${e.importance === "major" ? "text-[var(--nv-creative)]" : "text-[var(--nv-text-muted)]"}`}>
                  {e.importance === "major" ? "大变" : "要闻"}
                </span>
                <span className="min-w-0 flex-1 text-[13px] leading-6 text-[var(--nv-text-primary)]">{e.text}</span>
              </p>
              <p className="mt-0.5 text-[10.5px] text-[var(--nv-text-tertiary)]">
                {e.place || "不在某处"}
                {e.awareness === "unknown"
                  ? " · 尚不知情（抵达当地或经人告知才会知晓）"
                  : e.awareness === "present" ? " · 在场亲历" : e.awareness === "witness" ? " · 此处所见" : " · 听说"}
                {" · "}第 {e.round} 轮起
              </p>
            </div>
          ))}
          {(world?.here.length ?? 0) > 0 && (
            <p className="mt-1.5 border-l border-[var(--nv-creative)]/40 py-1 pl-3 text-[11px] leading-5 text-[var(--nv-text-secondary)]">
              此处现状：{world!.here.map((h) => String(h.value)).join("；")}
            </p>
          )}
        </Section>

        {/* 城里的动静：只在你脚下这块地方出现 */}
        {marks.length > 0 && (
          <Section title="城 里 的 动 静" hint="仅限当前位置 · 查看与否由玩家决定" count={marks.length}>
            {marks.map((m) => (
              <div key={m.id} className="border-l border-[var(--nv-border-2)] pl-3">
                <p className="text-[12px] leading-5 text-[var(--nv-text-secondary)]">{m.hint || (m.seen ? m.notice : "")}</p>
                {!m.seen && m.notice && (
                  <button
                    onClick={() => setOpenMark(openMark === m.id ? null : m.id)}
                    className="mt-0.5 text-[10.5px] text-[var(--nv-creative)] transition-opacity hover:opacity-75"
                  >
                    {openMark === m.id ? "合上" : "凑近看"}
                  </button>
                )}
                {openMark === m.id && (
                  <p
                    className="mt-1 border-l-2 border-[var(--nv-border-2)] pl-2.5 text-[11.5px] leading-5 text-[var(--nv-text-tertiary)]"
                    style={{ fontFamily: "var(--zm-kai)" }}
                  >
                    {m.notice}
                  </p>
                )}
              </div>
            ))}
          </Section>
        )}

        {/* 故事线：从已发生的事里长出来 */}
        <Section title="故 事 线" hint="从已发生的事里长出来" count={view.threads.length}>
          {view.threads.length === 0 && <p className="text-[11px] text-[var(--nv-text-muted)]">还没有聚成线的事。</p>}
          {view.threads.map((th) => (
            <div key={th.id} className="border-l border-[var(--nv-creative)]/40 pl-3">
              <p className="flex items-baseline gap-2">
                <span className="shrink-0 text-[10.5px] text-[var(--nv-creative)]">{KIND_LABEL[th.kind]}</span>
                <span className="min-w-0 flex-1 font-serif text-[12.5px] text-[var(--nv-text-primary)]">{th.title}</span>
                <span className="shrink-0 text-[10px] text-[var(--nv-text-muted)]">{STAGE_LABEL[th.stage]}</span>
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-[var(--nv-text-tertiary)]">
                第 {th.fromRound} 轮起 · 见于第 {th.evidenceRounds.join("、")} 轮
                {th.actors.length > 0 && ` · 牵涉 ${th.actors.join("、")}`}
              </p>
            </div>
          ))}
        </Section>

        {/* 往来：世界递过来的话 */}
        <Section title="往 来" hint={`${view.skin.privateLabel} / ${view.skin.groupLabel} · 对某个人说话，去他的角色卡`} count={view.messages.length}>
          {!gate.allowed && (
            <p className="text-[11px] leading-5 text-[var(--nv-text-muted)]">
              还没有往来：{gate.reason}。先在世界里认识人，或换个有往来方式的世界观。
            </p>
          )}
          {view.messages.length === 0 && gate.allowed && (
            <p className="text-[11px] text-[var(--nv-text-muted)]">暂时没人递话过来。</p>
          )}
          {shownMessages.map((m) => (
            <div key={m.id} className="border-l border-[var(--nv-creative)]/30 pl-3">
              <p className="text-[10px] text-[var(--nv-text-tertiary)]">
                第 {m.round} 轮 · {m.channel === "group" ? view.skin.groupLabel : view.skin.privateLabel} · {m.form}
              </p>
              <p className="mt-0.5 text-[12.5px] leading-5 text-[var(--nv-text-secondary)]">
                <span className="text-[var(--nv-text-primary)]">{m.from}</span>
                <span className="mx-1 text-[var(--nv-text-muted)]">→</span>
                {m.to}：{m.text}
              </p>
            </div>
          ))}
          <p className="pt-1 text-[10px] leading-4 text-[var(--nv-text-muted)]">
            这里只陈列世界递过来的话。要主动找人，去人物卡的「递话」页——发出去不会当场有回音，他也要等到下一回往来才接。
          </p>
        </Section>

        <p className="pb-4 pt-3 text-[10px] leading-4 text-[var(--nv-text-muted)]">
          已记 {view.recorded} 轮。大事记里的事<b>已经发生</b>——写进了存档，正文必须与之相符。
        </p>
      </div>
    </div>
  );
}
