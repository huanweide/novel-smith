"use client";

/**
 * SocialPanel —— LLM 推演互动台（2026-12-08 重构）
 *
 * 取消旧版 18 格简单判断按钮与「他这会儿的念头」后台模板条：
 *   - 任何互动（交谈、切磋、赠礼交易、求取名分、请教护送、了断恩怨）
 *     先由 LLM 按人设、关系、在场与情境展开真实多轮对手戏推演；
 *   - 结果受「过程表现 + 双方条件」共同判定；
 *   - 三轨收口：NPC 当场拍板（npc_conclude）、玩家点「确认落定」（player_confirm）、
 *     玩家没耐心直接关窗或切人时后台自动收口（auto_exit）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INTERACT_TOPICS, type InteractOutcome, type InteractScene } from "@/core/game/world-interact";
import { gameAudio } from "./game-audio";

interface Friend {
  name: string;
  bond: string;
  bondLabel: string;
  since: number;
}

interface TargetState {
  name: string;
  coLocated: boolean;
  relation: number;
  state: string;
  stateLabel: string;
  bond: string;
  bondLabel: string;
  since: number;
}

interface LogLine {
  id: string;
  round: number;
  actor: string;
  target: string;
  verb: string;
  text: string;
  line?: string;
  outcome: "ok" | "blocked" | "waiting";
}

interface Payload {
  round: number;
  me: string;
  ticket: string;
  labels: { dm: string; group: string; incoming: string; ticket: string };
  known: string[];
  present: string[];
  friends: Friend[];
  incoming: Array<{ from: string; round: number; ticket: string; bond?: string }>;
  outgoing: Array<{ to: string; round: number }>;
  severed: Array<{ with: string; by: string; round: number; reason: string }>;
  target: TargetState | null;
  log: LogLine[];
  interactScenes?: InteractScene[];
}

interface Props {
  open: boolean;
  sessionId: string | null;
  sagaId: string;
  initialWith?: string;
  onClose: () => void;
  onOpenChat?: (name: string) => void;
  onAct?: (text: string) => void;
  onOpenFamily?: () => void;
}

const OUTCOME_LABEL: Record<InteractOutcome, { text: string; tone: string }> = {
  accepted: { text: "已成", tone: "ok" },
  partial: { text: "折中", tone: "mid" },
  refused: { text: "未成", tone: "no" },
  escalated: { text: "激化", tone: "warn" },
  unresolved: { text: "暂搁", tone: "mid" },
};

function Avatar({ name, sagaId, size = 32 }: { name: string; sagaId: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [name]);
  const url = `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}`;
  return (
    <span className="zc-ava" style={{ width: size, height: size }} title={name}>
      {failed || !name ? (
        <span className="zc-ava-f">{(name || "？").slice(0, 1)}</span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={name} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

export function SocialPanel({ open, sessionId, sagaId, initialWith, onClose, onOpenChat }: Props) {
  const [data, setData] = useState<Payload | null>(null);
  const [active, setActive] = useState(initialWith || "");
  const [topic, setTopic] = useState(INTERACT_TOPICS[0].label);
  const [input, setInput] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "load" | "turn" | "settle" | "respond" | "sever">(null);
  const [forceNew, setForceNew] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const stageEndRef = useRef<HTMLDivElement | null>(null);
  const settlingIdsRef = useRef<Set<string>>(new Set());

  const load = useCallback(
    async (withName?: string) => {
      if (!sessionId) return;
      const q = withName ? `&with=${encodeURIComponent(withName)}` : "";
      const res = await fetch(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}${q}`);
      const d = await res.json().catch(() => null);
      if (d?.ok) {
        setData(d as Payload);
        if (!withName) {
          const first = d?.target?.name || d?.known?.[0];
          if (first) {
            setActive(first);
            await load(first);
          }
        }
      }
    },
    [sessionId]
  );

  useEffect(() => {
    if (!open || !sessionId) return;
    let alive = true;
    setBusy("load");
    setForceNew(false);
    (async () => {
      try {
        await load(initialWith || undefined);
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, sessionId, initialWith, load]);

  const targetScenes = useMemo(() => {
    if (!active) return [] as InteractScene[];
    return (data?.interactScenes || []).filter((s) => s.with === active);
  }, [data?.interactScenes, active]);

  const activeScene = useMemo(
    () => targetScenes.find((s) => s.status === "active") || null,
    [targetScenes]
  );

  const latestSettled = useMemo(() => {
    const settled = targetScenes.filter((s) => s.status === "settled");
    return settled.length ? settled[settled.length - 1] : null;
  }, [targetScenes]);

  const displayScene = forceNew ? null : activeScene || latestSettled;

  useEffect(() => {
    stageEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [displayScene?.turns.length, displayScene?.status, busy]);

  /** 玩家没耐心关闭或切人时，后台自动触发 auto_exit 判定落账，不阻塞 UI。 */
  const autoSettleIfActive = useCallback(
    (scene: InteractScene | null, targetName: string) => {
      if (!sessionId || !targetName || !scene) return;
      if (scene.status !== "active" || scene.turns.length === 0) return;
      if (settlingIdsRef.current.has(scene.id)) return;
      settlingIdsRef.current.add(scene.id);
      void fetch("/api/game/world/social", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action: "interact_settle",
          with: targetName,
          sceneId: scene.id,
          settleReason: "auto_exit",
        }),
      }).catch(() => {});
    },
    [sessionId]
  );

  const handleClose = useCallback(() => {
    autoSettleIfActive(activeScene, active);
    onClose();
  }, [activeScene, active, autoSettleIfActive, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, handleClose]);

  const pick = (name: string) => {
    if (name === active) return;
    autoSettleIfActive(activeScene, active);
    setActive(name);
    setMsg(null);
    setInput("");
    setForceNew(false);
    setHistoryOpen(false);
    void load(name);
  };

  const sendTurn = async () => {
    const text = input.trim();
    if (!sessionId || !active || !text || busy) return;
    setBusy("turn");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action: "interact_turn",
          with: active,
          sceneId: forceNew ? undefined : activeScene?.id,
          topic: activeScene?.topic || topic,
          text,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "未能递出这一句");
        return;
      }
      setInput("");
      setForceNew(false);
      setData((prev) =>
        prev
          ? {
              ...prev,
              target: d.target || prev.target,
              interactScenes: d.interactScenes || prev.interactScenes,
              log: d.log || prev.log,
            }
          : prev
      );
      if (d.scene?.status === "settled") {
        gameAudio.playSfx("seal");
        await load(active);
      } else {
        gameAudio.playSfx("chat");
      }
    } finally {
      setBusy(null);
    }
  };

  const confirmSettle = async () => {
    if (!sessionId || !active || !activeScene || busy) return;
    settlingIdsRef.current.add(activeScene.id);
    setBusy("settle");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action: "interact_settle",
          with: active,
          sceneId: activeScene.id,
          settleReason: "player_confirm",
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "落定失败");
        return;
      }
      setForceNew(false);
      setData((prev) =>
        prev
          ? {
              ...prev,
              target: d.target || prev.target,
              interactScenes: d.interactScenes || prev.interactScenes,
              log: d.log || prev.log,
            }
          : prev
      );
      await load(active);
      gameAudio.playSfx("seal");
    } finally {
      setBusy(null);
    }
  };

  const respond = async (from: string, accept: boolean) => {
    if (!sessionId) return;
    setActive(from);
    setBusy("respond");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action: "respond", with: from, accept }),
      });
      const d = await res.json().catch(() => null);
      setMsg(d?.ok ? d.note : d?.error || "没成");
      await load(from);
    } finally {
      setBusy(null);
    }
  };

  const sever = async () => {
    if (!sessionId || !active) return;
    setBusy("sever");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action: "sever", with: active, reason: "不想再让他找到我" }),
      });
      const d = await res.json().catch(() => null);
      setMsg(d?.ok ? d.note : d?.error || "没成");
      await load(active);
      gameAudio.playSfx("seal");
    } finally {
      setBusy(null);
    }
  };

  if (!open || !sessionId) return null;

  const contacts = data?.friends || [];
  const knownList = (data?.known || []).filter((n) => n !== data?.me);
  const t = data?.target || null;
  const pastSettled = targetScenes.filter((s) => s.status === "settled" && s.id !== displayScene?.id);

  return (
    <div className="zc-mask" onClick={handleClose}>
      <div className="zc-panel" onClick={(e) => e.stopPropagation()}>
        <header className="zc-head">
          <div className="min-w-0">
            <p className="zc-title">互 动</p>
            <p className="zc-sub">先过招搭话，再定分晓 · 言行与人设共决结果</p>
          </div>
          <div className="flex items-center gap-2">
            <button className="zc-x" onClick={handleClose} title="收起">
              ✕
            </button>
          </div>
        </header>

        <div className="zc-body">
          <aside className="zc-list">
            {(data?.incoming || []).length > 0 && (
              <div className="zc-apply" style={{ borderBottom: "1px solid var(--nv-border-2, #ddd)" }}>
                <p className="zc-apply-h">待回应</p>
                {(data?.incoming || []).map((r) => (
                  <div key={r.from} className="zc-req">
                    <Avatar name={r.from} sagaId={sagaId} size={24} />
                    <span className="min-w-0 flex-1 truncate">
                      <b>{r.from}</b> 递了{r.ticket}
                      {r.bond ? `（${r.bond}）` : ""}
                    </span>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, true)}>
                      应
                    </button>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, false)}>
                      不应
                    </button>
                  </div>
                ))}
              </div>
            )}

            {contacts.length === 0 && (data?.outgoing || []).length === 0 && (
              <p className="zc-empty">还没有通传音的人。点下面名录里的人即可当面或隔空搭话。</p>
            )}

            {contacts.map((f) => (
              <button key={f.name} className={`zc-row${active === f.name ? " on" : ""}`} onClick={() => pick(f.name)}>
                <Avatar name={f.name} sagaId={sagaId} />
                <span className="zc-row-main">
                  <span className="zc-row-top">
                    <b className="truncate">{f.name}</b>
                    <em>{f.bondLabel}</em>
                  </span>
                  <span className="zc-row-last truncate">已通 · 第 {f.since || 1} 轮起</span>
                </span>
              </button>
            ))}

            {(data?.outgoing || []).length > 0 && (
              <>
                <p className="zc-apply-h" style={{ padding: "6px 10px 0" }}>
                  递出去还没应
                </p>
                {(data?.outgoing || []).map((o) => (
                  <button key={o.to} className={`zc-row${active === o.to ? " on" : ""}`} onClick={() => pick(o.to)}>
                    <Avatar name={o.to} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top">
                        <b className="truncate">{o.to}</b>
                        <em>待应</em>
                      </span>
                      <span className="zc-row-last truncate">第 {o.round} 轮递的</span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {(data?.severed || []).length > 0 && (
              <>
                <p className="zc-apply-h" style={{ padding: "6px 10px 0" }}>
                  已断
                </p>
                {(data?.severed || []).map((s) => (
                  <button key={s.with} className={`zc-row${active === s.with ? " on" : ""}`} onClick={() => pick(s.with)}>
                    <Avatar name={s.with} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top">
                        <b className="truncate">{s.with}</b>
                        <em>断了</em>
                      </span>
                      <span className="zc-row-last truncate">
                        {s.by}销毁 · {s.reason || "没留话"}
                      </span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {knownList.length > 0 && (
              <>
                <p className="zc-apply-h" style={{ padding: "8px 10px 0" }}>
                  名录里的人
                </p>
                <div className="zc-chips" style={{ padding: "0 10px 10px" }}>
                  {knownList.slice(0, 30).map((n) => (
                    <button key={n} className={`zc-chip${active === n ? " on" : ""}`} onClick={() => pick(n)}>
                      {n}
                    </button>
                  ))}
                </div>
              </>
            )}
          </aside>

          <section className="zc-chat">
            {!active && (
              <p className="zc-empty">
                左边挑一个人。
                <br />
                选定来意后直接开口或动手试探，对方会照性格和处境真实接招。
              </p>
            )}

            {active && (
              <>
                <div className="zc-chat-h">
                  <Avatar name={active} sagaId={sagaId} size={30} />
                  <div className="min-w-0 flex-1">
                    <p className="zc-chat-name">{active}</p>
                    <p className="zc-chat-sub">
                      {t ? `${t.bondLabel} · ${t.stateLabel}` : "…"}
                      {t ? ` · ${t.coLocated ? "此刻在跟前" : "不在此处"}` : ""}
                      {t && t.relation ? ` · 好感 ${t.relation > 0 ? "+" : ""}${t.relation}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {onOpenChat && (t?.state === "friends" || t?.coLocated) && (
                      <button className="zc-btn" disabled={!!busy} onClick={() => onOpenChat(active)}>
                        打开传音
                      </button>
                    )}
                    {t?.state === "friends" && (
                      <button className="zc-mini" disabled={!!busy} onClick={() => void sever()} title="销毁传音符">
                        断联
                      </button>
                    )}
                  </div>
                </div>

                {(!displayScene || displayScene.status === "settled") && (
                  <div className="zi-topics">
                    <span className="zi-topics-label">来意：</span>
                    {INTERACT_TOPICS.map((tp) => (
                      <button
                        key={tp.id}
                        type="button"
                        className={`zi-topic${topic === tp.label ? " on" : ""}`}
                        title={tp.hint}
                        onClick={() => {
                          setTopic(tp.label);
                          if (displayScene?.status === "settled") setForceNew(true);
                        }}
                      >
                        {tp.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="zc-scroll zi-stage">
                  {!displayScene && (
                    <div className="zi-empty">
                      <p>
                        尚未开场 · 当前来意「<b>{topic}</b>」
                      </p>
                      <span>
                        {t?.coLocated
                          ? `${active}此刻就在跟前，写下你的言语或动作即可开始推演。`
                          : `${active}此刻不在跟前，可隔空递话或托人带信试探。`}
                      </span>
                    </div>
                  )}

                  {displayScene && (
                    <>
                      <div className="zi-scene-tag">
                        <span>
                          第 {displayScene.startedRound} 轮 · {displayScene.topic}
                        </span>
                        {displayScene.status === "active" && <em>推演中</em>}
                      </div>

                      {displayScene.turns.map((turn) => (
                        <div key={turn.id} className={`zi-turn ${turn.by}`}>
                          <div className="zi-bubble">
                            <p>{turn.text}</p>
                          </div>
                        </div>
                      ))}

                      {busy === "turn" && (
                        <div className="zi-turn npc">
                          <div className="zi-bubble zi-thinking">对方正在斟酌回应…</div>
                        </div>
                      )}
                      {busy === "settle" && (
                        <div className="zi-turn npc">
                          <div className="zi-bubble zi-thinking">正在结合过程与处境定夺结果…</div>
                        </div>
                      )}

                      {displayScene.status === "settled" && displayScene.verdict && (
                        <div className={`zi-verdict ${OUTCOME_LABEL[displayScene.verdict.outcome].tone}`}>
                          <div className="zi-verdict-head">
                            <span className="zi-verdict-badge">
                              {OUTCOME_LABEL[displayScene.verdict.outcome].text}
                            </span>
                            <b>落定结论</b>
                            <button
                              type="button"
                              className="zc-mini ml-auto"
                              onClick={() => setForceNew(true)}
                            >
                              发起新一段互动
                            </button>
                          </div>
                          <p className="zi-verdict-sum">{displayScene.verdict.summary}</p>
                          <div className="zi-verdict-meta">
                            {displayScene.verdict.relationDelta !== 0 && (
                              <span>
                                好感 {displayScene.verdict.relationDelta > 0 ? "+" : ""}
                                {displayScene.verdict.relationDelta}
                              </span>
                            )}
                            {displayScene.verdict.promiseText && (
                              <span>记下约定：{displayScene.verdict.promiseText}</span>
                            )}
                            {displayScene.verdict.handoffToStory && (
                              <span>留入正文伏笔：{displayScene.verdict.handoffToStory}</span>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {(pastSettled.length > 0 || (data?.log || []).length > 0) && (
                    <div className="zi-history">
                      <button
                        type="button"
                        className="zi-history-toggle"
                        onClick={() => setHistoryOpen((v) => !v)}
                      >
                        {historyOpen ? "收起过往互动记录" : `查看过往互动记录（${pastSettled.length} 段）`}
                      </button>
                      {historyOpen && (
                        <div className="zi-history-list">
                          {pastSettled
                            .slice()
                            .reverse()
                            .map((s) => (
                              <div key={s.id} className="zi-history-item">
                                <b>
                                  第 {s.startedRound} 轮 · {s.topic}（{s.verdict ? OUTCOME_LABEL[s.verdict.outcome].text : "已了"}）
                                </b>
                                <p>{s.verdict?.summary || "已收尾"}</p>
                              </div>
                            ))}
                          {(data?.log || [])
                            .slice(-8)
                            .reverse()
                            .map((e) => (
                              <p key={e.id} className={`zs-log${e.outcome === "blocked" ? " off" : ""}`}>
                                <em>第 {e.round} 轮</em>
                                {e.line || e.text}
                              </p>
                            ))}
                        </div>
                      )}
                    </div>
                  )}
                  <div ref={stageEndRef} />
                </div>

                <div className="zc-input zi-input-wrap">
                  <div className="zi-input-row">
                    <textarea
                      className="zc-field zi-textarea"
                      rows={2}
                      value={input}
                      placeholder={`对${active}说出你的来意或动作（Enter 发送推演，Shift+Enter 换行）…`}
                      maxLength={320}
                      disabled={!!busy}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void sendTurn();
                        }
                      }}
                    />
                    <div className="zi-input-btns">
                      <button
                        type="button"
                        className="zc-btn"
                        disabled={!!busy || !input.trim()}
                        onClick={() => void sendTurn()}
                      >
                        {busy === "turn" ? "推演中…" : "发送推演"}
                      </button>
                      {activeScene && activeScene.status === "active" && activeScene.turns.length > 0 && !forceNew && (
                        <button
                          type="button"
                          className="zc-mini zi-confirm-btn"
                          disabled={!!busy}
                          onClick={() => void confirmSettle()}
                          title="由大模型结合刚才全部互动过程与条件给出最终落定"
                        >
                          {busy === "settle" ? "判定中…" : "确认落定"}
                        </button>
                      )}
                    </div>
                  </div>
                  {msg && <p className="zc-msg">{msg}</p>}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/**
 * 紧凑版：给人物卡的「交互」页签用，直接走同一套 LLM 推演接口。
 */
export function SocialActions({
  sessionId,
  name,
  onOpenChat,
}: {
  sessionId: string | null;
  name: string;
  onOpenChat?: (name: string) => void;
  onAct?: (text: string) => void;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [topic, setTopic] = useState(INTERACT_TOPICS[0].label);
  const [input, setInput] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!sessionId || !name) return;
    const res = await fetch(
      `/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}&with=${encodeURIComponent(name)}`
    );
    const d = await res.json().catch(() => null);
    if (d?.ok) setData(d as Payload);
  }, [sessionId, name]);

  useEffect(() => {
    void load();
  }, [load]);

  const scenes = (data?.interactScenes || []).filter((s) => s.with === name);
  const activeScene = scenes.find((s) => s.status === "active") || null;
  const displayScene = activeScene || (scenes.length ? scenes[scenes.length - 1] : null);

  const sendTurn = async () => {
    if (!sessionId || !input.trim() || busy) return;
    setBusy("turn");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action: "interact_turn",
          with: name,
          sceneId: activeScene?.id,
          topic: activeScene?.topic || topic,
          text: input.trim(),
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "没递出去");
        return;
      }
      setInput("");
      await load();
    } finally {
      setBusy(null);
    }
  };

  const confirmSettle = async () => {
    if (!sessionId || !activeScene || busy) return;
    setBusy("settle");
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          action: "interact_settle",
          with: name,
          sceneId: activeScene.id,
          settleReason: "player_confirm",
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "落定失败");
        return;
      }
      await load();
    } finally {
      setBusy(null);
    }
  };

  const respond = async (accept: boolean) => {
    if (!sessionId) return;
    setBusy("respond");
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, action: "respond", with: name, accept }),
      });
      const d = await res.json().catch(() => null);
      setMsg(d?.ok ? d.note : d?.error || "没成");
      await load();
    } finally {
      setBusy(null);
    }
  };

  const t = data?.target;

  return (
    <div className="zs-compact">
      <p className="zs-state">
        {t ? `${t.bondLabel} · ${t.stateLabel} · ${t.coLocated ? "在跟前" : "不在此处"}` : "…"}
      </p>

      {t?.state === "pending-in" && (
        <div className="zc-req" style={{ marginBottom: 6 }}>
          <span className="min-w-0 flex-1 truncate">他递了{data?.ticket || "传音符"}过来</span>
          <button className="zc-mini" disabled={!!busy} onClick={() => void respond(true)}>
            应
          </button>
          <button className="zc-mini" disabled={!!busy} onClick={() => void respond(false)}>
            不应
          </button>
        </div>
      )}

      {!activeScene && (
        <div className="zi-topics compact" style={{ marginBottom: 6 }}>
          {INTERACT_TOPICS.map((tp) => (
            <button
              key={tp.id}
              type="button"
              className={`zi-topic${topic === tp.label ? " on" : ""}`}
              onClick={() => setTopic(tp.label)}
            >
              {tp.label}
            </button>
          ))}
        </div>
      )}

      {displayScene && (
        <div className="zi-compact-turns">
          {displayScene.turns.slice(-4).map((turn) => (
            <p key={turn.id} className={`zp-thread-l${turn.by === "player" ? " me" : ""}`}>
              <span>{turn.by === "player" ? "你" : name}：</span>
              {turn.text}
            </p>
          ))}
          {displayScene.verdict && (
            <p className="zi-compact-verdict">
              【{OUTCOME_LABEL[displayScene.verdict.outcome].text}】{displayScene.verdict.summary}
            </p>
          )}
        </div>
      )}

      <div className="flex gap-1.5" style={{ marginTop: 6 }}>
        <input
          className="zc-field"
          value={input}
          placeholder={`对${name}开口或试探…`}
          maxLength={200}
          disabled={!!busy}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void sendTurn();
            }
          }}
        />
        <button className="zc-btn shrink-0" disabled={!!busy || !input.trim()} onClick={() => void sendTurn()}>
          {busy === "turn" ? "…" : "推演"}
        </button>
        {activeScene && activeScene.turns.length > 0 && (
          <button className="zc-mini shrink-0" disabled={!!busy} onClick={() => void confirmSettle()}>
            落定
          </button>
        )}
      </div>

      {onOpenChat && (
        <button className="zc-btn" style={{ marginTop: 8 }} onClick={() => onOpenChat(name)}>
          打开传音
        </button>
      )}
      {msg && <p className="zc-msg">{msg}</p>}
    </div>
  );
}
