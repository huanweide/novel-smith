"use client";

/**
 * SocialPanel —— 交互（关系与动作的唯一页面）
 *
 * 用户定调（2026-11-17 夜）：
 *   「所有角色（含 NPC 与 NPC、NPC 与玩家）均通过同一交互页面和交互函数进行操作，
 *     交互内容包括战斗、切磋、添加好友等」
 *   「默认流程为 NPC 先发起交互函数，加好友成功后才能互相传音」
 *   「接收方如果发生什么之类可主动销毁传音符（玩家也可以）」
 *   「玩家独有权限为开设群聊阵盘并拉好友加入」
 *
 * 所以这一页不是"聊天页的另一种皮"，而是**动作页**：传音只是其中一个动词。
 * 四条界面上必须成立的规矩：
 *   ① 动词永远全在——不能点的灰着，并把**理由**写在旁边（好感只改难度，不删选项）；
 *   ② 关系状态与通道状态分开显示（"他是你师兄"与"传音通了没"是两件事）；
 *   ③ 他自己为什么来找你，要说出来（不许变成"系统随机给你发消息"）；
 *   ④ 群聊阵盘的建群按钮只对玩家出现——NPC 只能被拉进去。
 */

import { useEffect, useMemo, useState } from "react";
import { canDissolve } from "@/core/game/bond-law";
import type { BondKind } from "@/core/game/world-contacts";

interface Friend {
  name: string;
  bond: string;
  bondLabel: string;
  since: number;
}

interface Verb {
  id: string;
  label: string;
  group: "关系" | "往来" | "交手" | "事务";
  where: "here" | "either" | "remote";
  hint: string;
  allowed: boolean;
  reason: string;
  playerOnly: boolean;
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
  hisMotive: { verb: string; reason: string } | null;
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
  verbs: Verb[];
  log: LogLine[];
  fresh?: string[];
  towardPlayer?: Array<{ actor: string; verb: string; line: string; reason: string }>;
}

/** 一拍里的一个 NPC 主动结果——默认只给结论，展开才推演全程 */
interface ActionOutcome {
  actor: string;
  target: string;
  verb: string;
  result: string;
  reason?: string;
  round: number;
}
interface ExpandedProcess {
  stages: string[];
  text: string;
  summary: string;
}

/**
 * 这些动作不再走"交互接口"，而是**直接写进正文**（2026-11-28）。
 *
 * 用户原话：「不需要等，比如发起切磋，你需要等待不行的」。
 * 交互接口能判"能不能做"，判不了"做成什么样"——那本来就该是叙事的事。
 * 所以点一下等于替玩家写下这一句，结果（见不到、被拒、被暴打）全在正文里。
 */
const NARRATED_VERBS = new Set([
  "spar", "fight", "kill", "gift", "escort", "dissolve", "post", "mail",
]);

/**
 * 把动作拼成一句"玩家想做什么"。
 *
 * 注意措辞：全是"想/要/当面把…"这种**尝试**语气，不留任何"已经成了"的暗示。
 * 结果不许在这里被承诺——被拒、见不到、被打，都是合法的下一步。
 */
function actedLine(verbId: string, target: string, subject: string): string {
  const s = (subject || "").trim();
  switch (verbId) {
    case "spar":
      return `想与${target}切磋，点到为止`;
    case "fight":
      return `与${target}动手`;
    case "kill":
      return `对${target}下手`;
    case "gift":
      return s ? `把「${s}」送给${target}` : `要送${target}一件东西`;
    case "escort":
      return `护送${target}一程`;
    case "dissolve":
      return `当面与${target}把名分断掉——从今往后只是相识`;
    case "post":
      return s ? `发帖：${s}` : `贴一张帖子`;
    case "mail":
      return s ? `给${target}寄一封信：${s}` : `给${target}寄一封信`;
    default:
      return s;
  }
}

