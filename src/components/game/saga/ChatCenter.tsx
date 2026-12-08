"use client";

/**
 * ChatCenter —— 传音往来（微信式）
 *
 * 用户定调（2026-11-17）：
 *   「打开其聊天界面，头像+聊天信息，整体做成一个我们的聊天系统平台，微信一样的」
 *   「人与人需要加上传音符聊天才能互相聊天，npc 也是，需要主动提出交互（交互界面的）」
 *   「到别人界面看到信息是他的聊天记录」
 *   「聊天记录是可以看的」「聊出来的事情当个事记住」
 *
 * 三块：
 *   左列  — 会话列表（头像 / 最后一条 / 未读点）+ 待处理的名帖申请
 *   右列  — 这段对话的完整记录（不分轮、可一直往上翻）+ 输入
 *   顶部  — 传音符是什么（按世界观叫），以及「跟谁通了」这件事不是自动的
 *
 * 硬约束（与接口一致）：
 *   ① 没互加不能发：输入框直接禁用并说明原因，不让你写完才被拒；
 *   ② 一次谈完：推进一次会把这件事说完（多句 + 收尾），谈完就不能再发；
 *   ③ 可以不回：有「先不理他」；
 *   ④ 记录只增不删：翻得到最早的每一句。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { shouldSendOnKey } from "@/core/game/action-input";
import { NameGlyph } from "@/components/game/NameGlyph";
import { gameAudio } from "./game-audio";

interface Msg {
  id: string;
  from: string;
  round: number;
  text: string;
  by: "player" | "npc" | "world";
  closing?: boolean;
}

interface Session {
  id: string;
  kind: "dm" | "group";
  title: string;
  partner?: string;
  members: string[];
  lastText: string;
  lastRound: number;
  unread: number;
  status: "awaiting" | "open" | "closed";
  resolved: boolean;
  waiting: boolean;
  canSend: boolean;
  topic: string;
}

interface Doc {
  id: string;
  with: string;
  kind: "dm" | "group";
  members: string[];
  topic: string;
  intent: string;
  status: Session["status"];
  messages: Msg[];
  resolved: boolean;
  resolution?: "agreed" | "refused" | "clarified";
  silenceReason?: string;
  lastRound?: number;
}

interface Props {
  open: boolean;
  sessionId: string | null;
  sagaId: string;
  /** 人物卡点进来时，直接打开这个人的会话 */
  initialWith?: string;
  /** 当前正文回合：用来判"信到没到"（寄出的信要过两回合才送到） */
  currentRound?: number;
  onClose: () => void;
}

interface InFlightChat {
  streaming: string;
  from: string;
  mine: Msg;
}

const IN_FLIGHT = new Map<string, InFlightChat>();
const FLIGHT_SUBS = new Set<() => void>();
const notifyFlight = () => { for (const fn of FLIGHT_SUBS) fn(); };
const flightKey = (sid: string, peer: string) => `${sid}::${peer}`;

/**
 * 头像：有立绘用立绘，没有就用姓氏色块（不编造长相）。
 *
 * 2026-11-30：无图态从"一个灰字"升级成**色块 + 姓**（同名同色）。
 * 聊天窗一屏几十个头像，全靠首字容易糊成一片；颜色把人和人分开。
 */
