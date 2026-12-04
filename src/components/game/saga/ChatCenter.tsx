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

/** 约定（P1）：他应下的、你应下的，以及到期没有 */
interface PromiseRow {
  id: string;
  by: string;
  what: string;
  dueRound: number;
  status: "open" | "due" | "kept" | "broken";
  assumedDue: boolean;
  line: string;
}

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
  const [me, setMe] = useState("");
  const [ticketLabel, setTicketLabel] = useState("传音符");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<null | "send" | "pull" | "skip" | "link" | "load">(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** 建群：选人 → 说第一句 → 群聊直接开张（2026-12-05 用户：传音要像微信/QQ） */
  const [showGroup, setShowGroup] = useState(false);
  const [groupPick, setGroupPick] = useState<string[]>([]);
  const [groupText, setGroupText] = useState("");
  /** 他此刻的心情（引擎态，过期自动消失） */
  const [mood, setMood] = useState("");
  /** 你俩之间还没了的事 */
  const [promises, setPromises] = useState<PromiseRow[]>([]);
  /** 这一句落地了什么（"他应下：…"）：聊完有东西不一样的即时证据 */
  const [trace, setTrace] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  /** 正在流式生成的那一句（他还没说完时，一个字一个字长出来） */
  const [streaming, setStreaming] = useState("");
  /** 群里正在说话的是谁（气泡上要标名字，私聊为空） */
  const [streamFrom, setStreamFrom] = useState("");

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
    setMe(d.me || "");
    setTicketLabel(d.labels?.ticket || "传音符");
    setMood(d.mood || "");
    setPromises((d.promises || []) as PromiseRow[]);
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

  if (!open || !sessionId) return null;

  const send = async () => {
    const t = text.trim();
    if (!t || busy || !active) return;
    setBusy("send");
    setMsg(null);
    setText("");
    // 先把玩家这句挂上去（微信就是这样：说出去就在那儿），再等它一个字一个字长出来
    const mine: Msg = {
      id: `tmp-${Date.now()}`,
      from: me || "你",
      round: doc?.lastRound || 0,
      text: t,
      by: "player",
    };
    const isGroup = doc?.kind === "group";
    setDoc((prev) =>
      prev
        ? { ...prev, messages: [...prev.messages, mine] }
        : { id: "tmp", with: active, kind: "dm", members: [me, active], topic: "", intent: "chat", status: "open", messages: [mine], resolved: false }
    );
    setStreaming("");
    setStreamFrom("");
    setTrace([]);

    try {
      const res = await fetch("/api/game/world/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 群聊：active 是群名；后端靠 kind 认出是群线程，群名只用来定位
        body: JSON.stringify(isGroup
          ? { sessionId, with: active, group: active, text: t }
          : { sessionId, with: active, text: t }),
      });
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => null);
        setMsg(d?.error || "没发出去");
        await reload(active);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let acc = "";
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
            if (evt.from && evt.from !== streamFrom) {
              acc = "";
              setStreamFrom(evt.from);
            }
            acc += evt.content;
            setStreaming(acc);
          } else if (evt.type === "warn") {
            setMsg(evt.content || "这句没存上。");
          } else if (evt.type === "letter") {
            // 寄信（2026-11-26）：人不在身边，这句话走驿站，不当场回。
            // 明确告诉他"几回合到"，而不是让他干等一段永远不会来的流。
            setStreaming("");
            setStreamFrom("");
            setMsg(evt.notice || "信已寄出。");
            await reload(active);
          } else if (evt.type === "done") {
            setStreaming("");
            setStreamFrom("");
            // 这句落地了什么（心情/约定/遭遇/提到的人）——即时可见的那一档
            if (Array.isArray(evt.delta?.notes) && evt.delta.notes.length) {
              setTrace(evt.delta.notes as string[]);
            }
            await reload(active);
          }
        }
      }
    } catch {
      setMsg("网断了，这句没回。");
      await reload(active);
    } finally {
      setStreaming("");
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
  const canWrite = !!active;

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
              私聊 · 群聊 · 递帖；{ticketLabel}通了即时到，断了按脚程寄信，不用等回音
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
                        {s.kind === "group" ? `群 · ${Math.max(1, s.members.length)} 人 · ` : ""}
                        {s.waiting ? "正在说…" : s.lastText}
                      </span>
                    </span>
                    {s.unread > 0 && <b className="zc-dot">{s.unread}</b>}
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
                    <span className="zc-row-last">已通 · 点开说话</span>
                  </span>
                  <span className="zc-on">通</span>
                </button>
              ))}
              {freshContacts.length === 0 && sessions.length === 0 && incoming.length === 0 && (
                <p className="zc-empty">还没有通了{ticketLabel}的人。<br />从下面挑一位，先递名帖。</p>
              )}
            </div>
            )}

            {unlinked.length > 0 && (
              <div className="zc-sec">
                <p className="zc-sec-h">递名帖</p>
                {unlinked.map((n) => (
                  <button
                    key={n}
                    className="zc-row zc-row-dim"
                    disabled={!!busy}
                    onClick={() => void askLinkTo(n)}
                    title={`给 ${n} 递${ticketLabel}`}
                  >
                    <Avatar name={n} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top"><b className="truncate">{n}</b></span>
                      <span className="zc-row-last">未通 · 点一下递帖</span>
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
                      {(() => {
                        // 信的到达判定（2026-11-26）：寄出的信要过两回合才送到，
                        // 别让玩家以为"他不理我"——先告诉他信到哪了。
                        if (doc?.status === "awaiting") {
                          const left = Math.max(0, (doc.lastRound || 0) + 2 - (currentRound || 0));
                          return left > 0 ? `信在路上 · 约 ${left} 回合后到` : "信已送到，等他拆";
                        }
                        return linked ? "已通" : pendingFromMe ? "对方已递名帖，待回应" : "尚未建立";
                      })()}
                      {mood ? ` · 此刻：${mood}` : ""}
                      {doc?.topic ? ` · ${doc.topic}` : ""}
                    </p>
                  </div>
                  {!linked && !pendingFromMe && (
                    <button className="zc-btn" disabled={!!busy} onClick={() => void askLink()}>
                      递{ticketLabel}
                    </button>
                  )}
                  {pendingFromMe && (
                    <button className="zc-btn on" disabled={!!busy} onClick={() => void respond(active, true)}>
                      应下
                    </button>
                  )}
                </div>

                {promises.length > 0 && (
                  <div className="zc-know">
                    {promises.slice(0, 3).map((p) => (
                      <span
                        key={p.id}
                        className={`zc-tag${p.status === "due" ? " due" : ""}${p.status === "broken" ? " done" : ""}`}
                        title={p.line}
                      >
                        {p.by === me ? "己方应下" : "对方应下"}：{p.what}
                        {p.status === "due" ? "·到期" : p.status === "broken" ? "·没做到" : ""}
                      </span>
                    ))}
                  </div>
                )}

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
                  {streaming && (
                    <div className="zc-m">
                      <Avatar name={streamFrom || active} sagaId={sagaId} size={26} />
                      <div className="zc-bub zc-stream">
                        <p className="zc-bub-t">{streaming}</p>
                        <span className="zc-bub-m">{streamFrom || active} · 正在说</span>
                      </div>
                    </div>
                  )}
                  {!streaming && busy === "send" && (
                    <div className="zc-m">
                      <Avatar name={active} sagaId={sagaId} size={26} />
                      <div className="zc-bub zc-stream">
                        <p className="zc-bub-t">…</p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="zc-input">
                  <div className="zc-input-row">
                    <input
                      className="zc-field"
                      value={text}
                      placeholder={canWrite ? `对${active}说……` : `先跟${active}通了${ticketLabel}才能说`}
                      maxLength={200}
                      disabled={!canWrite || !!busy}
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
                    <button className="zc-send" disabled={!canWrite || !text.trim() || !!busy} onClick={() => void send()}>
                      {busy === "send" ? "…" : "发送"}
                    </button>
                  </div>
                  <div className="zc-foot">
                    <span className="zc-hint">
                      发出即会收到回复；对方若不愿接话，会给出理由。
                    </span>
                  </div>
                  {trace.length > 0 && (
                    <p className="zc-trace">{trace.join(" · ")}</p>
                  )}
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