interface Props {
  open: boolean;
  sessionId: string | null;
  sagaId: string;
  /** 从人物卡点进来时直接开这个人 */
  initialWith?: string;
  onClose: () => void;
  /** 打开传音（聊天记录在那边：一个动词一件事，聊天是其中最长的那件） */
  onOpenChat?: (name: string) => void;
  /**
   * 把这一下写进正文（2026-11-28）。
   *
   * 有了它，切磋/交手/下手/送礼/护送/断义/发帖/寄信就不再走"先提交、再结算"的老路：
   * 点一下 = 替玩家写下一句行动，成没成看正文。没有这个 prop 时退回旧路（兼容）。
   */
  onAct?: (text: string) => void;
}

/** 头像：有立绘用立绘，没有就用姓氏首字（不编造长相） */
function Avatar({ name, sagaId, size = 32 }: { name: string; sagaId: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const url = `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}`;
  return (
    <span className="zc-ava" style={{ width: size, height: size }} title={name}>
      {failed || !name ? <span className="zc-ava-f">{(name || "？").slice(0, 1)}</span> : (
        <img src={url} alt={name} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

const GROUPS: Array<Verb["group"]> = ["关系", "往来", "交手", "事务"];

/**
 * 按钮里只放半句理由：完整的放 title。
 * 一格不到 80px，整句塞进去会撑成三行的方块——理由要说，但不能把格子撑坏。
 *
 * 2026-11-28：原来这里写「要 N 回合」。回合数这个说法整个废了——
 * 动手的事当场就在正文里出结果，没有"排队等几回合"。只剩"当面/远程"。
 */
function shortWhy(v: Verb): string {
  if (v.allowed) return v.where === "here" ? "当面" : "远程";
  const s = v.reason || "不可";
  // 8 个字：一格 ~74px，再多就折行把格子撑破；完整的在 title 里，悬停可看
  return s.length > 8 ? s.slice(0, 7) + "…" : s;
}

/**
 * 可以**请求**的关系。
 *
 * 这里没有「血亲」——血缘不是求来的，是开局就定死的那张关系表，只能看。
 * 也没有「仇敌」——结仇是打出来的（交手/偷窃被发现），不是求出来的。
 */
const BONDS: Array<{ key: string; label: string; verb: string }> = [
  { key: "master", label: "拜师", verb: "拜他为师" },
  { key: "disciple", label: "收徒", verb: "收他为徒" },
  { key: "sworn", label: "结义", verb: "与他结义" },
  { key: "peer", label: "同门", verb: "认他作同门" },
  { key: "ally", label: "结盟", verb: "与他结盟" },
  { key: "lover", label: "道侣", verb: "与他结为道侣" },
  { key: "comrade", label: "战友", verb: "认他作战友" },
];

/** 一次关系请求的过程：从你怎么开口，到你怎么知道成没成 */
interface BondStep {
  stage: "ask" | "reach" | "read" | "answer";
  text: string;
}
interface BondProc {
  want: string;
  wantLabel: string;
  target: string;
  allowed: boolean;
  steps: BondStep[];
  verdict: "accepted" | "refused" | "undecided" | null;
  note?: string;
}

export function SocialPanel({ open, sessionId, sagaId, initialWith, onClose, onOpenChat, onAct }: Props) {
  const [data, setData] = useState<Payload | null>(null);
  const [active, setActive] = useState(initialWith || "");
  const [subject, setSubject] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "load" | "call" | "respond" | "sever" | "bond" | "unbind" | "step">(null);
  /** 正在请求哪一项关系（点 chip 后展开输入框） */
  const [reqWant, setReqWant] = useState<{ key: string; label: string } | null>(null);
  /** 你想怎么开口——这句话会被送进去，也可以空着让他替你想 */
  const [bondWords, setBondWords] = useState("");
  /** 上一次请求的过程（成没成都摆在这里，不只给一个结果） */
  const [bondProc, setBondProc] = useState<BondProc | null>(null);
  /** NPC 主动行动：这一拍的结果 + 玩家点开的全程推演 */
  const [outcomes, setOutcomes] = useState<ActionOutcome[]>([]);
  const [expanded, setExpanded] = useState<Record<string, ExpandedProcess>>({});
  const [expanding, setExpanding] = useState<string | null>(null);
  /** 详细推演开关：默认关（省 token），开了就每拍自动展开 */
  const [detailProcess, setDetailProcess] = useState(false);
  useEffect(() => {
    if (typeof window !== "undefined") setDetailProcess(localStorage.getItem("novel-smith:detail-process") === "1");
  }, []);
  const toggleDetailProcess = () => {
    const next = !detailProcess;
    setDetailProcess(next);
    if (typeof window !== "undefined") localStorage.setItem("novel-smith:detail-process", next ? "1" : "0");
    setMsg(next ? "详细推演已开：每一拍都会复现全程（多花 token）" : "详细推演已关：默认只给结果，点展开才推演");
  };

  const load = async (withName?: string) => {
    if (!sessionId) return;
    const q = withName ? `&with=${encodeURIComponent(withName)}` : "";
    const res = await fetch(`/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}${q}`);
    const d = await res.json().catch(() => null);
    if (d?.ok) setData(d as Payload);
  };

  useEffect(() => {
    if (!open || !sessionId) return;
    let alive = true;
    setBusy("load");
    (async () => {
      try {
        await load(initialWith || undefined);
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, initialWith]);

  const post = async (payload: Record<string, unknown>, kind: typeof busy) => {
    if (!sessionId) return null;
    setBusy(kind);
    setMsg(null);
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, with: active, ...payload }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "没成");
        return null;
      }
      return d;
    } finally {
      setBusy(null);
    }
  };

  const pick = (name: string) => {
    setActive(name);
    setMsg(null);
    setSubject("");
    setMembers([]);
    // 换人就把上一个人的请求过程与草稿清掉——别让张三的拒绝挂在李四头上
    setReqWant(null);
    setBondWords("");
    setBondProc(null);
    void load(name);
  };

  const call = async (verb: Verb) => {
    if (!active) return;
    if ((verb.id === "talk" || verb.id === "ally" || verb.id === "warn") && !subject.trim()) {
      setMsg(`先说一句要${verb.label}的话。`);
      return;
    }
    if (verb.id === "group" && members.length < 2) {
      setMsg("阵盘至少拉两个人。");
      return;
    }
    // 发帖/寄信要有内容——空帖子、白纸寄不出去，这一条在本地就挡掉，不白烧模型
    if ((verb.id === "post" || verb.id === "mail") && !subject.trim()) {
      setMsg(`先写${verb.id === "post" ? "帖子" : "信"}的内容。`);
      return;
    }
    /**
     * 动手的事直接进正文（2026-11-28）：
     * 不再"提交 → 等结算"，点一下就是替玩家写下这一句，
     * 见不见得到人、答不答应、打不打得过，全在下一段正文里。
     */
    if (onAct && NARRATED_VERBS.has(verb.id)) {
      onAct(actedLine(verb.id, active, subject));
      setSubject("");
      setMsg("这一步已经写进正文了——关掉这扇窗就能看。");
      onClose();
      return;
    }
    const d = await post({
      action: "call",
      verb: verb.id,
      text: subject.trim() || undefined,
      subject: subject.trim() || undefined,
      members: verb.id === "group" ? members : undefined,
    }, "call");
    if (d) {
      setMsg(d.note || "办成了。");
      if (verb.id !== "group") setSubject("");
      await load(active);
    }
  };

  const respond = async (from: string, accept: boolean) => {
    setActive(from);
    const d = await post({ action: "respond", with: from, accept }, "respond");
    if (d) {
      setMsg(d.note || "");
      await load(from);
    }
  };

  const sever = async () => {
    if (!active) return;
    const d = await post({ action: "sever", with: active, reason: "不想再让他找到我" }, "sever");
    if (d) {
      setMsg(d.note || "");
      await load(active);
    }
  };

  /**
   * 请求一段关系。**不是点一下就成**：
   * 先把想说的话递过去，由对方当场回应——过程一段段摆出来，成没成都看得见。
   */
  const requestBond = async (key: string, label: string) => {
    if (!active) return;
    setBondProc({ want: key, wantLabel: label, target: active, allowed: true, steps: [], verdict: null });
    const d = await post({ action: "request-bond", with: active, bond: key, words: bondWords.trim() || undefined }, "bond");
    setBusy(null);
    if (!d) return;
    if (!d.ok) {
      setMsg(d.error || "没求成");
      setBondProc(null);
      return;
    }
    setBondProc({
      want: key,
      wantLabel: label,
      target: active,
      allowed: d.allowed !== false,
      steps: Array.isArray(d.steps) ? d.steps : [],
      verdict: d.verdict || null,
      note: d.note,
    });
    setBondWords("");
    setReqWant(null);
    if (d.allowed !== false) await load(active);
    else setMsg(d.note || "");
  };

  /** 断一段关系（血亲断不了，按钮就不出现） */
  const unbind = async () => {
    if (!active) return;
    const d = await post({ action: "unbind", with: active }, "unbind");
    setBusy(null);
    if (d?.ok) {
      setMsg(d.note || "");
      setBondProc(null);
      await load(active);
    } else {
      setMsg(d?.error || "断不了");
    }
  };

  const step = async () => {
    const d = await post({ action: "step" }, "step");
    if (!d) return;
    setMsg(d.note || "");
    // 这一拍的结果：默认只落结论，不推演；展开是玩家主动点的事
    const list: ActionOutcome[] = (d.towardPlayer || []).map((t: any, i: number) => ({
      actor: String(t.actor || ""), target: active || "", verb: `${String(t.verb || "交互")}#${i}`, // 序号让 key 唯一，展示时再剥
      result: String(t.line || t.note || ""), reason: String(t.reason || ""),
      round: Number(d.round || 0),
    }));
    setOutcomes(list);
    setExpanded({});
    await load(active);
    if (detailProcess && list.length) {
      // 详细推演开着：一次展开最近一件，其余仍可手动点（避免一拍烧多次 token）
      await expandOutcome(list[list.length - 1]);
    }
  };

  /** 点开才推演：一次调用复现全程，写进亲历者记忆（服务端做） */
  const expandOutcome = async (o: ActionOutcome) => {
    const key = `${o.actor}|${o.verb}|${o.round}`;
    if (expanded[key] || expanding === key) return;
    setExpanding(key);
    try {
      const res = await fetch("/api/game/world/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          outcome: {
            actor: o.actor, target: o.target, verb: o.verb.replace(/#\d+$/, ""),
            result: o.result, reason: o.reason, round: o.round,
          },
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setMsg(d?.error || "这一次没能复现出过程——结果仍有效，可再试一次");
        return;
      }
      setExpanded((prev) => ({ ...prev, [key]: { stages: d.stages || [], text: d.text || "", summary: d.summary || "" } }));
    } catch (e: any) {
      setMsg(`展开失败：${e?.message || "未知错误"}`);
    } finally {
      setExpanding(null);
    }
  };

  const byGroup = useMemo(() => {
    const map: Record<string, Verb[]> = { 关系: [], 往来: [], 交手: [], 事务: [] };
    for (const v of data?.verbs || []) (map[v.group] || (map[v.group] = [])).push(v);
    return map;
  }, [data?.verbs]);

  if (!open || !sessionId) return null;

  const contacts = data?.friends || [];
  const knownList = (data?.known || []).filter((n) => n !== data?.me);
  const t = data?.target || null;
  const canGroup = (data?.verbs || []).some((v) => v.id === "group" && v.allowed);

  return (
    <div className="zc-mask" onClick={onClose}>
      <div className="zc-panel" onClick={(e) => e.stopPropagation()}>
        <header className="zc-head">
          <div className="min-w-0">
            <p className="zc-title">走 动</p>
            <p className="zc-sub">
              你和 NPC 用同一套动作 · 先递{data?.labels.ticket || "传音符"}才能传音 · 不想理就断 · 他也会自己动
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              className={`zc-btn${detailProcess ? " on" : ""}`}
              disabled={!!busy}
              onClick={toggleDetailProcess}
              title="详细推演：开＝每拍自动复现最近一件（多花 token）；关＝默认只给结果，点展开才推演"
            >
              {detailProcess ? "详推 · 开" : "详推"}
            </button>
            <button className="zc-btn" disabled={!!busy} onClick={() => void step()} title="让 NPC 按自己的动机走一步（同一批函数）">
              {busy === "step" ? "…" : "让他动"}
            </button>
            <button className="zc-x" onClick={onClose} title="收起">✕</button>
          </div>
        </header>

        {/* 这一拍的结果：默认只给一行有逻辑的结论；点「展开」才让 LLM 复现全程 */}
        {outcomes.length > 0 && (
          <div className="zc-outcomes">
            <p className="zc-outcomes-h">这一拍发生了什么<span>　结果先摆着，过程点开才推演</span></p>
            {outcomes.map((o) => {
              const key = `${o.actor}|${o.verb}|${o.round}`;
              const ex = expanded[key];
              return (
                <div key={key} className="zc-outcome">
                  <div className="zc-outcome-row">
                    <span className="zc-outcome-line">{o.actor}{o.target ? ` → ${o.target}` : ""} · {o.verb.replace(/#\d+$/, "")}：{o.result}</span>
                    <button
                      className="zc-outcome-btn"
                      disabled={!!expanding}
                      onClick={() => void expandOutcome(o)}
                      title="让 LLM 复现这一件的全程，写进亲历者记忆（只调一次）"
                    >
                      {expanding === key ? "推演中…" : ex ? "收起过程" : "展开过程"}
                    </button>
                  </div>
                  {ex && (
                    <ol className="zc-outcome-stages">
                      {ex.stages.map((s, i) => <li key={i}>{s}</li>)}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="zc-body">
          {/* 左：好友与待办 */}
          <aside className="zc-list">
            {(data?.incoming || []).length > 0 && (
              <div className="zc-apply" style={{ borderBottom: "1px solid var(--nv-border-2, #ddd)" }}>
                <p className="zc-apply-h">等你应</p>
                {(data?.incoming || []).map((r) => (
                  <div key={r.from} className="zc-req">
                    <Avatar name={r.from} sagaId={sagaId} size={24} />
                    <span className="min-w-0 flex-1 truncate">
                      <b>{r.from}</b> 递了{r.ticket}{r.bond ? `（${r.bond}）` : ""}
                    </span>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, true)}>应</button>
                    <button className="zc-mini" disabled={!!busy} onClick={() => void respond(r.from, false)}>不应</button>
                  </div>
                ))}
              </div>
            )}

            {contacts.length === 0 && (data?.outgoing || []).length === 0 && (
              <p className="zc-empty">
                还没有通传音的人。<br />点下面名录里的人，递一份{data?.labels.ticket || "传音符"}。
              </p>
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
                <p className="zc-apply-h" style={{ padding: "6px 10px 0" }}>递出去还没应</p>
                {(data?.outgoing || []).map((o) => (
                  <button key={o.to} className={`zc-row${active === o.to ? " on" : ""}`} onClick={() => pick(o.to)}>
                    <Avatar name={o.to} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top"><b className="truncate">{o.to}</b><em>待应</em></span>
                      <span className="zc-row-last truncate">第 {o.round} 轮递的</span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {(data?.severed || []).length > 0 && (
              <>
                <p className="zc-apply-h" style={{ padding: "6px 10px 0" }}>已断</p>
                {(data?.severed || []).map((s) => (
                  <button key={s.with} className={`zc-row${active === s.with ? " on" : ""}`} onClick={() => pick(s.with)}>
                    <Avatar name={s.with} sagaId={sagaId} />
                    <span className="zc-row-main">
                      <span className="zc-row-top"><b className="truncate">{s.with}</b><em>断了</em></span>
                      <span className="zc-row-last truncate">{s.by}销毁 · {s.reason || "没留话"}</span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {knownList.length > 0 && (
              <>
                <p className="zc-apply-h" style={{ padding: "8px 10px 0" }}>名录里的人</p>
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

          {/* 右：动作 */}
          <section className="zc-chat">
            {!active && (
              <p className="zc-empty">左边挑一个人。<br />每个动作对任何人都在——能不能点，旁边会写为什么。</p>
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
                  {onOpenChat && (
                    <button className="zc-btn" disabled={!!busy} onClick={() => onOpenChat(active)}>
                      往来记录
                    </button>
                  )}
                </div>

                {/* 他的动机：不许变成"系统随机发消息" */}
                {t?.hisMotive && (
                  <p className="zs-why-line">
                    他这会儿的念头：{t.hisMotive.reason}
                  </p>
                )}

                <div className="zc-scroll" style={{ gap: 12 }}>
                  <div className="zs-sec">说一句 / 写下来（传音 · 结盟 · 示警 · 帖子 · 信）</div>
                  <input
                    className="zc-field"
                    value={subject}
                    placeholder={
                      t?.state === "friends"
                        ? `对${active}说……（发帖/寄信也写在这里）`
                        : `还没通传音——可以先递帖，或者给他寄一封信`
                    }
                    maxLength={200}
                    onChange={(e) => setSubject(e.target.value)}
                  />

                  {GROUPS.map((g) => (
                    <div key={g}>
                      <div className="zs-sec">{g}</div>
                      <div className="zs-grid">
                        {(byGroup[g] || []).map((v) => (
                          <button
                            key={v.id}
                            className={`zs-verb${v.allowed ? "" : " off"}`}
                            disabled={!v.allowed || !!busy}
                            title={v.allowed ? v.hint : v.reason}
                            onClick={() => void call(v)}
                          >
                            <b>{v.label}</b>
                            <i>{shortWhy(v)}</i>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}

                  {canGroup && (
                    <>
                      <div className="zs-sec">阵盘里拉谁（群聊是你的权限，至少两人）</div>
                      <div className="zc-chips">
                        {contacts.map((f) => (
                          <button
                            key={f.name}
                            className={`zc-chip${members.includes(f.name) ? " on" : ""}`}
                            onClick={() =>
                              setMembers((p) => (p.includes(f.name) ? p.filter((x) => x !== f.name) : [...p, f.name]))
                            }
                          >
                            {f.name}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  <div className="zs-sec">
                    求一段关系（不是点一下就成——他得应）
                    {t?.bondLabel && t.state === "friends" && (
                      <span className="ml-1 text-[var(--nv-text-muted)]">· 现在是：{t.bondLabel}</span>
                    )}
                  </div>
                  <div className="zc-chips">
                    {BONDS.map((b) => (
                      <button
                        key={b.key}
                        className={`zc-chip${reqWant?.key === b.key ? " on" : ""}`}
                        disabled={!!busy}
                        title={`向他${b.verb}`}
                        onClick={() => {
                          setReqWant(b);
                          setBondWords("");
                          setBondProc(null);
                        }}
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>

                  {/* 点了一项关系：先写你想怎么开口，再递过去 */}
                  {reqWant && (
                    <div className="zc-reqbox">
                      <p className="zc-reqbox-h">
                        你想怎么开口，求他{reqWant.label === "拜师" ? "收你为徒" : reqWant.label === "收徒" ? "做你的徒弟" : reqWant.label}？
                        <span className="text-[var(--nv-text-muted)]">（可空着，他替你想）</span>
                      </p>
                      <input
                        className="zc-field"
                        value={bondWords}
                        placeholder="例如：我想跟着你学看药性，脏活累活我全包"
                        maxLength={160}
                        onChange={(e) => setBondWords(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void requestBond(reqWant.key, reqWant.label); } }}
                      />
                      <div className="flex items-center gap-2">
                        <button
                          className="zc-btn"
                          disabled={!!busy}
                          onClick={() => void requestBond(reqWant.key, reqWant.label)}
                        >
                          {busy === "bond" ? "他正在想…" : "递过去"}
                        </button>
                        <button className="zc-mini" onClick={() => setReqWant(null)}>算了</button>
                      </div>
                    </div>
                  )}

                  {/* 过程：开口 → 够不够得着 → 他怎么想 → 他怎么回。一步都不省 */}
                  {bondProc && bondProc.steps.length > 0 && (
                    <div className={`zc-proc${bondProc.allowed === false ? " blocked" : ""}`}>
                      <div className="zc-proc-h">
                        {bondProc.allowed === false
                          ? "话没能递到他跟前"
                          : bondProc.verdict === "accepted"
                            ? `${bondProc.target}应了`
                            : bondProc.verdict === "refused"
                              ? `${bondProc.target}回绝了`
                              : bondProc.verdict === "undecided"
                                ? `${bondProc.target}没给准话`
                                : `${bondProc.target}的回应`}
                      </div>
                      <ol className="zc-proc-steps">
                        {bondProc.steps.map((s, i) => (
                          <li key={i} className={`zc-proc-step ${s.stage}`}>
                            <em>
                              {s.stage === "ask" ? "开口"
                                : s.stage === "reach" ? "够不着？"
                                : s.stage === "read" ? "他心里"
                                : "他回你"}
                            </em>
                            <span>{s.text}</span>
                          </li>
                        ))}
                      </ol>
                      {bondProc.note && bondProc.allowed === false && (
                        <p className="zc-proc-note">{bondProc.note}</p>
                      )}
                    </div>
                  )}

                  {/**
                    * 断义（2026-11-28 改）。
                    *
                    * 旧版是一键「解除关系」直连接口——用户原话：「关系解除也是语义，
                    * 比如仇敌是客观亲密度，不能解除，兄弟可以解除，你需要亲自说，或者发帖，
                    * llm 推演」。所以：
                    *   · 血亲不出现（废不掉）；仇敌/对手也不出现（那是亲密度读数，不是名分）；
                    *   · 点下去不是"删掉一行数据"，而是替玩家写一句——当面说，或发帖声明；
                    *   · 他认不认、闹多大，全在正文里。
                    */}
                  {active && t && canDissolve(t.bond as BondKind).ok && t.state === "friends" && (
                    <div className="zc-chips">
                      <button
                        className="zc-chip danger"
                        disabled={!!busy}
                        onClick={() => {
                          if (onAct) {
                            onAct(`与${active}把「${t.bondLabel}」这名分断掉——${t.coLocated ? "当面说清楚" : "发帖声明"}`);
                            onClose();
                            return;
                          }
                          void unbind();
                        }}
                        title={t.coLocated ? "当面断义：他会当场给你反应" : "发帖断义：知道的人会比你预想的多"}
                      >
                        断义（废掉「{t.bondLabel}」）
                      </button>
                    </div>
                  )}

                  <div className="zs-sec">交互流水</div>
                  {(data?.log || []).length === 0 && <p className="zc-empty">还没有人来往。</p>}
                  {(data?.log || []).slice().reverse().map((e) => (
                    <p key={e.id} className={`zs-log${e.outcome === "blocked" ? " off" : ""}`}>
                      <em>第 {e.round} 轮</em>
                      {e.line || e.text}
                    </p>
                  ))}
                </div>

                <div className="zc-input">
                  <div className="zc-foot">
                    <button className="zc-mini" disabled={!!busy || t?.state !== "friends"} onClick={() => void sever()}>
                      销毁传音符
                    </button>
                    <span className="zc-hint">
                      {t?.state === "friends"
                        ? "断了之后冷期内递不过去——传音是把行踪递过去的事。"
                        : "只有通着的才有符可销毁。"}
                    </span>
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
 * 紧凑版：给人物卡的「交互」页签用。
 * 与整页是同一份数据、同一批动作——只是不重复渲染左列与流水。
 */
export function SocialActions({
  sessionId,
  name,
  onOpenChat,
  onAct,
}: {
  sessionId: string | null;
  name: string;
  onOpenChat?: (name: string) => void;
  /** 动作写进正文（2026-11-28）；没有它就退回旧接口（兼容旧调用方） */
  onAct?: (text: string) => void;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [subject, setSubject] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    if (!sessionId || !name) return;
    const res = await fetch(
      `/api/game/world/social?sessionId=${encodeURIComponent(sessionId)}&with=${encodeURIComponent(name)}`
    );
    const d = await res.json().catch(() => null);
    if (d?.ok) setData(d as Payload);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, name]);

  const call = async (verb: Verb) => {
    if (!sessionId) return;
    if (!subject.trim() && (verb.id === "talk" || verb.id === "ally" || verb.id === "warn")) {
      setMsg(`先写一句要${verb.label}的话。`);
      return;
    }
    if ((verb.id === "post" || verb.id === "mail") && !subject.trim()) {
      setMsg(`先写${verb.id === "post" ? "帖子" : "信"}的内容。`);
      return;
    }
    // 动手的事直接进正文：点一下就是替玩家写下这一句，不再"提交→等结算"
    if (onAct && NARRATED_VERBS.has(verb.id)) {
      onAct(actedLine(verb.id, name, subject));
      setSubject("");
      setMsg("已经写进正文了——关掉面板就能看。");
      return;
    }
    setBusy(verb.id);
    setMsg(null);
    try {
      // 传音走「实时聊天」那条链：一句话发出去，当场流式生成他的回话。
      // 其余动作（切磋/交手/递帖…）走交互接口——两边用的是同一批函数，不是两套。
      if (verb.id === "talk") {
        const res = await fetch("/api/game/world/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, with: name, text: subject.trim() }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => null);
          setMsg(d?.error || "没发出去");
          return;
        }
        await res.text(); // 吃干流（气泡在往来界面看，这里只要结果落库）
        setMsg("说完了。去往来里看他的回话。");
        setSubject("");
        await load();
        return;
      }
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId, action: "call", verb: verb.id, with: name,
          text: subject.trim() || undefined, subject: subject.trim() || undefined,
        }),
      });
      const d = await res.json().catch(() => null);
      setMsg(d?.ok ? d.note : d?.error || "没成");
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
  const verbs = data?.verbs || [];

  return (
    <div className="zs-compact">
      <p className="zs-state">
        {t ? `${t.bondLabel} · ${t.stateLabel} · ${t.coLocated ? "在跟前" : "不在此处"}` : "…"}
        {t?.hisMotive ? ` · 他：${t.hisMotive.reason}` : ""}
      </p>

      {t?.state === "pending-in" && (
        <div className="zc-req" style={{ marginBottom: 6 }}>
          <span className="min-w-0 flex-1 truncate">他递了{data?.ticket || "传音符"}过来</span>
          <button className="zc-mini" disabled={!!busy} onClick={() => void respond(true)}>应</button>
          <button className="zc-mini" disabled={!!busy} onClick={() => void respond(false)}>不应</button>
        </div>
      )}

      <input
        className="zc-field"
        value={subject}
        placeholder="要说的话 / 群名"
        maxLength={200}
        onChange={(e) => setSubject(e.target.value)}
        style={{ marginBottom: 8 }}
      />

      <div className="zs-grid">
        {verbs.map((v) => (
          <button
            key={v.id}
            className={`zs-verb${v.allowed ? "" : " off"}`}
            disabled={!v.allowed || !!busy}
            title={v.allowed ? v.hint : v.reason}
            onClick={() => void call(v)}
          >
            <b>{v.label}</b>
            <i>{shortWhy(v)}</i>
          </button>
        ))}
      </div>

      {onOpenChat && (
        <button className="zc-btn" style={{ marginTop: 8 }} onClick={() => onOpenChat(name)}>
          看往来记录
        </button>
      )}
      {msg && <p className="zc-msg">{msg}</p>}
    </div>
  );
}
