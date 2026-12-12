"use client";

/**
 * PersonPanel —— 人物卡（鬼谷八荒式：左栏动作 + 右侧档案页签）
 *
 * 布局定调（2026-11-14 深夜，用户拿鬼谷八荒人物界面作参考）：
 *   「本身不该局限于此……看看它左侧 UI 栏能做些什么，自由度有多高；
 *     想看更详细的情报、具体的设定，可以点击他的档案一个个进入查看；
 *     你要对它做的事情不止这些，下面的很多选项本身就是针对这个角色来进行的。」
 *
 *   ┌──────────┬──────────────────────┐
 *   │ 左栏      │  概览 | 底细 | 随身 | 关系 | 本事 │
 *   │ 交谈(主)  │──────────────────────│
 *   │ 试探×3    │   档案页签内容（滚动）  │
 *   │ 强硬×4    │                      │
 *   │ 事务×3    │                      │
 *   │ 往来×3    │                      │
 *   │ 惯用招×6  │                      │
 *   │ 标记      │                      │
 *   └──────────┴──────────────────────┘
 *   底部：自由输入（永远在，永远不被拒绝）
 *
 * 铁律不变：好感只改难度，永远不删选项——左栏每一个动词对任何人都在；
 * 看不清的只是**信息**（底细打码），不是**动作**。
 * 页签 = 鬼谷的档案页（人物属性/故事/道具/关系），详细情报一页页进；
 * 外面这张卡仍是小界面——打开即用，不必翻页也能做任何事（左栏全在）。
 */

import { useEffect, useRef, useState } from "react";
import { shouldSendOnKey } from "@/core/game/action-input";
import { SagaAvatar } from "./SagaAvatar";
import {
  MASK_TEXT,
  actionGroupsFor,
  knowledgeLabel,
  knowledgeOf,
  personify,
  riskLabel,
  selfActionsFor,
  shouldMask,
  type PersonAction,
} from "@/core/game/person-view";
import { relationTier } from "@/core/game/relation-ledger";
import { affinityText, buildRelationGraph, type GraphEdge, type RelationGraph } from "@/core/game/relation-graph";
import { deadSeal, isGenericName } from "@/core/game/character-admission";
import { semanticBrief } from "@/core/game/play-switch";
import { INSPECT_CHANNELS, type InspectChannel } from "@/core/game/inspect";
import type { ExtendedAction } from "@/core/game/verbs";
import type { CharacterSheet } from "./CharacterSheetPanel";
import { SocialActions } from "./SocialPanel";
import { AttributeLayersPanel } from "./AttributeLayersPanel";
import { Figure } from "@/components/game/NameGlyph";

/**
 * 探查的四种「看一眼」（2026-11-15 用户口径）：
 * 观察是默认、打听靠旁人、感知只在自己修为更高时判得出、追底细极小概率。
 * 全部走正文回合——过程写在正文里，不再有卡内一键吐清单的黑箱。
 */
const INSPECT_WAYS: Array<{ key: InspectChannel; hint: string }> = [
  { key: "observe", hint: "仅及外貌、举止、气质，属主观印象" },
  { key: "inquire", hint: "向旁人打听公开身份，必须说出问了谁" },
  { key: "sense", hint: "修为高于对方方可探知深浅" },
  { key: "background", hint: "顺着旧线索追底细，极小概率才查得到一点" },
];

interface SheetItem {
  name: string;
  quantity: number;
  owner?: string;
  category?: string;
  damaged?: boolean;
  equipped?: boolean;
  /** 藏着的：别人看不见，探查过才知道（2026-11-27） */
  hidden?: boolean;
}

/** 档案页签：概览=状态速览；底细；背包；关系；往来=他跟谁做过什么；本事；记忆=他经历过什么（可查看）；交互=对这个人做事 */
type Tab = "overview" | "detail" | "carry" | "relations" | "trace" | "skills" | "memory" | "talk";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "overview", label: "概览" },
  { key: "detail", label: "底细" },
  /* 「随身」这个名字取消（2026-11-28 用户：「不要搞这个随身的」）：
     它就是背包，每个人的背包。叫法统一，玩家才不用在两套说法之间换算。 */
  { key: "carry", label: "背包" },
  { key: "relations", label: "关系" },
  /**
   * 交往（2026-11-28）：用户要的是「他的头像和一个不认识的头像，密谋 / 前往 / 修炼 / 获得物品」。
   * 和「记忆」分开：记忆是**他心里的事**（可以含他听说的、他打算的），
   * 交往是**外面看得见的交道**（谁跟谁、第几轮）。两个问题不该挤在一页。
   * 也不叫「往来」——左栏那组动作叫往来，同名会让玩家以为是同一件事。
   */
  { key: "trace", label: "交往" },
  { key: "skills", label: "本事" },
  { key: "memory", label: "记忆" },
  { key: "talk", label: "交互" },
];

/** 可请求的关系：标签是"这个动作叫什么"，不是"结果叫什么" */
const BOND_ASK_LABEL: Record<string, string> = {
  master: "拜师",
  disciple: "收徒",
  sworn: "结义",
  peer: "同门",
  ally: "结盟",
  lover: "结为道侣",
  comrade: "战友",
};

/**
 * 求关系的分组（2026-11-26）：七个按钮平铺像一排开关，看不出"这是三种不同的事"。
 * 按人情世故分三组——师门讲传承、盟约讲利害、情缘讲私情。
 */
/**
 * 本事的门类（2026-11-26 参考鬼谷技能页的分栏，不抄名词）：
 * 能力是自由文本，这里只按字面归个类，**不判断强弱、不补数值**。
 */
const SKILL_KINDS: Array<{ key: string; label: string; test: RegExp }> = [
  { key: "martial", label: "武", test: /刀|剑|枪|棍|拳|掌|指|腿|弓|弩|暗器|鞭|锤|斧|钺|钩|叉/ },
  { key: "art", label: "术", test: /术|法|咒|符|阵|丹|炼|蛊|毒|医|巫/ },
  { key: "body", label: "体", test: /身法|轻功|步|体|气|功|心法|内息|筋骨|目力|耳力/ },
  { key: "craft", label: "艺", test: /机关|锻|铸|烹|画|琴|棋|书|算|商|鉴|盗|锁/ },
  { key: "other", label: "杂", test: /$^/ },
];

const BOND_GROUPS: Array<{ label: string; hint: string; keys: Array<keyof typeof BOND_ASK_LABEL> }> = [
  { label: "师门", hint: "传承", keys: ["master", "disciple", "peer"] },
  { label: "盟约", hint: "利害", keys: ["sworn", "ally", "comrade"] },
  { label: "情缘", hint: "私情", keys: ["lover"] },
];

interface TalkMsg {
  id: string;
  from: string;
  round: number;
  text: string;
  by: "player" | "npc" | "world";
  closing?: boolean;
}

interface TalkThread {
  id: string;
  kind: "dm" | "group";
  with: string;
  topic: string;
  intent: string;
  status: "awaiting" | "open" | "closed";
  messages: TalkMsg[];
  resolved: boolean;
  /** 轮次：用来判定哪条是最新的（数组顺序是存储顺序，不等于时间顺序） */
  openedRound?: number;
  lastRound?: number;
  resolution?: "agreed" | "refused" | "clarified";
  silenceReason?: string;
  summary: string;
}

/**
 * 他的一页往来（接口 `/api/game/world/trace` 的形状）。
 *
 * 字段名与 core/npc-trace 一致，不再起第二套叫法——
 * 界面上出现「甲与乙密谋」但代码里叫别的，下次改就必漏一处。
 */
interface TraceRow {
  id: string;
  round: number;
  kind: "plot" | "talk" | "move" | "item" | "deed";
  self: string;
  other?: string;
  line: string;
  notable?: boolean;
  title?: string;
  body?: string;
}

interface TraceData {
  pending: { doing: string; promise: string };
  entries: TraceRow[];
  chats: Array<{ id: string; kind: "dm" | "group"; round: number; count: number; lastText: string }>;
}

interface Props {
  open: boolean;
  name: string;
  sagaId: string;
  /** 好感值 -100 ~ +100；0 表示还没打过交道 */
  level: number;
  items: SheetItem[];
  extSlots: ExtendedAction[];
  disabled?: boolean;
  /** 一句话描述（来自实体表，人物卡没填字段时的兜底） */
  fallbackBrief?: string;
  /** 点开的是主角自己：不给「辱骂/偷他东西」这套 */
  isSelf?: boolean;
  /** extra 透传给 /api/game/action（如探查通道 inspectChannel） */
  onAct: (text: string, type?: string, extra?: Record<string, unknown>) => void;
  /** 剧情选项文本（本轮叙事给出的三个选择）：细写编辑器里作建议 chips */
  suggestions?: string[];
  /** 改六格（编辑器在左栏，正文区不再放这套 UI） */
  onExtChange?: (slots: ExtendedAction[]) => void;
  /** 会话 id：递话页要靠它读/写这条往来（没有就只读不写） */
  sessionId?: string | null;
  /** 打开完整的往来界面（微信式：会话列表 + 头像 + 全部记录） */
  onOpenChat?: (name: string) => void;
  /** 和这个人切磋 / 战斗（独立战斗模块，2026-12-05） */
  onSpar?: (name: string) => void;
  onClose: () => void;
}