function Avatar({ name, sagaId, size = 34 }: { name: string; sagaId: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  /** 面板每次打开都探一次最新图：刚画完的立绘不该被 404 的旧缓存挡回去 */
  const bust = useRef(Date.now()).current;
  const url = `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}&v=${bust}`;
  return (
    <span className="zc-ava" style={{ width: size, height: size }} title={name}>
      {failed || !name ? (
        <NameGlyph name={name || "？"} kind="person" shape="circle" size={Math.max(11, Math.round(size * 0.4))} />
      ) : (
        <img src={url} alt={name} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

/** 群头像：叠两个成员的小头像，一眼和私聊分开 */
function GroupAvatar({ members, sagaId, size = 34 }: { members: string[]; sagaId: string; size?: number }) {
  return (
    <span className="zc-ava zc-ava-g" style={{ width: size, height: size }}>
      <span className="zc-ava-g-cell"><Avatar name={members[0] || "？"} sagaId={sagaId} size={Math.round(size * 0.58)} /></span>
      <span className="zc-ava-g-cell"><Avatar name={members[1] || "？"} sagaId={sagaId} size={Math.round(size * 0.58)} /></span>
    </span>
  );
}

export function ChatCenter({ open, sessionId, sagaId, initialWith, currentRound, onClose }: Props) {
  /** 输入法组合态（2026-11-28）：打「（」时上屏的 Enter 不是发送键 */
  const composingRef = useRef(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [active, setActive] = useState<string>(initialWith || "");
  const [known, setKnown] = useState<string[]>([]);
  const [incoming, setIncoming] = useState<Array<{ id: string; from: string; round: number; ticket: string }>>([]);
  const [contacts, setContacts] = useState<string[]>([]);
  const [present, setPresent] = useState<string[]>([]);
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({});
  const [acquaintReason, setAcquaintReason] = useState("");
  const [me, setMe] = useState("");
  const [ticketLabel, setTicketLabel] = useState("传音符");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<null | "send" | "pull" | "skip" | "link" | "load">(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** 建群：选人 → 说第一句 → 群聊直接开张（2026-12-05 用户：传音要像微信/QQ） */
  const [showGroup, setShowGroup] = useState(false);
  const [groupPick, setGroupPick] = useState<string[]>([]);
  const [groupText, setGroupText] = useState("");
  const [pendingFrom, setPendingFrom] = useState<string[]>([]);
  const [openingInbound, setOpeningInbound] = useState<string | null>(null);
  const [, setFlightTick] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const openRef = useRef(open);
  openRef.current = open;
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const cb = () => setFlightTick((n) => n + 1);
    FLIGHT_SUBS.add(cb);
    return () => { FLIGHT_SUBS.delete(cb); };
  }, []);

  const reload = async (withName?: string) => {
    if (!sessionId) return;
    const q = withName ? `&with=${encodeURIComponent(withName)}` : "";
    const res = await fetch(`/api/game/world/thread?sessionId=${encodeURIComponent(sessionId)}${q}`);
    const d = await res.json().catch(() => null);
    if (!d?.ok) return;
    setSessions((d.sessions || []) as Session[]);
    setKnown((d.known || []) as string[]);
    setIncoming((d.incoming || []) as any[]);
    setContacts((d.contacts || []) as string[]);
    setPresent((d.present || []) as string[]);
    setCooldowns((d.cooldowns || {}) as Record<string, number>);
    setMe(d.me || "");
    setTicketLabel(d.labels?.ticket || "传音符");
    setPendingFrom((d.pendingFrom || []) as string[]);
    if (withName) {
      const list = (d.detail || []) as Doc[];
      setDoc(list[0] || null);
      const t = (d.sessions || []).find((s: Session) => s.title === withName);
      if (t) void markRead(t.id);
    } else {
      const first = (d.sessions || [])[0] as Session | undefined;
      if (!active && first) setActive(first.title);
    }
  };

  const markRead = async (threadId: string) => {
    if (!sessionId) return;
    await fetch("/api/game/world/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, action: "read", threadId }),
    }).catch(() => null);
  };

  useEffect(() => {
    if (!open || !sessionId) return;
    let alive = true;
    setBusy("load");
    (async () => {
      try {
        await reload(initialWith || undefined);
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, initialWith]);

  // 切会话：拉这个人的完整记录
  useEffect(() => {
    if (!open || !sessionId || !active) return;
    if (doc?.with === active) return;
    let alive = true;
    (async () => {
      try {
        await reload(active);
      } finally {
        if (alive) setBusy((b) => (b === "load" ? null : b));
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, active]);

  // 新消息滚到底：聊天窗停在最新一句，不让人自己找
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [doc?.messages?.length, doc?.id]);

  // 懒生成主动消息：点开亮红点的人时才由 LLM 按人设现写人话
  useEffect(() => {
    if (!open || !sessionId || !active) return;
    if (!pendingFrom.includes(active) || openingInbound === active) return;
    let alive = true;
    setOpeningInbound(active);
    (async () => {
      try {
        await fetch("/api/game/world/thread", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, action: "open_inbound", with: active }),
        });
        if (alive) await reload(active);
      } finally {
        if (alive) setOpeningInbound((cur) => (cur === active ? null : cur));
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, active, pendingFrom]);

  const post = async (payload: Record<string, unknown>) => {
    if (!sessionId) return null;
    const res = await fetch("/api/game/world/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, ...payload }),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d?.ok) {
      setMsg(d?.error || "没成功");
      return null;
    }
    return d;
  };

  const linked = useMemo(() => (active ? contacts.includes(active) : false), [contacts, active]);
  const pendingFromMe = useMemo(
    () => incoming.some((x) => x.from === active),
    [incoming, active]
  );
  const isGroupActive = useMemo(
    () => doc?.kind === "group" || sessions.some((s) => s.title === active && s.kind === "group"),
    [doc?.kind, sessions, active]
  );
  const coLocated = useMemo(() => (active ? present.includes(active) : false), [present, active]);
  const needsAcquaint = !!active && !isGroupActive && !linked && !coLocated;
  const canWrite = !!active && !needsAcquaint;

  const activeFlight = sessionId && active ? IN_FLIGHT.get(flightKey(sessionId, active)) : undefined;
  const activeSending = !!activeFlight;

  if (!open || !sessionId) return null;

  const send = async () => {
    const t = text.trim();
    const targetPeer = active;
    if (!t || !targetPeer || !sessionId) return;
    const key = flightKey(sessionId, targetPeer);
    if (IN_FLIGHT.has(key) || busy === "link") return;

    setMsg(null);
    setText("");
    const mine: Msg = {
      id: `tmp-${Date.now()}`,
      from: me || "你",
      round: doc?.lastRound || 0,
      text: t,
      by: "player",
    };
    const isGroup = doc?.kind === "group";
    setDoc((prev) =>
      prev && prev.with === targetPeer
        ? { ...prev, messages: [...prev.messages, mine] }
        : { id: "tmp", with: targetPeer, kind: isGroup ? "group" : "dm", members: [me, targetPeer], topic: "", intent: "chat", status: "open", messages: [mine], resolved: false }
    );
    IN_FLIGHT.set(key, { streaming: "", from: "", mine });
    notifyFlight();

    try {
      const res = await fetch("/api/game/world/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isGroup
          ? { sessionId, with: targetPeer, group: targetPeer, text: t }
          : { sessionId, with: targetPeer, text: t }),
      });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => null);
        if (activeRef.current === targetPeer) setMsg(d?.error || "没发出去");
        IN_FLIGHT.delete(key);
        notifyFlight();
        if (openRef.current && activeRef.current === targetPeer) await reload(targetPeer);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let acc = "";
      let curFrom = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";
        for (const p of parts) {
          const line = p.trim();
          if (!line.startsWith("data:")) continue;
          let evt: any = null;
          try {
            evt = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (evt.type === "token") {
            if (evt.from && evt.from !== curFrom) {
              acc = "";
              curFrom = evt.from;
            }
            acc += evt.content;
            const fl = IN_FLIGHT.get(key);
            if (fl) {
              fl.streaming = acc;
              fl.from = curFrom;
              notifyFlight();
            }
          } else if (evt.type === "warn") {
            if (activeRef.current === targetPeer) setMsg(evt.content || "这句没存上。");
          } else if (evt.type === "silent") {
            IN_FLIGHT.delete(key);
            notifyFlight();
            if (activeRef.current === targetPeer) {
              setMsg(`${evt.from || targetPeer}没有回复：${evt.reason || "他冷着脸不想理你"}`);
            }
            if (openRef.current && activeRef.current === targetPeer) await reload(targetPeer);
          } else if (evt.type === "done") {
            IN_FLIGHT.delete(key);
            notifyFlight();
            gameAudio.playSfx("chat");
            if (openRef.current && activeRef.current === targetPeer) await reload(targetPeer);
          }
        }
      }
    } catch {
      if (activeRef.current === targetPeer) setMsg("网断了，这句没回。");
      if (openRef.current && activeRef.current === targetPeer) await reload(targetPeer);
    } finally {
      IN_FLIGHT.delete(key);
      notifyFlight();
    }
  };

  const askAcquaint = async (who: string) => {
    if (!who || busy) return;
    setBusy("link");
    setMsg(null);
    try {
      const d = await post({ action: "acquaint", with: who, reason: acquaintReason.trim() });
      if (d) {
        setAcquaintReason("");
        setMsg(d.accepted ? `结识成功：${d.reason || "彼此留了传音"}` : `未能结识：${d.reason || "对方婉拒了"}`);
        await reload(active || who);
      }
    } finally {
      setBusy(null);
    }
  };

  const askLinkTo = async (who: string) => {
    if (!who || busy) return;
    setBusy("link");
    try {
      const d = await post({ action: "request", with: who });
      if (d) { setMsg(d.note || "递出去了。"); await reload(active || who); }
    } finally {
      setBusy(null);
    }
  };
  const askLink = () => (active ? askLinkTo(active) : Promise.resolve());

  /** 建群：后端 send(kind=group) 一次完成「建线程 + 第一句」，至少三个人（我 + 两位） */
  const createGroup = async () => {
    if (groupPick.length < 2 || busy) return;
    setBusy("link");
    const name = `群聊 · ${groupPick.slice(0, 2).join("、")}${groupPick.length > 2 ? "等" : ""}`;
    try {
      const d = await post({
        action: "send",
        kind: "group",
        with: name,
        members: groupPick,
        text: groupText.trim() || "都在吗？",
      });
      if (d) {
        setShowGroup(false);
        setGroupPick([]);
        setGroupText("");
        setActive(name);
        await reload(name);
        setMsg("群聊开张了。下一轮他们会各自接话。");
      }
    } finally {
      setBusy(null);
    }
  };

  const respond = async (from: string, accept: boolean) => {
    setBusy("link");
    try {
      const d = await post({ action: "respond", with: from, accept });
      if (d) { setMsg(d.note || ""); await reload(active || from); }
    } finally {
      setBusy(null);
    }
  };

  /**
   * 只要选定一个人就能写（2026-11-26）：聊天不锁窗，寄信也不需要先通传音。
   *
   * 2026-11-28 改口径：远近只决定「传音（即时）」还是「寄信（按脚程）」，
   * 不决定「能不能开口」，也**不制造等待**——寄出去就结束了，回信是他自己的事。
   */
  // 群聊/同地/门禁状态已在上方 early return 前计算完毕（避免 React #310 Hook 顺序错乱）

  /** 左列：已通但还没单开会话的人（像微信通讯录，点开就能说） */
  const norm = (s: string) => s.replace(/\s+/g, "");
  const sessionNames = new Set(
    sessions.flatMap((s) => [s.title, s.partner || ""]).filter(Boolean).map(norm)
  );
  const contactNames = new Set(contacts.filter(Boolean).map(norm));
  const freshContacts = contacts.filter((n) => n !== me && !sessionNames.has(norm(n)));
  /** 还没通、可以递名帖的人（已通、已在会话、已递过都排除，左列不留重复行） */
  const unlinked = known
    .filter((n) => n !== me && !contactNames.has(norm(n)) && !sessionNames.has(norm(n)) && !incoming.some((x) => norm(x.from) === norm(n)))
    .slice(0, 24);
  const groupCandidates = contacts.filter((n) => n !== me);

  return (
    <div className="zc-mask" onClick={onClose}>
      <div className="zc-panel" onClick={(e) => e.stopPropagation()}>
        <header className="zc-head">
          <div className="min-w-0">
            <p className="zc-title">传 音</p>
            <p className="zc-sub">
              私聊 · 群聊 · 结识；未通{ticketLabel}需先设法结识，当面可直接说话
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button className="zc-btn" onClick={() => { setShowGroup(true); setGroupPick([]); }} disabled={!!busy} title="选人开群">
              <span className="zc-btn-plus">+</span> 开群
            </button>
            <button className="zc-x" onClick={onClose} title="收起（消息不会丢）">✕</button>
          </div>
        </header>

        {showGroup && (
          <div className="zc-pop-mask" onClick={() => setShowGroup(false)}>
            <div className="zc-pop" onClick={(e) => e.stopPropagation()}>
              <div className="zc-pop-h">
                <p className="zc-pop-t">开一个群聊</p>
                <p className="zc-pop-s">只列已通{ticketLabel}的人；至少选两位，第一句发出即开张。</p>
              </div>
              <div className="zc-pop-grid">
                {groupCandidates.map((n) => {
                    const on = groupPick.includes(n);
                    return (
                      <button
                        key={n}
                        className={`zc-pick${on ? " on" : ""}`}
                        disabled={!!busy}
                        onClick={() => setGroupPick((p) => (on ? p.filter((x) => x !== n) : [...p, n]))}
                        title={on ? "再点一下移出" : "选进群"}
                      >
                        <Avatar name={n} sagaId={sagaId} size={46} />
                        <span className="zc-pick-n">{n}</span>
                        <i className="zc-pick-tick">✓</i>
                      </button>
                    );
                  })}
                {groupCandidates.length === 0 && (
                  <p className="zc-empty">还没有通了{ticketLabel}的人。先在左边递一份名帖。</p>
                )}
              </div>
              {groupCandidates.length > 0 && groupCandidates.length < 2 && (
                <p className="zc-pop-note">
                  群聊至少要两位已通{ticketLabel}的人。先在左边给其余人递名帖，等对方应下再来。
                </p>
              )}
              <div className="zc-pop-foot">
                <input
                  className="zc-field"
                  value={groupText}
                  placeholder="第一句说什么？（默认：都在吗？）"
                  maxLength={200}
                  disabled={!!busy}
                  onChange={(e) => setGroupText(e.target.value)}
                />
                <button className="zc-btn on" disabled={groupPick.length < 2 || !!busy} onClick={() => void createGroup()}>
                  {groupPick.length < 2 ? `还差 ${2 - groupPick.length} 人` : `开群（${groupPick.length + 1} 人）`}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="zc-body">
          {/* 左：会话 + 通讯录（微信式：永远有人可点，不做空盒子） */}
          <aside className="zc-list">
            {incoming.length > 0 && (
              <div className="zc-sec">
                <p className="zc-sec-h">待回应</p>
                {incoming.map((r) => (
                  <div key={r.id} className="zc-req">
                    <Avatar name={r.from} sagaId={sagaId} size={26} />
                    <span className="min-w-0 flex-1 truncate">
                      <b>{r.from}</b> 递来{r.ticket}
                    </span>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, true)}>应</button>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, false)}>不应</button>
                  </div>
                ))}
              </div>
            )}

            {sessions.length > 0 && (
              <div className="zc-sec">
                <p className="zc-sec-h">会话</p>
                {sessions.map((s) => (
                  <button
                    key={s.id}
                    className={`zc-row${active === s.title ? " on" : ""}`}
                    onClick={() => { setActive(s.title); setMsg(null); }}
                  >
                    {s.kind === "group"
                      ? <GroupAvatar members={s.members} sagaId={sagaId} />
                      : <Avatar name={s.partner || s.title} sagaId={sagaId} />}
                    <span className="zc-row-main">
                      <span className="zc-row-top">
                        <b className="truncate">{s.title}</b>
                        <em>{s.lastRound ? `第 ${s.lastRound} 轮` : ""}</em>
                      </span>
                      <span className="zc-row-last truncate">
                        {IN_FLIGHT.has(flightKey(sessionId, s.title))
                          ? "对方正在回复…"
                          : pendingFrom.includes(s.title)
                            ? "发来一条新消息"
                            : `${s.kind === "group" ? `群 · ${Math.max(1, s.members.length)} 人 · ` : ""}${s.waiting ? "正在说…" : s.lastText}`}
                      </span>
                    </span>
                    {(s.unread > 0 || pendingFrom.includes(s.title)) && (
                      <b className="zc-dot">{s.unread + (pendingFrom.includes(s.title) ? 1 : 0)}</b>
                    )}
                  </button>
                ))}
              </div>
            )}

            {(freshContacts.length > 0 || (sessions.length === 0 && incoming.length === 0)) && (
            <div className="zc-sec">
              <p className="zc-sec-h">联络人 · {freshContacts.length}</p>
              {freshContacts.map((n) => (
                <button
                  key={n}
                  className={`zc-row${active === n ? " on" : ""}`}
                  onClick={() => { setActive(n); setMsg(null); }}
                  title={`和 ${n} 说话`}
                >
                  <Avatar name={n} sagaId={sagaId} />
                  <span className="zc-row-main">
                    <span className="zc-row-top"><b className="truncate">{n}</b></span>
                    <span className="zc-row-last">{pendingFrom.includes(n) ? "发来一条新消息" : "已通 · 点开说话"}</span>
                  </span>
                  {pendingFrom.includes(n) ? <b className="zc-dot">1</b> : <span className="zc-on">通</span>}
                </button>
              ))}
              {freshContacts.length === 0 && sessions.length === 0 && incoming.length === 0 && (
                <p className="zc-empty">还没有通了{ticketLabel}的人。<br />从下面挑一位，先递名帖。</p>
              )}
            </div>
            )}

            {unlinked.length > 0 && (
              <div className="zc-sec">
                <p className="zc-sec-h">未结识</p>
                {unlinked.map((n) => (
                  <button
                    key={n}
                    className={`zc-row zc-row-dim${active === n ? " on" : ""}`}
                    onClick={() => { setActive(n); setMsg(null); }}
                    title={present.includes(n) ? `与 ${n} 当面交谈` : `设法结识 ${n}`}
                  >
                    <Avatar name={n} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top"><b className="truncate">{n}</b></span>
                      <span className="zc-row-last">
                        {present.includes(n)
                          ? "在场 · 点开当面聊"
                          : cooldowns[n]
                            ? `冷却中 · 第 ${cooldowns[n]} 轮后`
                            : "未通 · 点开设法结识"}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </aside>

          {/* 右：这段对话 */}
          <section className="zc-chat">
            {!active && (
              <div className="zc-blank">
                <div className="zc-blank-mark">音</div>
                <p className="zc-blank-t">传音</p>
                <p className="zc-blank-s">左列挑一个人说话；想同时叫上几个人，就开个群。</p>
                {sessions.length + freshContacts.length > 0 && (
                  <div className="zc-blank-row">
                    {[...sessions.map((s) => s.title), ...freshContacts].slice(0, 8).map((n) => (
                      <button
                        key={n}
                        className="zc-blank-ava"
                        onClick={() => { setActive(n); setMsg(null); }}
                        title={n}
                      >
                        <Avatar name={n} sagaId={sagaId} size={44} />
                        <span className="truncate">{n}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {active && (
              <>
                <div className="zc-chat-h">
                  <Avatar name={active} sagaId={sagaId} size={30} />
                  <div className="min-w-0 flex-1">
                    <p className="zc-chat-name">{active}</p>
                    <p className="zc-chat-sub">
                      {linked ? "已通" : coLocated ? "当面" : pendingFromMe ? "对方已递名帖，待回应" : "未结识"}
                    </p>
                  </div>
                  {pendingFromMe && (
                    <button className="zc-btn on" disabled={!!busy} onClick={() => void respond(active, true)}>
                      应下
                    </button>
                  )}
                </div>

                <div className="zc-scroll" ref={scrollRef}>
                  {!doc && linked && <p className="zc-empty">还没说过话。</p>}
                  {!doc && !linked && (
                    <p className="zc-empty">
                      {pendingFromMe
                        ? `他递了${ticketLabel}过来。应下就能说话。`
                        : `还没和${active}通${ticketLabel}——先递一份，等他应。`}
                    </p>
                  )}
                  {(doc?.messages || []).map((m) => (
                    <div key={m.id} className={`zc-m${m.by === "player" ? " me" : ""}`}>
                      {m.by !== "player" && <Avatar name={m.from} sagaId={sagaId} size={26} />}
                      <div className={`zc-bub${m.closing ? " closing" : ""}`}>
                        <p className="zc-bub-t">{m.text}</p>
                        <span className="zc-bub-m">
                          {m.by === "player" ? "你" : m.from} · 第 {m.round} 轮
                        </span>
                      </div>
                    </div>
                  ))}
                  {activeFlight && !(doc?.messages || []).some((m) => m.id === activeFlight.mine.id || (m.by === "player" && m.text === activeFlight.mine.text && m.round >= activeFlight.mine.round)) && (
                    <div className="zc-m me">
                      <div className="zc-bub">
                        <p className="zc-bub-t">{activeFlight.mine.text}</p>
                        <span className="zc-bub-m">你 · 刚发出</span>
                      </div>
                    </div>
                  )}
                  {activeFlight?.streaming && (
                    <div className="zc-m">
                      <Avatar name={activeFlight.from || active} sagaId={sagaId} size={26} />
                      <div className="zc-bub zc-stream">
                        <p className="zc-bub-t">{activeFlight.streaming}</p>
                        <span className="zc-bub-m">{activeFlight.from || active} · 正在说</span>
                      </div>
                    </div>
                  )}
                  {activeFlight && !activeFlight.streaming && (
                    <div className="zc-m">
                      <Avatar name={active} sagaId={sagaId} size={26} />
                      <div className="zc-bub zc-stream">
                        <p className="zc-bub-t">…</p>
                      </div>
                    </div>
                  )}
                  {openingInbound === active && (
                    <div className="zc-m">
                      <Avatar name={active} sagaId={sagaId} size={26} />
                      <div className="zc-bub zc-stream">
                        <p className="zc-bub-t">对方正在输入…</p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="zc-input">
                  {needsAcquaint ? (
                    <div className="rounded-lg border border-zinc-300/60 bg-zinc-50/70 p-2.5 text-xs text-zinc-700 space-y-2">
                      <p className="font-medium">
                        {pendingFromMe
                          ? `${active}给你递了${ticketLabel}，点上方「应下」即可互通。`
                          : `你们还不认识（未通${ticketLabel}且不在一处），先设法结识。`}
                      </p>
                      {cooldowns[active] ? (
                        <p className="text-amber-700">刚被婉拒过，需等到第 {cooldowns[active]} 轮后再试。</p>
                      ) : null}
                      {!pendingFromMe && (
                        <div className="flex items-center gap-2">
                          <input
                            className="zc-field flex-1"
                            value={acquaintReason}
                            placeholder="附一句结识由头（可选，如：刚才渡口见过一面）"
                            maxLength={100}
                            disabled={!!busy}
                            onChange={(e) => setAcquaintReason(e.target.value)}
                          />
                          <button
                            className="zc-btn on"
                            disabled={!!busy || !!cooldowns[active]}
                            onClick={() => void askAcquaint(active)}
                          >
                            {busy === "link" ? "推演中…" : "设法结识"}
                          </button>
                        </div>
                      )}
                      {msg && <p className="zc-msg">{msg}</p>}
                    </div>
                  ) : (
                    <>
                      <div className="zc-input-row">
                        <input
                          className="zc-field"
                          value={text}
                          placeholder={canWrite ? `对${active}说……` : `先跟${active}通了${ticketLabel}才能说`}
                          maxLength={200}
                          disabled={!canWrite || activeSending || busy === "link"}
                          onChange={(e) => setText(e.target.value)}
                          onCompositionStart={() => { composingRef.current = true; }}
                          onCompositionEnd={() => { composingRef.current = false; }}
                          onKeyDown={(e) => {
                            // 组合态里的 Enter 是"上屏"（打括号最常撞的就是它），不发
                            if (shouldSendOnKey(e, composingRef.current) === "send") {
                              e.preventDefault();
                              void send();
                            }
                          }}
                        />
                        <button className="zc-send" disabled={!canWrite || !text.trim() || activeSending || busy === "link"} onClick={() => void send()}>
                          {activeSending ? "…" : "发送"}
                        </button>
                      </div>
                      <div className="zc-foot">
                        <span className="zc-hint">
                          发出即会收到回复；对方若不愿接话，会给出理由。
                        </span>
                      </div>
                      {msg && <p className="zc-msg">{msg}</p>}
                    </>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