/** 好感刻度：十格，朱色填充。不用进度条——那是一条会动的线，看不出「到哪一档」 */
function RelationScale({ level }: { level: number }) {
  const filled = Math.round((Math.abs(level) / 100) * 10);
  const negative = level < 0;
  return (
    <span className={`zp-scale${negative ? " neg" : ""}`} aria-hidden>
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} className={i < filled ? "on" : ""} />
      ))}
    </span>
  );
}

function Field({ label, value, masked }: { label: string; value?: string; masked?: boolean }) {
  if (!value || !value.trim()) return null;
  return (
    <div className="zp-field">
      <span className="zp-field-k">{label}</span>
      <span className={`zp-field-v${masked ? " masked" : ""}`}>{masked ? MASK_TEXT : value}</span>
    </div>
  );
}

export function PersonPanel({
  open, name, sagaId, level, items, extSlots, disabled, fallbackBrief, isSelf, onAct, suggestions, onExtChange, sessionId, onOpenChat, onSpar, onClose,
}: Props) {
  /** 输入法组合态（2026-11-28）：打「（」时上屏的 Enter 不是发送键 */
  const composingRef = useRef(false);
  const [sheet, setSheet] = useState<CharacterSheet | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  /** 「记忆」页签的数据（只读：看记忆不该花钱，所以不调模型） */
  const [memory, setMemory] = useState<null | {
    tier: number;
    notable: number;
    longTerm: string;
    events: Array<{ id: string; round: number; line: string; kind: string; weight: string }>;
  }>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  /** 「往来」页签：他跟谁、做过什么（只读：和记忆同一条纪律，看档案不花钱） */
  const [trace, setTrace] = useState<TraceData | null>(null);
  const [traceBusy, setTraceBusy] = useState(false);
  /** 展开读的那一章（同一时间只开一章，免得整页变成小说） */
  const [openChapter, setOpenChapter] = useState<string | null>(null);
  /** 细碎往来默认收起：主位留给"他走过来的那几段" */
  const [openRest, setOpenRest] = useState(false);
  const [editExt, setEditExt] = useState(false);
  const [custom, setCustom] = useState("");
  const [filling, setFilling] = useState(false);
  /** 一键填充的附加要求（玩家可写"按反派写"这类），留空＝只用已有信息+正文推 */
  const [fillHint, setFillHint] = useState("");
  const [fillMsg, setFillMsg] = useState<string | null>(null);
  // 探查已改为「走正文回合」：卡内不再算结果、不再吐清单，只发一个尝试。
  // 判定力与可见范围由引擎按确定性事实注入提示词，过程写在正文里（见 inspect.ts）。
  // 头像（导入 / AI 生成）：busy 标明在干哪件事，消息给卡内回执
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [avatarBusy, setAvatarBusy] = useState<null | "import" | "gen">(null);
  const [avatarMsg, setAvatarMsg] = useState<string | null>(null);
  /**
   * 自动生成开关（2026-11-29）：**只有一份**，就是设置里「生图 · 自动生成角色图」。
   * 以前这里另存一个 localStorage 开关，默认还是关的——设置里开了、面板里关着，
   * 两边各说各话。现在读同一处、写同一处（/api/settings），默认开。
   */
  const [autoAvatar, setAutoAvatar] = useState(true);
  const [autoTried, setAutoTried] = useState<string>("");
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/settings");
        const d = await res.json();
        if (alive && typeof d.autoAvatar === "boolean") setAutoAvatar(d.autoAvatar);
      } catch {
        /* 读不到就按默认开——不该因为一次请求失败把功能关掉 */
      }
    })();
    return () => { alive = false; };
  }, [open]);
  const toggleAutoAvatar = () => {
    const next = !autoAvatar;
    setAutoAvatar(next);
    setAvatarMsg(next ? "已开自动生成：新角色首次打开会生一张" : "已关自动生成");
    void fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoAvatar: next }),
    }).catch(() => {});
  };
  // 定义关系（鬼谷红框「定义关系」的等价物）：玩家自己记「我和他是什么关系」
  const [relNote, setRelNote] = useState("");
  const [relSaved, setRelSaved] = useState(false);
  // 求一段关系：不是点一下就成了——他得应。过程一段段摆在关系页签里
  const [reqWant, setReqWant] = useState<{ key: string; label: string } | null>(null);
  const [bondWords, setBondWords] = useState("");
  const [bondBusy, setBondBusy] = useState(false);
  const [bondProc, setBondProc] = useState<null | {
    wantLabel: string; allowed: boolean; verdict: string | null; note?: string;
    steps: Array<{ stage: "ask" | "reach" | "read" | "answer"; text: string }>;
  }>(null);
  const [savingMark, setSavingMark] = useState(false);
  // 关系图谱：打开关系页时抓全人物卡 + 好感账，以当前人物为中心构图
  const [graph, setGraph] = useState<RelationGraph | null>(null);
  const [graphTab, setGraphTab] = useState<"kin" | "social">("kin");
  const [affinitySide, setAffinitySide] = useState<"mine" | "theirs">("mine");
  const [graphLoading, setGraphLoading] = useState(false);
  useEffect(() => {
    if (!open || !sagaId || !name || tab !== "relations") return;
    let alive = true;
    setGraphLoading(true);
    void (async () => {
      try {
        const [charsRes, sagaRes] = await Promise.all([
          fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`),
          fetch(`/api/game/saga/${encodeURIComponent(sagaId)}`),
        ]);
        const chars = await charsRes.json().catch(() => ({}));
        const saga = await sagaRes.json().catch(() => ({}));
        if (!alive) return;
        setGraph(buildRelationGraph({
          center: name,
          sheets: chars?.sheets || {},
          affinity: saga?.saga?.relations || {},
          playerName: saga?.saga?.playAsName || "",
        }));
      } catch {
        if (alive) setGraph(null);
      } finally {
        if (alive) setGraphLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [open, sagaId, name, tab]);

  /**
   * 求一段关系。**这里只负责把话递过去**，成不成由对方当场回——
   * 关系不是面板上勾一个选项就有的东西。
   */
  const requestBond = async (key: string, label: string) => {
    if (!sessionId || !name) return;
    setBondBusy(true);
    setBondProc({ wantLabel: label, allowed: true, verdict: null, steps: [] });
    try {
      const res = await fetch("/api/game/world/social", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId, action: "request-bond", with: name, bond: key,
          words: bondWords.trim() || undefined,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!d?.ok) {
        setBondProc(null);
        setFillMsg(d?.error || "没求成");
        return;
      }
      setBondProc({
        wantLabel: label,
        allowed: d.allowed !== false,
        verdict: d.verdict || null,
        note: d.note,
        steps: Array.isArray(d.steps) ? d.steps : [],
      });
      setBondWords("");
      setReqWant(null);
    } finally {
      setBondBusy(false);
    }
  };
  // 细写（用户口径 2026-11-15）：固定动作默认一键出手不繁琐；开了之后点动作先展开
  // 可选输入——空=默认句直接出，写了带细节出，剧情选项 chips 一键填。
  // 必须放在早退 return 之前：放后面会在 open=false 的首渲里被 useEffect 闭包
  // 捕获成 TDZ 死区，一打开卡就炸「Cannot access before initialization」（实测踩过）。
  const [fineWrite, setFineWrite] = useState(false);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [detailText, setDetailText] = useState("");

  // ── 递话（往来）：NPC 也有自己的面板——能发能收，也可以不回 ──
  // 用户口径 2026-11-17：入口放在角色卡，不放在世界面板（"可以在角色 ui 界面做"）。
  // 这里的 hooks 必须全部在早退 return 之前，否则开卡就炸（TDZ，踩过两次）。
  const [talks, setTalks] = useState<TalkThread[]>([]);

  // 打开「递话」页签才拉这条线，别人不预取（省请求，也不让面板显得在偷看）
  useEffect(() => {
    if (!open || !name || !sessionId || tab !== "talk") return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/game/world/thread?sessionId=${encodeURIComponent(sessionId)}&with=${encodeURIComponent(name)}`
        );
        if (!res.ok) return;
        const d = await res.json();
        if (alive && d?.ok) {
          // 接口给的是 `detail`（这个人的全部历史段），不是 `threads`。
          // 早先这里读 `d.threads`，生产端从来不提供——页签永远空白，
          // 看起来像"还没说过话"，其实是读错了键（静默失效，已修）。
          setTalks(((d.detail || d.threads || []) as TalkThread[]));
        }
      } catch {
        /* 拉不到就空着，不编对话 */
      }
    })();
    return () => { alive = false; };
  }, [open, name, sessionId, tab]);

  // 人物卡正文：只在打开且换人时拉一次
  useEffect(() => {
    if (!open || !name) return;
    let alive = true;
    setSheet(null);
    (async () => {
      try {
        const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`);
        if (!res.ok) return;
        const data = await res.json();
        // 接口返回的是 { ok, playAsName, sheets: Record<名字, 人物卡>, candidates }
        // ——不是数组。按数组读会永远拿到空（本轮实测踩过）。
        const map: Record<string, CharacterSheet> =
          data && typeof data.sheets === "object" && data.sheets ? data.sheets : {};
        if (alive) setSheet(map[name] || null);
      } catch {
        /* 拉不到就只显示已知信息，不编造 */
      }
    })();
    return () => { alive = false; };
  }, [open, name, sagaId]);

  useEffect(() => {
    if (!open) { setTab("overview"); setCustom(""); setFillMsg(null); setAvatarMsg(null); setAvatarBusy(null); setRelNote(""); setRelSaved(false); setFineWrite(false); setDetailKey(null); setDetailText(""); }
  }, [open]);

  // 换人时清掉上一轮反馈，回到概览
  useEffect(() => { setFillMsg(null); setTab("overview"); setRelNote(""); setRelSaved(false); }, [name]);

  // 「记忆」页签：切到它才拉（看记忆不该花钱，也不该打开卡就请求）
  useEffect(() => {
    if (!open || tab !== "memory" || !name) return;
    if (!sessionId) { setMemory(null); return; }
    let alive = true;
    setMemoryBusy(true);
    fetch(`/api/game/world/memory?sessionId=${encodeURIComponent(sessionId)}&with=${encodeURIComponent(name)}`)
      .then((r) => r.json())
      .then((d) => { if (alive && d?.ok) setMemory(d); })
      .catch(() => { if (alive) setMemory(null); })
      .finally(() => { if (alive) setMemoryBusy(false); });
    return () => { alive = false; };
  }, [open, tab, name, sessionId]);

  /**
   * 「往来」页签：同样是切到才拉。
   *
   * 换人时必须重新拉——上一秒看的是陆沉舟的往来，下一秒点开老周，
   * 不清就先把陆沉舟那页当成老周的显示出来（这类错位在真机上最难被玩家理解：
   * "他怎么会跟这些人有来往"）。
   */
  useEffect(() => {
    if (!open || tab !== "trace" || !name) return;
    if (!sessionId) { setTrace(null); return; }
    let alive = true;
    setTrace(null);
    setOpenChapter(null);
    setTraceBusy(true);
    fetch(`/api/game/world/trace?sessionId=${encodeURIComponent(sessionId)}&with=${encodeURIComponent(name)}`)
      .then((r) => r.json())
      .then((d) => { if (alive && d?.ok) setTrace({ pending: d.pending || { doing: "", promise: "" }, entries: d.entries || [], chats: d.chats || [] }); })
      .catch(() => { if (alive) setTrace(null); })
      .finally(() => { if (alive) setTraceBusy(false); });
    return () => { alive = false; };
  }, [open, tab, name, sessionId]);

  // ── 头像：导入本地图片 / AI 生成（设置里可配置生图服务） ──
  // 2026-11-26 修 React #310（点开老黄就白屏）：自动头像 effect 此前放在两处早退
  // return 之后——open=false 时少执行一个 hook、open=true 时多一个，React 判定钩子数
  // 不一致直接崩。铁律：所有 hook（包括它依赖的 postAvatar / self / avatarUrl）必须
  // 全部在早退之前定义。这里是全文件最后一个 hook 区。
  // 「点开的是不是我自己」：saga.playAsName 可能为 null，以人物卡的 isPlayer 为准，prop 兜底。
  const self = !!isSelf || !!sheet?.isPlayer;
  const avatarUrl = sheet?.avatarVersion
    ? `/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar?name=${encodeURIComponent(name)}&v=${sheet.avatarVersion}`
    : null;
  /** 导入 / 生成统一入口。重 roll 带随机 roll 值，后端据此换一个构图变体。 */
  const postAvatar = async (
    payload: { generate?: boolean; image?: string; roll?: number },
    busy: "import" | "gen"
  ) => {
    if (avatarBusy) return;
    setAvatarBusy(busy);
    setAvatarMsg(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/avatar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, ...payload }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data?.error || "头像保存失败");
      setSheet((prev) => (prev ? { ...prev, avatarVersion: data.avatarVersion } : prev));
      setAvatarMsg(busy === "gen" ? "立绘已成" : "头像已导入");
    } catch (e: any) {
      setAvatarMsg(`${busy === "gen" ? "生成失败" : "导入失败"}：${e?.message || "未知错误"}`);
    } finally {
      setAvatarBusy(null);
    }
  };
  // 自动生成：开关开着 + 这个人还没头像 + 本次打开没试过 → 生一张（只试一次，失败不反复烧钱）
  useEffect(() => {
    if (!open || !name || !autoAvatar || !self) return;
    if (sheet?.avatarVersion) return;
    const key = `${sagaId}:${name}`;
    if (autoTried === key) return;
    setAutoTried(key);
    void postAvatar({ generate: true, roll: Date.now() }, "gen");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, name, autoAvatar, sheet?.avatarVersion, autoTried]);

  // 最近一条与他的往来：按轮次取，不按数组顺序——
  // 数组顺序是存储顺序（老线程在前），直接取末尾会一直停在旧线程上（真机踩到：
  // 刚发的新话已经「等他说」，点「不回」关掉的却是上一条）。
  const latestTalk = talks.length
    ? talks.slice().sort((a, b) => ((a.lastRound ?? 0) - (b.lastRound ?? 0)) || ((a.openedRound ?? 0) - (b.openedRound ?? 0)))[talks.length - 1]
    : null;

  // 弹窗统一行为（2026-12-05）：ESC 退出（遮罩点击已由 .zp-mask 提供）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !name) return null;

  // self 已前移到所有 hook 之前定义（见上方头像区），此处直接用。

  // ── 泛称占位卡：店小二这类无名之辈不立卡（准入铁律），但话仍可以对他说 ──
  if (!self && isGenericName(name)) {
    return (
      <>
        <div className="zp-mask" onClick={onClose} />
        <aside className="zp-panel" role="dialog" aria-label={name}>
          <header className="zp-head">
            <div className="zp-portrait" aria-hidden><span>{(name || "").slice(0, 1)}</span></div>
            <div className="zp-head-main">
              <h2 className="zp-name">{name}</h2>
              <p className="zp-title">无名之辈 · 不立卡</p>
            </div>
            <button className="zp-close" onClick={onClose} aria-label="关闭">✕</button>
          </header>
          <p className="zp-empty">他连个名字都没有，谈不上什么恩怨。要对他说什么，写在下面就行。</p>
          <div className="zp-write">
            <input
              className="zp-input"
              value={custom}
              placeholder={`对${name}做什么，直接写`}
              disabled={disabled}
              onChange={(e) => setCustom(e.target.value)}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(e) => {
                // 组合态的 Enter 是上屏，不是发送——否则「（」一打就把半句甩出去
                if (shouldSendOnKey(e, composingRef.current) !== "send") return;
                e.preventDefault();
                if (!custom.trim()) return;
                onAct(personify(custom.trim(), name));
                setCustom("");
              }}
            />
            <button
              className="zp-send"
              disabled={disabled || !custom.trim()}
              onClick={() => {
                if (!custom.trim()) return;
                onAct(personify(custom.trim(), name));
                setCustom("");
              }}
            >
              说出口
            </button>
          </div>
        </aside>
      </>
    );
  }

  // 看自己永远算「知根知底」——给主角打码是荒谬的（本轮实测踩过：
  // 因为 level=0 被判成 stranger，自己的「底细」「牵挂」全变成 ▨▨▨▨）
  const k = self ? "close" : knowledgeOf(level);
  const groups = self ? selfActionsFor() : actionGroupsFor(name);
  // 物品归属口径：主角的东西 owner 是「主角」，不是他的名字。按名字筛会得到空背包（实测）。
  // 旧存档里探查所得的清单仍照常显示（兼容），但新逻辑不再往里写「一次全知」。
  const seenInv = Array.isArray(sheet?.revealed?.inventory) ? sheet!.revealed!.inventory! : [];
  const revealedNames = new Set(seenInv.map((i) => String(i?.name || "").trim()).filter(Boolean));
  /**
   * 看**别人**的随身，要过一道可见性（2026-11-27 用户定）：
   * 背包系统是同一套，明面上的东西看得见，**藏着的看不见**——
   * 要探查过、或者有人点破，才知道他怀里有这么一件。
   * 看自己全看得见（自己怀里有什么，自己清楚）。
   */
  const theirs = items.filter((i) => {
    if ((i.owner || "主角") !== (self ? "主角" : name)) return false;
    if (self) return true;
    return !i.hidden || revealedNames.has(i.name);
  });
  const mine = items.filter((i) => (i.owner || "主角") === "主角");
  const knownNames = new Set(theirs.map((i) => i.name));
  const extraSeen = seenInv.filter((i) => i?.name && !knownNames.has(i.name));
  // 语义降级（2026-11-26）：点开还没建卡的角色不报错、不给空壳——
  // 只把引擎记下的那点印象摆出来（"路人·简介，尚未建立角色卡"）。
  // 够条件的角色会被 characters API 建成卡，sheet 不为 null，走正常档案路径。
  const semantic = semanticBrief(name, { admitted: !!sheet, description: fallbackBrief });
  const brief = sheet?.background || fallbackBrief || semantic.brief;
  // 打码只由好感层级决定——底细要一轮一轮聊出来，不是探一下就看得见。
  const seal = deadSeal(sheet);
  const titleLine = [sheet?.role, sheet?.title, sheet?.age].filter(Boolean).join(" · ");
  const marked = !!sheet?.marked;

  const fire = (a: PersonAction) => onAct(a.text, a.verb);

  const fireDetail = (defaultText: string, verb?: string) => {
    onAct(detailText.trim() || defaultText, verb);
    setDetailKey(null);
    setDetailText("");
  };
  /** 群组动作的统一入口：细写开 → 展开编辑器；关 → 直接出手 */
  const actOn = (a: PersonAction) => {
    if (fineWrite && !self) { setDetailText(""); setDetailKey(`g:${a.label}`); return; }
    fire(a);
  };
  /** 论交三件同口径（默认句带人名） */
  const actOnPhrase = (key: string, defaultText: string) => {
    if (fineWrite) { setDetailText(""); setDetailKey(`x:${key}`); return; }
    onAct(defaultText);
  };
  /** 细写编辑器：可选输入 + 剧情选项 chips + 出手/算了。空输入 = 默认句直接出。 */
  const detailRow = (key: string, defaultText: string, verb?: string) => (
    <div className="zp-detail">
      <input
        className="zp-detail-input"
        autoFocus
        placeholder={`默认：${defaultText}`}
        value={detailText}
        onChange={(e) => setDetailText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") fireDetail(defaultText, verb);
          if (e.key === "Escape") { setDetailKey(null); setDetailText(""); }
        }}
      />
      {(suggestions || []).length > 0 && (
        <div className="zp-detail-chips">
          {(suggestions || []).slice(0, 3).map((s, si) => (
            <button key={si} className="zp-detail-chip" title={`${s}（点填入，可改后出手）`} onClick={() => setDetailText(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="zp-detail-ops">
        <button className="zp-detail-go" onClick={() => fireDetail(defaultText, verb)}>就这么办</button>
        <button className="zp-detail-no" onClick={() => { setDetailKey(null); setDetailText(""); }}>算了</button>
      </div>
      <p className="zp-detail-hint">空着不动 = 默认句直接出；写了就带着细节出手。</p>
    </div>
  );
  // 交谈：全卡主交互——点一下就与这个人聊起来（走 talk 动词，引擎按对话处理）
  const converse = () => onAct(personify(`与${name}交谈`, name), "talk");

  // 一键填充：把这张卡的空白字段交给 AI 补全（填表系统，从小说系统抄来）
  const doFill = async () => {
    if (filling) return;
    setFilling(true);
    setFillMsg(null);
    try {
      const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters/autofill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, prompt: fillHint.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data?.error || "补全失败");
      if (data.sheet) setSheet(data.sheet);
      const filled = Array.isArray(data.filled) ? data.filled : [];
      setFillMsg(filled.length ? `已补全：${filled.join("、")}` : (data.message || "档案已完整"));
    } catch (e: any) {
      setFillMsg(`填充失败：${e?.message || "未知错误"}`);
    } finally {
      setFilling(false);
    }
  };

  // 探查 = 一次普通的正文回合（用户口径 2026-11-15）：
  // 「看一眼」只是尝试，过程写在正文里；能看见什么由引擎按确定性规则注入，
  // 卡内不再算结果、不再弹清单。默认「打量」，想换方式在概览页点通道。
  const doInspect = (channel: InspectChannel = "observe") => {
    if (disabled || self) return;
    onAct(INSPECT_CHANNELS[channel].action(name), "custom", { inspectChannel: channel });
  };

  // 头像 state / avatarUrl / postAvatar / 自动生成 effect 已全部前移到早退之前
  // （React #310 修复），此处只留文件选择回调。

  const onPickAvatar = (f: File | undefined | null) => {
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) { setAvatarMsg("导入失败：图片超过 4MB"); return; }
    const reader = new FileReader();
    reader.onload = () => void postAvatar({ image: String(reader.result || "") }, "import");
    reader.readAsDataURL(f);
  };

  // ── 标记（鬼谷「标记」的等价物）：钉在名录上，找人不累 ──
  const patchSheet = async (patch: Record<string, unknown>) => {
    const res = await fetch(`/api/game/saga/${encodeURIComponent(sagaId)}/characters`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, patch }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data?.error || "保存失败");
    if (data.sheet) setSheet(data.sheet);
    return data.sheet as CharacterSheet;
  };

  const toggleMark = async () => {
    if (savingMark) return;
    setSavingMark(true);
    try { await patchSheet({ marked: !marked }); } catch { /* 失败静默——标记不是关键操作 */ }
    finally { setSavingMark(false); }
  };

  const saveRelNote = async () => {
    try {
      await patchSheet({ relationNote: relNote.trim() });
      setRelSaved(true);
      setTimeout(() => setRelSaved(false), 2000);
    } catch { /* 失败静默 */ }
  };

  // ── 左栏动作（鬼谷式竖排）：交谈主按钮 + 三组细分 + 往来三件 + 标记 ──
  const railGo = (t: Tab) => setTab(t);

  return (
    <>
      <div className="zp-mask" onClick={onClose} />
      <aside className="zp-panel" role="dialog" aria-label={`${name} 的人物卡`}>
        {/* ── 顶栏：页签横跨整张面板（鬼谷八荒人物界面第一屏就是一排页签） ── */}
        <div className="zp-topbar">
          <div className="zp-tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                className={`zp-tab${tab === t.key ? " on" : ""}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {onSpar && !isSelf && (
            <button
              className="zp-tab"
              onClick={() => { onSpar(name); onClose(); }}
              title="和 TA 切磋/战斗：把这一场单独拉出来推演"
            >
              ⚔ 切磋
            </button>
          )}
          <button className="zp-close" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        {/* ── 头 ──（大立绘在左，名字/身份/印章在右） ── */}
        <header className="zp-head">
          <div className="zp-portrait-col">
            <div className={`zp-portrait${self ? " self" : ""}${avatarUrl ? " has-img" : ""}`}>
              {/* 有图显示图；图挂了也回退成色块（旧写法 `display:none` 会留一个空框，
                  正是用户说的「单调的地方不能是空白头像」） */}
              <Figure
                src={avatarUrl || null}
                name={self ? "我" : name || "？"}
                kind="person"
                shape="frame"
                size={72}
                alt={name}
              />
            </div>
            <div className="zp-portrait-ops">
              <button
                className="zp-avatar-btn"
                disabled={!!avatarBusy}
                onClick={() => fileRef.current?.click()}
                title="导入本地图片（PNG/JPG/WEBP，≤4MB）"
              >
                {avatarBusy === "import" ? "导入中…" : "导入"}
              </button>
              <button
                className="zp-avatar-btn gen"
                disabled={!!avatarBusy}
                onClick={() => void postAvatar({ generate: true, roll: Date.now() }, "gen")}
                title={avatarUrl ? "换一张：按档案重新生成立绘（每次不同）" : "按档案生成立绘（五要素提示词，生图服务在设置里配置）"}
              >
                {avatarBusy === "gen" ? "生成中…" : avatarUrl ? "重 roll" : "AI 生成"}
              </button>
              <button
                className={`zp-avatar-btn${autoAvatar ? " on" : ""}`}
                onClick={toggleAutoAvatar}
                title="自动生成：新角色首次打开、还没有头像时自动生一张（只试一次）"
              >
                {autoAvatar ? "自动 · 开" : "自动"}
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => { onPickAvatar(e.target.files?.[0]); e.target.value = ""; }}
            />
            {avatarMsg && <span className="zp-avatar-msg">{avatarMsg}</span>}
          </div>
          <div className="zp-head-main">
            <h2 className="zp-name">{marked && <em className="zp-mark-star">★</em>}{semantic.title}</h2>
            {/* 又名（2026-11-26）：老黄=老九=黄老九 是同一个人的几个叫法，卡上要说清，
                否则玩家点哪个都像见了另一个陌生人。 */}
            {!!(sheet?.aliases && sheet.aliases.length) && (
              <p className="zp-alias">又名 {sheet.aliases.slice(0, 4).join(" · ")}</p>
            )}
            {titleLine
              ? <p className="zp-title">{titleLine}</p>
              : !sheet && <p className="zp-title">{semantic.brief}</p>}
            {/* 退场死亡印章：垫后不删除，卡永远打得开 */}
            {seal && <span className="zp-dead-seal inline">{seal}</span>}
            {!self && (
              <div className="zp-rel-inline">
                <RelationScale level={level} />
                <span className="zp-rel-num">{level > 0 ? `+${level}` : level}</span>
                <span className="zp-rel-tier">{level === 0 ? "尚未打交道" : relationTier(level)}</span>
              </div>
            )}
            <p className="zp-know">{knowledgeLabel(k)}</p>
            {!self && sheet?.relationNote && <p className="zp-relnote">「{sheet.relationNote}」</p>}
          </div>
        </header>

        {/* ── 身：左栏动作 + 右侧档案页签（鬼谷式两栏） ── */}
        <div className="zp-body">
          {/* 左栏：对这个人能做的一切，一列排开；动词永远全在（好感只改难度不删选项） */}
          <nav className="zp-rail" aria-label="对此人的动作">
            {!self && (
              <>
                <button className="zp-rail-talk" disabled={disabled} onClick={converse}>交谈</button>
                {/* 细写开关（用户口径 2026-11-15）：固定动作默认一键出手不繁琐；开了之后
                    点动作先展开可选输入——空=默认句直接出，写了带细节出，剧情选项 chips 一键填 */}
                <button
                  className={`zp-rail-fine${fineWrite ? " on" : ""}`}
                  onClick={() => { setFineWrite((v) => !v); setDetailKey(null); }}
                  title="细写：点动作先展开可选输入（空=默认句直接出；可把本轮剧情选项一键填进来，也可自己写）"
                >
                  {fineWrite ? "细写 · 开" : "细写"}
                </button>
                {groups.map((g) => (
                  <div className="zp-rail-sect" key={g.tone}>
                    <span className={`zp-rail-tag ${g.tone}`}>{g.label}</span>
                    {g.actions.map((a) => (
                      <div key={a.label} className="zp-rail-wrap">
                        <button
                          className={`zp-rail-btn${a.risk === "deadly" ? " deadly" : a.risk === "risky" ? " risky" : ""}${detailKey === `g:${a.label}` ? " open" : ""}`}
                          disabled={disabled}
                          onClick={() => actOn(a)}
                          title={`${a.text}${a.cost ? `（${a.cost}）` : ""}`}
                        >
                          {a.label}
                        </button>
                        {detailKey === `g:${a.label}` && detailRow(`g:${a.label}`, a.text, a.verb)}
                      </div>
                    ))}
                  </div>
                ))}
                <div className="zp-rail-sect">
                  <span className="zp-rail-tag deal">往来</span>
                  <button className="zp-rail-btn" disabled={disabled} onClick={() => doInspect()} title="默认打量：只看外貌气质等表象；过程写在正文里。概览页可换打听/感知/追底细">
                    打量
                  </button>
                  <button className="zp-rail-btn" disabled={disabled} onClick={() => railGo("carry")} title="送他一件东西（随身页里点物品）">送物</button>
                  <div className="zp-rail-wrap">
                    <button className={`zp-rail-btn risky${detailKey === "x:摸物" ? " open" : ""}`} disabled={disabled} onClick={() => actOnPhrase("摸物", `想趁${name}不注意，伸手去摸他身上的一样东西`)} title="只是试着伸手——得手与否、被没被发现，都写在正文里">摸物</button>
                    {detailKey === "x:摸物" && detailRow("x:摸物", `想趁${name}不注意，伸手去摸他身上的一样东西`, "steal")}
                  </div>
                  {/* 论交三件：文本一律是「想做什么」——结果由正文与 RESULT| 决定 */}
                  <div className="zp-rail-wrap">
                    <button className={`zp-rail-btn${detailKey === "x:切磋" ? " open" : ""}`} disabled={disabled} onClick={() => actOnPhrase("切磋", `想与${name}切磋一番，点到为止`)} title="以武会友 · 这一步顺不顺由正文演">切磋</button>
                    {detailKey === "x:切磋" && detailRow("x:切磋", `想与${name}切磋一番，点到为止`)}
                  </div>
                  <div className="zp-rail-wrap">
                    <button className={`zp-rail-btn${detailKey === "x:论道" ? " open" : ""}`} disabled={disabled} onClick={() => actOnPhrase("论道", `想与${name}论道一场，各抒己见`)} title="以言会友 · 这一步顺不顺由正文演">论道</button>
                    {detailKey === "x:论道" && detailRow("x:论道", `想与${name}论道一场，各抒己见`)}
                  </div>
                  <div className="zp-rail-wrap">
                    <button className={`zp-rail-btn${detailKey === "x:教诲" ? " open" : ""}`} disabled={disabled} onClick={() => actOnPhrase("教诲", `想向${name}授业解惑一番`)} title="传道之谊 · 这一步顺不顺由正文演">教诲</button>
                    {detailKey === "x:教诲" && detailRow("x:教诲", `想向${name}授业解惑一番`)}
                  </div>
                </div>
                <div className="zp-rail-sect">
                  <span className="zp-rail-tag deal">惯用招</span>
                  {extSlots.map((s) => {
                    const label = (s.label || "").trim();
                    const text = (s.text || "").trim();
                    if (!label && !text) return null;
                    return (
                      <button
                        key={s.slot}
                        className="zp-rail-btn"
                        disabled={disabled}
                        title={personify(text || label, name)}
                        onClick={() => onAct(personify(text || label, name))}
                      >
                        {label || text.slice(0, 4)}
                      </button>
                    );
                  })}
                  {onExtChange && (
                    <button className="zp-rail-btn edit" onClick={() => setEditExt((v) => !v)}>
                      {editExt ? "收起" : "改招"}
                    </button>
                  )}
                </div>
                <div className="zp-rail-sect">
                  <span className="zp-rail-tag deal">记号</span>
                  <button className={`zp-rail-btn${marked ? " marked" : ""}`} disabled={savingMark} onClick={toggleMark} title="钉在名录上，名单里加星">
                    {marked ? "已标记" : "标记"}
                  </button>
                </div>
              </>
            )}
            {self && groups.map((g) => (
              <div className="zp-rail-sect" key={g.tone}>
                <span className={`zp-rail-tag ${g.tone}`}>{g.label}</span>
                {g.actions.map((a) => (
                  <button key={a.label} className="zp-rail-btn" disabled={disabled} onClick={() => fire(a)} title={a.text}>
                    {a.label}
                  </button>
                ))}
              </div>
            ))}
            {editExt && onExtChange && (
              <div className="zp-ext-panel">
                {extSlots.map((s) => (
                  <div className="zp-ext-row" key={s.slot}>
                    <input
                      value={s.label}
                      maxLength={8}
                      placeholder="按钮字"
                      onChange={(e) =>
                        onExtChange(extSlots.map((x) => (x.slot === s.slot ? { ...x, label: e.target.value } : x)))
                      }
                    />
                    <input
                      value={s.text}
                      maxLength={60}
                      placeholder="实际说出的话，系统将替换为姓名"
                      onChange={(e) =>
                        onExtChange(extSlots.map((x) => (x.slot === s.slot ? { ...x, text: e.target.value } : x)))
                      }
                    />
                  </div>
                ))}
              </div>
            )}
          </nav>

          {/* 右栏：档案页（页签已提到面板顶栏；这里只留内容，独立滚动） */}
          <div className="zp-main">
            <div className="zp-tabbody">
              {/* ── 概览：状态 + 属性速览 + 探查回执 ── */}
              {tab === "overview" && (
                <div className="zp-sect">
                  {/* 五层属性：把散在各页的档案按"影响什么决策"归位，不新增字段 */}
                  <AttributeLayersPanel
                    inputs={{
                      status: sheet?.status,
                      abilities: sheet?.abilities,
                      personality: sheet?.personality,
                      core: sheet?.core,
                      relationNote: sheet?.relationNote,
                      itemCount: theirs.length,
                    }}
                  />
                  {sheet?.status && (
                    <div className="zp-status">
                      {typeof sheet.status.hp === "number" && (
                        <div className="zp-stat">
                          <span className="zp-stat-k">体力</span>
                          <span className="zp-stat-bar">
                            {Array.from({ length: 10 }, (_, i) => (
                              <i key={i} className={i < Math.round((sheet.status!.hp || 0) / 10) ? "on hp" : ""} />
                            ))}
                          </span>
                          <span className="zp-stat-n">{sheet.status.hp}</span>
                        </div>
                      )}
                      {typeof sheet.status.spirit === "number" && (
                        <div className="zp-stat">
                          <span className="zp-stat-k">精神</span>
                          <span className="zp-stat-bar">
                            {Array.from({ length: 10 }, (_, i) => (
                              <i key={i} className={i < Math.round((sheet.status!.spirit || 0) / 10) ? "on sp" : ""} />
                            ))}
                          </span>
                          <span className="zp-stat-n">{sheet.status.spirit}</span>
                        </div>
                      )}
                      <div className="zp-stat-tags">
                        {sheet.status.injury && <span className="zp-tag inj">{sheet.status.injury}</span>}
                        {sheet.status.mood && <span className="zp-tag mood">{sheet.status.mood}</span>}
                        {sheet.status.location && <span className="zp-tag loc">{sheet.status.location}</span>}
                      </div>
                    </div>
                  )}
                  <div className="zp-fields">
                    <Field label="为人" value={sheet?.personality} />
                    <Field label="外貌" value={sheet?.appearance} />
                    <Field label="底细" value={brief} masked={shouldMask(brief, k)} />
                    {!self && sheet?.revealed?.insight && <Field label="洞察" value={sheet.revealed.insight} />}
                  </div>
                  {k === "stranger" && (brief || sheet?.notes) && (
                    <p className="zp-hint">打码的部分是「他不让陌生人知道的事」——得一轮一轮聊出来，探一眼看不穿。</p>
                  )}
                  {!self && (
                    <div className="zp-inspect-ways">
                      <p className="zp-hint">观察只给印象；底细需往来才能得知。选择方式后，过程写入正文。</p>
                      <div className="zp-inspect-way-btns">
                        {INSPECT_WAYS.map((w) => (
                          <button
                            key={w.key}
                            className="zp-way-btn"
                            disabled={disabled}
                            onClick={() => doInspect(w.key)}
                            title={w.hint}
                          >
                            {INSPECT_CHANNELS[w.key].label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ── 底细：故事 + 牵挂 + 一键填充（详细设定在这一页） ── */}
              {tab === "detail" && (
                <div className="zp-sect">
                  <div className="zp-fields">
                    <Field label="底细" value={brief} masked={shouldMask(brief, k)} />
                    {!self && sheet?.revealed?.insight && <Field label="洞察" value={sheet.revealed.insight} />}
                    <Field label="牵挂" value={sheet?.notes} masked={shouldMask(sheet?.notes, k)} />
                  </div>
                  {k === "stranger" && (brief || sheet?.notes) && (
                    <p className="zp-hint">关系不够，看不清他的底——打码的部分是「他不让陌生人知道的事」。</p>
                  )}
                  <div className="zp-fill">
                    {/* 填充要求（2026-11-26 用户："可加提示词，根据已有信息+背景填充"）：
                        留空＝按正文与已有档案推；写了就按你说的补（如「他说话要更冲」）。 */}
                    <input
                      className="zp-fill-hint"
                      value={fillHint}
                      onChange={(e) => setFillHint(e.target.value)}
                      placeholder="补全要求，可留空。例：按反派设定，不宜软弱"
                      maxLength={200}
                    />
                    <div className="zp-fill-row">
                      <button className="zp-fill-btn" disabled={disabled || filling} onClick={doFill}>
                        {filling ? "补全中…" : "一键填充档案"}
                      </button>
                      {fillMsg && <span className="zp-fill-msg">{fillMsg}</span>}
                    </div>
                  </div>
                </div>
              )}

              {/* ── 背包：他有什么 + 送/摸（点物品即动手） ── */}
              {tab === "carry" && (
                <div className="zp-sect">
                  <p className="zp-sect-h">{self ? "你的背包" : "他的背包"}<span>{theirs.length + extraSeen.length > 0 ? `　${theirs.length + extraSeen.length} 件` : self ? "　仅本人可见" : "　未能看清"}</span></p>
                  {theirs.length + extraSeen.length === 0 ? (
                    <p className="zp-empty">
                      {self ? "未携带物品。" : "未见携带物品，或未对玩家显露。可通过「探查」进一步查看。"}
                    </p>
                  ) : (
                    <div className="zp-chips">
                      {theirs.map((i, idx) => (
                        <span key={idx} className="zp-chip">
                          {i.name}
                          {i.quantity > 1 && <em>×{i.quantity}</em>}
                          {i.damaged && <s>损</s>}
                          {i.equipped && <s className="eq">用</s>}
                        </span>
                      ))}
                      {extraSeen.map((i, idx) => (
                        <span key={`s${idx}`} className="zp-chip seen" title={i.desc || "探查所得"}>
                          {i.name}
                          <s className="probe">探</s>
                        </span>
                      ))}
                    </div>
                  )}
                  {!self && (
                    <>
                      <p className="zp-sect-h">送他<span>　点你背包里的东西即出手</span></p>
                      {mine.length === 0 ? (
                        <p className="zp-empty">你身上没有可送的东西。</p>
                      ) : (
                        <div className="zp-chips">
                          {mine.map((i, idx) => (
                            <button
                              key={idx}
                              className="zp-chip give"
                              disabled={disabled}
                              onClick={() => onAct(`把「${i.name}」赠予${name}`, "gift")}
                            >
                              {i.name}{i.quantity > 1 && <em>×{i.quantity}</em>}
                            </button>
                          ))}
                        </div>
                      )}
                      <p className="zp-sect-h">摸他<span>　有险——好感 -6 起步，被抓更难看</span></p>
                      {theirs.length + extraSeen.length === 0 ? (
                        <p className="zp-empty">还不知道他身上有什么——先探查，才知道值得摸什么。</p>
                      ) : (
                        <div className="zp-chips">
                          {[...theirs, ...extraSeen.map((i) => ({ name: i.name, quantity: 1 }))].map((i, idx) => (
                            <button
                              key={idx}
                              className="zp-chip give"
                              disabled={disabled}
                              onClick={() => onAct(`趁${name}不注意，把「${i.name}」摸走`, "steal")}
                            >
                              {i.name}{i.quantity > 1 && <em>×{i.quantity}</em>}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  {self && (
                    <>
                      <p className="zp-sect-h">你的背包<span>　{mine.length} 件</span></p>
                      {mine.length === 0 ? (
                        <p className="zp-empty">空空如也。</p>
                      ) : (
                        <div className="zp-chips">
                          {mine.map((i, idx) => (
                            <span key={idx} className="zp-chip">
                              {i.name}{i.quantity > 1 && <em>×{i.quantity}</em>}
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* ── 关系：他的关系网 + 你定义的关系（鬼谷「定义关系」的等价物） ── */}
              {tab === "relations" && (
                <div className="zp-sect">
                  {/* 他是谁（2026-11-26）：关系页先答"这人什么来路"，
                      也压住卡头下方那块空白——此前一眼看过去全是空的。 */}
                  {(sheet?.role || sheet?.title || sheet?.background) && (
                    <div className="zp-ident">
                      {(sheet?.role || sheet?.title) && (
                        <p className="zp-ident-line">
                          {[sheet?.role, sheet?.title].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {sheet?.background && <p className="zp-ident-brief">{sheet.background}</p>}
                    </div>
                  )}

                  {/* ── 关系速览（2026-11-26）：先把"我和你眼下算什么"说清楚，
                      再谈他认识谁。此前这页只有两个 0 和大片空白，看不出关系感。 ── */}
                  <div className="zp-relsum">
                    <div className="zp-relsum-row">
                      <span className="zp-relsum-k">你对他</span>
                      <RelationScale level={level} />
                      <b className={`zp-relsum-v${level < 0 ? " neg" : ""}${level === 0 ? " zero" : ""}`}>
                        {level === 0 ? "尚未打过交道" : `${affinityText(level)} · ${relationTier(level)}`}
                      </b>
                    </div>
                    <div className="zp-relsum-row">
                      <span className="zp-relsum-k">他最近</span>
                      <span className="zp-relsum-t">
                        {sheet?.lastAct?.line
                          ? `${sheet.lastAct.line}${sheet.lastAct.round ? `（第 ${sheet.lastAct.round} 轮）` : ""}`
                          : "尚无单独往来。与其对话后，记录将显示于此。"}
                      </span>
                    </div>
                  </div>

                  {/* ── 关系图谱（对标鬼谷亲族关系图）：中心是自己，按身份分栏散开 ── */}
                  <div className="zg-head">
                    <div className="zg-tabs">
                      <button className={`zg-tab${graphTab === "kin" ? " on" : ""}`} onClick={() => setGraphTab("kin")}>
                        亲族关系<span>{graph?.kin.length ?? 0}</span>
                      </button>
                      <button className={`zg-tab${graphTab === "social" ? " on" : ""}`} onClick={() => setGraphTab("social")}>
                        人际关系<span>{graph?.social.length ?? 0}</span>
                      </button>
                    </div>
                    <div className="zg-side">
                      <button className={`zg-side-btn${affinitySide === "mine" ? " on" : ""}`} onClick={() => setAffinitySide("mine")} title="我对他的亲密度">
                        我对他
                      </button>
                      <button className={`zg-side-btn${affinitySide === "theirs" ? " on" : ""}`} onClick={() => setAffinitySide("theirs")} title="他对我的亲密度">
                        他对我
                      </button>
                    </div>
                  </div>
                  {graphLoading ? (
                    <p className="zp-empty">正在梳理他与各人的牵涉…</p>
                  ) : graph && (graphTab === "kin" ? graph.kin : graph.social).length > 0 ? (
                    <div className="zg-map">
                      <div className="zg-center" title={name}>
                        <span className="zg-ava">{(name || "？").slice(0, 1)}</span>
                        <b>{name}</b>
                        <em>本人</em>
                      </div>
                      <div className="zg-nodes">
                        {(graphTab === "kin" ? graph.kin : graph.social).map((e) => {
                          const lv = affinitySide === "mine" ? e.myLevel : e.theirLevel;
                          return (
                            <div key={e.name} className="zg-node" title={e.theirWords ? `他原话：${e.theirWords}` : e.label}>
                              <span className="zg-ava">{e.name.slice(0, 1)}</span>
                              <span className="zg-node-main">
                                <b>{e.name}</b>
                                <em className={`zg-bond ${e.bond}`}>{e.label}</em>
                                {e.brief && <i>{e.brief}</i>}
                              </span>
                              <span className={`zg-aff${lv !== null && lv < 0 ? " neg" : ""}`}>
                                {lv === null ? "—" : `${lv > 0 ? "+" : ""}${lv}`}
                                <small>{affinityText(lv)}</small>
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {affinitySide === "theirs" && (
                        <p className="zg-hint">本系统只记「我对他」的亲疏——他对我没单独记账，不编数字。</p>
                      )}
                    </div>
                  ) : graph?.emptyHint ? (
                    // emptyHint 里已经说了"关系不是点出来的"，别再补一句同义话
                    <p className="zp-empty">{graph.emptyHint}</p>
                  ) : (
                    <div className="zp-empty-guide">
                      <p className="zp-empty">他跟谁有牵涉，还没进档案。</p>
                      <p className="zp-empty-hint">
                        在正文里提起他、从旁人嘴里听到他，这张网才会自己长出来。
                      </p>
                    </div>
                  )}
                  {/* 求一段关系：点一下只是"开口"，成不成看他怎么回 */}
                  {!self && sessionId && (
                    <>
                      <p className="zp-sect-h">求一段关系<span>　他得应，不是点了就有</span></p>
                      <div className="zp-bond-groups">
                        {BOND_GROUPS.map((g) => (
                          <div key={g.label} className="zp-bond-group">
                            <span className="zp-bond-label">{g.label}<em>{g.hint}</em></span>
                            <div className="zp-chips">
                              {g.keys.map((k) => (
                                <button
                                  key={k}
                                  className={`zp-chip ask${reqWant?.key === k ? " on" : ""}`}
                                  disabled={disabled || bondBusy}
                                  onClick={() => { setReqWant({ key: k, label: BOND_ASK_LABEL[k] }); setBondWords(""); setBondProc(null); }}
                                >
                                  {BOND_ASK_LABEL[k]}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                      {reqWant && (
                        <div className="zp-askbox">
                          <p className="zp-hint">开口方式（可留空，由角色自行应答）：求他{BOND_ASK_LABEL[reqWant.key]}</p>
                          <div className="zp-relnote-row">
                            <input
                              className="zp-input"
                              value={bondWords}
                              placeholder="例如：我想跟着你学，脏活累活我全包"
                              maxLength={160}
                              onChange={(e) => setBondWords(e.target.value)}
                              onKeyDown={(e) => { if (e.key === "Enter") void requestBond(reqWant.key, reqWant.label); }}
                            />
                            <button className="zp-send" disabled={bondBusy} onClick={() => void requestBond(reqWant.key, reqWant.label)}>
                              {bondBusy ? "他在想…" : "递过去"}
                            </button>
                          </div>
                        </div>
                      )}
                      {bondProc && bondProc.steps.length > 0 && (
                        <div className={`zp-proc${bondProc.allowed === false ? " blocked" : ""}`}>
                          {/* 一整段推演（2026-11-28）：拆成「开口/够不着？/他心里/他回你」四帧太尬，
                              而且"他应了——因为…"是判定，属后台。这里只写发生了什么。 */}
                          <p className="zp-proc-text">{bondProc.steps.map((s) => s.text).join("")}</p>
                        </div>
                      )}
                    </>
                  )}
                  <p className="zp-sect-h">你与他<span>　自己记，AI 也会看见</span></p>
                  <div className="zp-relnote-row">
                    <input
                      className="zp-input"
                      value={relNote || sheet?.relationNote || ""}
                      placeholder={`你和${name}是什么关系（如：过命的交情 / 杀父之仇）`}
                      maxLength={30}
                      disabled={disabled}
                      onChange={(e) => { setRelNote(e.target.value); setRelSaved(false); }}
                      onKeyDown={(e) => { if (e.key === "Enter") void saveRelNote(); }}
                    />
                    <button className="zp-send" disabled={disabled} onClick={() => void saveRelNote()}>
                      {relSaved ? "已记 ✓" : "记下"}
                    </button>
                  </div>
                  <p className="zp-hint">这是你自己下的定义——写进档案，AI 后续按这个关系演。</p>
                </div>
              )}

              {/* ── 本事：功法神通（检定时按它给探查/判定加成） ── */}
              {tab === "skills" && (
                <div className="zp-sect">
                  <p className="zp-sect-h">本事<span>　他会什么，按门类分</span></p>
                  {sheet?.abilities && sheet.abilities.length > 0 ? (
                    <ul className="zp-skills">
                      {sheet.abilities.map((a, idx) => {
                        const k = SKILL_KINDS.find((x) => x.test.test(a)) || SKILL_KINDS[SKILL_KINDS.length - 1];
                        return (
                          <li key={idx} className="zp-skill">
                            <span className={`zp-skill-tag ${k.key}`}>{k.label}</span>
                            <span className="zp-skill-name">{a}</span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="zp-empty">档案里没记他会什么——底细页「一键填充」可补。</p>
                  )}
                  {!!(sheet?.weapons?.length || sheet?.moves?.length) && (
                    <div className="mt-3 space-y-2">
                      {!!sheet?.weapons?.length && (
                        <div>
                          <p className="zp-sect-h">兵刃<span>　战斗时直接调用</span></p>
                          <ul className="zp-skills">
                            {sheet.weapons.map((w, i) => (
                              <li key={i} className="zp-skill">
                                <span className="zp-skill-tag">兵刃</span>
                                <span className="zp-skill-name">{w}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {!!sheet?.moves?.length && (
                        <div>
                          <p className="zp-sect-h">招式<span>　战斗时按这些出招</span></p>
                          <ul className="zp-skills">
                            {sheet.moves.map((m, i) => (
                              <li key={i} className="zp-skill">
                                <span className="zp-skill-tag">招式</span>
                                <span className="zp-skill-name">{m}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                  {!self && (
                    <p className="zp-hint">探查他时，你自己的本事（这一页是<b>他的</b>）决定看多清。</p>
                  )}
                </div>
              )}

              {/* ── 交往：他跟谁、做过什么（2026-11-28） ──
                  用户要"工整的一行一件"，也要"完整过程不是一堆流水账"。
                  两者不矛盾，只是**分两层**：
                    上：他走过来的那几段（有全文，能读，是他这一阵的样子）
                    细碎往来（递话、得物、打听，已折叠）
                  所以这一页不是日志，是**传记目录 + 附录**。 */}
              {tab === "trace" && (() => {
                const rows = trace?.entries || [];
                const chapters = rows.filter((e) => e.body);
                const rest = rows.filter((e) => !e.body);
                const brief = (text?: string) => {
                  const t = (text || "").replace(/\s+/g, " ").trim();
                  // 取前三句：一句太像标题，三句才是"这一段讲什么"
                  const sents = t.split(/(?<=[。！？])/).filter(Boolean).slice(0, 3).join("");
                  const cut = sents || t;
                  return cut.length > 82 ? `${cut.slice(0, 82)}…` : cut;
                };
                return (
                  <div className="zp-sect">
                    <p className="zp-sect-h">交往<span>　他跟谁、做过什么；他不知道的，这里也没有</span></p>

                    {(trace?.pending.doing || trace?.pending.promise) && (
                      <div className="zp-trail-now">
                        {trace?.pending.doing && <p><em>手上</em>{trace.pending.doing}</p>}
                        {trace?.pending.promise && <p><em>应下</em>{trace.pending.promise}</p>}
                      </div>
                    )}

                    {traceBusy && <p className="zp-empty">翻他的往来……</p>}

                    {!traceBusy && trace && !rows.length && (
                      <p className="zp-empty">他这一阵没跟谁打过交道。</p>
                    )}

                    {/* ① 他走过来的几段：有正文，可以读 */}
                    {!!chapters.length && (
                      <div className="zp-trail">
                        {chapters.map((e) => (
                          <div key={e.id} className={`zp-trail-row ${e.kind}${e.notable ? " key" : ""} wide`}>
                            <span className="zp-trail-pair">
                              <span className="zp-trail-me">
                                <SagaAvatar name={e.self} sagaId={sagaId} size={28} />
                              </span>
                              {e.other && (
                                <>
                                  <i className="zp-trail-link" aria-hidden />
                                  <SagaAvatar name={e.other} sagaId={sagaId} size={28} />
                                </>
                              )}
                            </span>
                            <span className="zp-trail-body">
                              <span className="zp-trail-title">{e.title || "这一章"}</span>
                              <span className="zp-trail-line">{brief(e.body)}</span>
                              <button
                                type="button"
                                className="zp-trail-more"
                                onClick={() => setOpenChapter(openChapter === e.id ? null : e.id)}
                              >
                                {openChapter === e.id ? "收起" : "读这一段"}
                              </button>
                              {openChapter === e.id && e.body && <span className="zp-trail-text">{e.body}</span>}
                            </span>
                            <span className="zp-trail-round">{e.round > 0 ? `第 ${e.round} 轮` : ""}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* ② 细碎往来：折叠。它们不是没用，是不该占着主位 */}
                    {!!rest.length && (
                      <>
                        <button
                          type="button"
                          className="zp-trail-fold"
                          onClick={() => setOpenRest(!openRest)}
                        >
                          {openRest ? "收起细碎往来" : `细碎往来 · ${rest.length} 条`}
                        </button>
                        {openRest && (
                          <div className="zp-trail">
                            {rest.map((e) => (
                              <div key={e.id} className={`zp-trail-row ${e.kind}${e.notable ? " key" : ""}`}>
                                <span className="zp-trail-pair">
                                  <span className="zp-trail-me">
                                    <SagaAvatar name={e.self} sagaId={sagaId} size={28} />
                                  </span>
                                  {e.other && (
                                    <>
                                      <i className="zp-trail-link" aria-hidden />
                                      <SagaAvatar name={e.other} sagaId={sagaId} size={28} />
                                    </>
                                  )}
                                </span>
                                <span className="zp-trail-body">
                                  <span className="zp-trail-line">{e.line}</span>
                                </span>
                                <span className="zp-trail-round">{e.round > 0 ? `第 ${e.round} 轮` : ""}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}

                    <p className="zp-sect-h" style={{ marginTop: 12 }}>
                      你和他说过的话<span>　完整记录在往来里，可一直往上翻</span>
                    </p>
                    {trace?.chats.length ? (
                      <div className="zp-trail-chats">
                        {trace.chats.map((c) => (
                          <button key={c.id} type="button" className="zp-trail-chat" onClick={() => onOpenChat?.(name)}>
                            <span className="zp-trail-chat-t">{c.lastText}</span>
                            <em>第 {c.round} 轮 · {c.count} 句{c.kind === "group" ? " · 群" : ""}</em>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="zp-empty">还没跟他说过话。</p>
                    )}
                  </div>
                );
              })()}

              {/* ── 记忆：他经历过什么（客观第三人称，可查看） ──
                  2026-11-23：经历流是"他本人"的证据。这一页只读，不调模型——
                  看记忆不该花钱；长期记忆由模型惰性总结，改在人物卡编辑里。 */}
              {tab === "memory" && (
                <div className="zp-sect">
                  {/* ── 他自己记下的（2026-11-30）─────────────────────────
                      章纲写"这一章发生了什么"，这里写"他记下了什么"。
                      日记体、一两句、小事不记——所以空着才是常态，不是坏了。 */}
                  {(sheet?.experiences || []).length > 0 && (
                    <div style={{ marginBottom: 14 }}>
                      <p className="zp-sect-h">
                        他自己的记<span>　他用自己的话记下的，不是别人转述</span>
                      </p>
                      <ol className="zm-exp">
                        {[...(sheet!.experiences || [])].reverse().map((e, k) => (
                          <li key={`${e.chapter}-${e.round}-${k}`} className="zm-exp-item">
                            <span className="zm-exp-when">
                              第 {e.chapter} 章{e.round ? ` · 第 ${e.round} 轮` : ""}
                              {e.at ? ` · ${e.at}` : ""}
                            </span>
                            <p className="zm-exp-text">{e.text}</p>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}


                  <p className="zp-sect-h">记忆<span>　他自己经历过的，不是程序状态</span></p>

                  {memoryBusy && <p className="zp-empty">翻他的旧账……</p>}

                  {!memoryBusy && !memory && (
                    <p className="zp-empty">还没有可看的记录（这一局里他还没什么值得记的事）。</p>
                  )}

                  {!memoryBusy && memory && memory.events.length === 0 && !memory.longTerm && (
                    <p className="zp-empty">他还没有值得记的事。有些人不记事，也不是坏事。</p>
                  )}

                  {memory?.longTerm && (
                    <>
                      <p className="zp-sect-h" style={{ marginTop: 10 }}>他自己说的<span>　长期记忆（模型写的，不手改）</span></p>
                      <p className="zp-para">{memory.longTerm}</p>
                    </>
                  )}

                  {!!memory?.events.length && (
                    <>
                      <p className="zp-sect-h" style={{ marginTop: 12 }}>
                        经历<span>　{memory.notable ? `其中 ${memory.notable} 件要紧的` : "都是小事"}</span>
                      </p>
                      <div className="zp-thread">
                        {memory.events.slice().reverse().map((e) => (
                          <p key={e.id} className="zp-thread-l">
                            <span className="zp-thread-who">第 {e.round} 轮</span>
                            <span className="zp-thread-t">
                              {e.line}
                              {e.weight === "notable" && <em className="zp-mem-key">　要紧</em>}
                            </span>
                          </p>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* ── 交互：与独立交互面板同一批动作（战斗/切磋/递帖/传音/销毁…） ──
                  2026-11-17 夜定调：玩家与 NPC 共用一套交互函数，
                  角色卡里的这一页就是那套函数在这张卡上的入口，不是另一套 UI。 */}
              {tab === "talk" && (
                <div className="zp-sect">
                  <p className="zp-sect-h">动作<span>　玩家与 NPC 走的是同一批函数</span></p>
                  <SocialActions sessionId={sessionId || null} name={name} onOpenChat={onOpenChat} onAct={onAct} />

                  <p className="zp-sect-h" style={{ marginTop: 12 }}>
                    最近几句<span>　完整记录在往来里，可一直往上翻</span>
                  </p>
                  {latestTalk ? (
                    <div className="zp-thread">
                      {latestTalk.messages.slice(-6).map((m) => (
                        <p key={m.id} className={`zp-thread-l${m.by === "player" ? " me" : ""}`}>
                          <span className="zp-thread-who">{m.from}</span>
                          <span className="zp-thread-t">{m.text}</span>
                        </p>
                      ))}
                    </div>
                  ) : (
                    <p className="zp-empty">还没跟他说过话。</p>
                  )}
                  {onOpenChat && (
                    <button type="button" className="zp-talk" style={{ marginTop: 10 }} onClick={() => onOpenChat(name)}>
                      去传音 / 设法结识
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── 自己写一句：自由输入永远在底部，永远不被拒绝 ── */}
        <div className="zp-write">
          <input
            className="zp-input"
            value={custom}
            placeholder={`对${name}做什么，直接写`}
            disabled={disabled}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && custom.trim()) {
                onAct(personify(custom.trim(), name));
                setCustom("");
              }
            }}
          />
          <button
            className="zp-send"
            disabled={disabled || !custom.trim()}
            onClick={() => {
              if (!custom.trim()) return;
              onAct(personify(custom.trim(), name));
              setCustom("");
            }}
          >
            说出口
          </button>
        </div>

        <p className="zp-foot">
          {riskLabel("deadly") === "必翻脸" ? "动作标「必翻脸」的，做完他会记着。" : ""}
        </p>
      </aside>
    </>
  );
}
