/**
 * 世界推演（world-simulation）
 *
 * 定调（2026-11-15 用户）：世界自己长，玩家只扮演自己；世界的事不写进正文。
 * 所以这一层只做一件事：**把「已经发生过的轮次」投影成一份「看世界」的视图**。
 *
 * 三条硬规矩（与地图「走格子不走力导向」是同一条判据）：
 *  1. 不生成正文、不生成新人物、不调模型、不写第二份世界状态；
 *  2. 输入只有已有 turns + 已有结构化事实，输出只是视图数据；
 *  3. 同一份输入 → 逐字段全等（刷新可重算、回放可核对），禁用 Math.random / Date.now。
 *
 * 「叙事者 GM 通道」（Concordia 的 Game Master：知道全局、自行生成主线支线、补叙事空间）
 * 是下一步的事；本模块给出它将来要填的数据位，但不冒充它已经接上。
 */

// ── 一、数据结构 ────────────────────────────────────────────────────────────

/** 事件波及范围。local 不广而告之，global 才对所有人可见。 */
export type WorldScope = "local" | "faction" | "global";

/** 故事线：主线 / 支线 / 事例。由已发生的事聚合，不是叙事者新编的剧情。 */
export interface StoryThread {
  id: string;
  kind: "main" | "side" | "incident";
  title: string;
  stage: "seed" | "growing" | "settled";
  place: string;
  actors: string[];
  fromRound: number;
  lastRound: number;
  /** 每条线都能指到来源轮次，不许凭空长出来 */
  evidenceRounds: number[];
}

/** 世界事件。audience 是「谁知道这件事」，不是「谁能看见面板」。 */
export interface WorldEvent {
  id: string;
  round: number;
  place: string;
  scope: WorldScope;
  audience: string[];
  text: string;
  /** 从哪一类结构化事实推出来的，用于「每条都能指到来源」 */
  source: "turn" | "causality" | "place" | "item" | "relation";
  threadId?: string;
}

/** 远程往来。私聊 / 群聊是两种通道，字形由世界观决定，引擎不判世界常识。 */
export interface RemoteMessage {
  id: string;
  round: number;
  channel: "private" | "group";
  form: string;
  from: string;
  to: string;
  text: string;
  initiatedBy: "npc" | "world";
  /** 消息源自的事件所在地与范围（观察点按它精确过滤，不做子串误配） */
  sourcePlace?: string;
  sourceScope?: WorldScope;
}

export type WorldGenre = "modern" | "xianxia" | "wuxia" | "scifi" | "other";

/** 世界观 → 通信字形。纯声明表：不写「夜里不能传音」这类文化规则。 */
export interface WorldSkin {
  genre: WorldGenre;
  privateLabel: string;
  groupLabel: string;
  privateForm: string;
  groupForm: string;
  incomingHint: string;
  /** 这个世界观里有没有远程通道（声明，不是运行时推断） */
  remoteEnabled: boolean;
}

export const WORLD_SKINS: Record<WorldGenre, WorldSkin> = {
  modern: {
    genre: "modern", privateLabel: "私聊", groupLabel: "群聊",
    privateForm: "一条新消息", groupForm: "群里有人说话",
    incomingHint: "屏幕亮了一下", remoteEnabled: true,
  },
  xianxia: {
    genre: "xianxia", privateLabel: "传音", groupLabel: "阵盘",
    privateForm: "一缕传音入耳", groupForm: "阵盘上浮起几道神识",
    incomingHint: "耳边响起一道神识", remoteEnabled: true,
  },
  wuxia: {
    genre: "wuxia", privateLabel: "密信", groupLabel: "江湖传书",
    privateForm: "飞鸽落檐", groupForm: "帖子上多了几行字",
    incomingHint: "檐上落下一只鸽子", remoteEnabled: true,
  },
  scifi: {
    genre: "scifi", privateLabel: "私频", groupLabel: "公共频道",
    privateForm: "加密私频接入", groupForm: "公共频道跳出几条讯息",
    incomingHint: "频道指示灯亮了", remoteEnabled: true,
  },
  other: {
    genre: "other", privateLabel: "私语", groupLabel: "众人语",
    privateForm: "有人递来一句话", groupForm: "一阵人声",
    incomingHint: "有人找你", remoteEnabled: false,
  },
};

export function resolveSkin(genre?: string): WorldSkin {
  return WORLD_SKINS[(genre || "other") as WorldGenre] || WORLD_SKINS.other;
}

// ── 二、社交门槛 ────────────────────────────────────────────────────────────

export interface ContactGate {
  /** 我知道这个人 / 这个人知道我（正文里出现过就算） */
  known: boolean;
  /** 对方接受了这个通道（给了传音令牌 / 加了好友 / 认得我的神识） */
  accepted: boolean;
  /** 世界观里这条通道存在 */
  channelOpen: boolean;
}

/**
 * 用户原话：「需要别人接受**或者**知道了之后，你才能去进行私信、传音、群聊活动」。
 * 是「或」，不是「且」——所以 known || accepted 即可，两者皆无就明确拦下并说人话。
 */
export function canContact(gate: ContactGate): { allowed: boolean; reason: string } {
  if (!gate.channelOpen) return { allowed: false, reason: "这个世界还没有这样的往来通道" };
  if (!gate.known && !gate.accepted) return { allowed: false, reason: "还不知道这个人，也没有得到应允" };
  return { allowed: true, reason: "" };
}

// ── 三、正文 / 系统态分离（判别测试的落点） ─────────────────────────────────

export interface RawTurn {
  round: number;
  playerAction: string;
  narrative: string;
  attemptLabel?: string;
  attemptNote?: string;
  attemptHint?: string;
  inspectBrief?: string;
  youLines?: string[];
  worldLines?: string[];
  timeLine?: string;
}

/** 正文视图：**只**允许出现这三样。系统态一律不回流到叙事流。 */
export interface NarrativeView {
  round: number;
  playerAction: string;
  narrative: string;
}

export function toNarrativeView(t: RawTurn): NarrativeView {
  return { round: t.round, playerAction: t.playerAction, narrative: t.narrative };
}

export type EchoKind = "you" | "world" | "time" | "attempt" | "inspect";

export interface EchoLine {
  round: number;
  kind: EchoKind;
  text: string;
}

/** 原本贴在正文下面的三行 / 回执，全部搬进「世界推演」的回声区。 */
export function toEchoes(t: RawTurn): EchoLine[] {
  const out: EchoLine[] = [];
  for (const line of t.youLines || []) out.push({ round: t.round, kind: "you", text: line });
  // 回执是独立的一条信息：「做了什么」和「本轮落没落定」不是一回事。
  // 但生产端有时会把回执也写进 youLines（两条一模一样的行），此时去重——
  // 既不能吞（玩家要在单独窗里看到「本轮未落定」），也不能重复（一屏两条相同的话）。
  if (t.attemptLabel) {
    const text = `${t.attemptLabel}${t.attemptNote ? `：${t.attemptNote}` : ""}`;
    const duplicated = out.some((e) => e.text === text || e.text.startsWith(t.attemptLabel as string));
    if (!duplicated) out.push({ round: t.round, kind: "attempt", text });
  }
  for (const line of t.worldLines || []) out.push({ round: t.round, kind: "world", text: line });
  if (t.timeLine) out.push({ round: t.round, kind: "time", text: t.timeLine.replace(/^时\s*/, "") });
  if (t.attemptHint) out.push({ round: t.round, kind: "attempt", text: t.attemptHint });
  if (t.inspectBrief) out.push({ round: t.round, kind: "inspect", text: t.inspectBrief });
  return out;
}

// ── 四、投影 ────────────────────────────────────────────────────────────────

export interface WorldPushInput {
  turns: RawTurn[];
  /** 结构化地点（来自 extensions.places）；没有就不猜 */
  places?: { current?: string; known?: string[]; visits?: Record<string, number> };
  /** 已知人物（正文里出现过＝知道了，用于知情范围与往来门槛） */
  knownPeople?: string[];
  /** 谁在此地。没给就是「不知道谁在场」，不编 */
  peopleByPlace?: Record<string, string[]>;
  genre?: string;
  /** 显式覆盖远程通道是否存在；不传按世界观字形表 */
  remoteEnabled?: boolean;
  /** 玩家选择的观察点。空 = 全景。选了也不改任何状态 */
  focusPlace?: string;
  /** 确定性随机源；不传用固定值，保证刷新全等 */
  seed?: number;
}

export interface WorldPushView {
  skin: WorldSkin;
  threads: StoryThread[];
  events: WorldEvent[];
  messages: RemoteMessage[];
  echoes: EchoLine[];
  /** 叙事里出现过的**时间说法**（只罗列原文，不做推算、不排序成时间轴） */
  timeClues: string[];
  /** 可切换的观察点 */
  places: string[];
  /** 已记录的轮次数——纯计数，不是「第 N 日」 */
  recorded: number;
  notice: string;
}

/** 只抽叙事里写过的时间说法，不推算、不换算、不假装算得准。 */
const TIME_WORD = /(五百年前|三百年前|百年前|数十年前|十年前|数年前|去年|今年|明年|次年|翌日|次日|三日后|数日后|多年后|多年以前|此后|当夜|当晚|清晨|黄昏|午时|子时|第[一二三四五六七八九十百]+年|[0-9]+年前|[0-9]+年后)/g;

export function collectTimeClues(narratives: string[]): string[] {
  const found: string[] = [];
  for (const n of narratives) {
    const m = n.match(TIME_WORD);
    if (m) for (const w of m) if (!found.includes(w)) found.push(w);
  }
  return found.slice(0, 6);
}

/** 确定性 PRNG：同一 seed 永远同一串数，禁用 Math.random / Date.now。 */
function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function placeOf(t: RawTurn, input: WorldPushInput, prior: string): string {
  // 归属依据（按可靠度降序）：① 本轮 worldLines——事件行是结构化差异的文本化，自带地名最可信；
  // ② narrative 里已知地名**最后**一次命中（叙事终点：「他从东市回到三更酒馆」归三更酒馆）；
  // ③ 上一轮地点 / 当前所在兜底。都不命中就沿用兜底，不编。
  // 注意：这是「在哪发生的归属判定」，不是从正文猜新地名——候选只有已登记的 known。
  const known = input.places?.known || [];
  const narrative = t.narrative || "";
  for (const source of [(t.worldLines || []).join(" "), narrative]) {
    let best = "";
    let pos = -1;
    for (const p of known) {
      if (!p) continue;
      const i = source.lastIndexOf(p);
      if (i < 0) continue; // 未命中不参与平局（lastIndexOf=-1 会与 pos 初值撞车，把没出现过的最长地名选中）
      // 同位置平局取更长地名：「三更酒馆后院」不能被它的前缀「三更酒馆」抢先
      if (i > pos || (i === pos && p.length > best.length)) { pos = i; best = p; }
    }
    if (best) return best;
  }
  return prior || input.places?.current || "";
}

/**
 * 把已有轮次投影成「世界长成什么样」。
 *
 * 关键：这是**投影**不是**生成**。事件文本全部来自已有的 worldLines / 结构化地点差异，
 * 故事线由这些事件按地点聚合，往来消息也只围绕已发生的事件出现。没有事实就没有内容。
 */
export function buildWorldPush(input: WorldPushInput): WorldPushView {
  const skin = resolveSkin(input.genre);
  const rng = makeRng(input.seed ?? 20261115);
  const turns = input.turns || [];
  const echoes: EchoLine[] = [];
  const events: WorldEvent[] = [];
  const timeClues = collectTimeClues(turns.map((t) => t.narrative || ""));

  let priorPlace = input.places?.current || "";
  const seenPlaces = new Set<string>(input.places?.known || []);

  for (let turnIdx = 0; turnIdx < turns.length; turnIdx += 1) {
    const t = turns[turnIdx];
    echoes.push(...toEchoes(t));
    const place = placeOf(t, input, priorPlace);
    if (place) { seenPlaces.add(place); priorPlace = place; }

    // 「世」行本来就是结构化差异推出的事实，搬到事件流里，并按范围限定知情者。
    for (let i = 0; i < (t.worldLines || []).length; i++) {
      const text = (t.worldLines || [])[i];
      if (!text) continue;
      const audience = place ? (input.peopleByPlace?.[place] || []) : [];
      events.push({
        // id 带 turnIdx：同 round 的两条 turns 不撞车（React key 冲突）
        id: `ev-${t.round}-${turnIdx}-${i}`,
        round: t.round,
        place,
        scope: "local",           // 默认是某地的小事，不广而告之
        audience,
        text,
        source: "turn",
      });
    }
  }

  // 故事线：把同地点的事件聚成一条线。事例长多了就是支线，再长就是主线。
  // 这是「从事例里长出来的线」，不是叙事者新编的剧情。
  const byPlace = new Map<string, WorldEvent[]>();
  for (const e of events) {
    const key = e.place || "未明之地";
    const list = byPlace.get(key) || [];
    list.push(e);
    byPlace.set(key, list);
  }
  const threads: StoryThread[] = [];
  let ti = 0;
  for (const [place, list] of byPlace) {
    const rounds = Array.from(new Set(list.map((e) => e.round))).sort((a, b) => a - b);
    const count = list.length;
    const id = `th-${ti++}`;
    const thread: StoryThread = {
      id,
      kind: count >= 4 ? "main" : count >= 2 ? "side" : "incident",
      title: place === "未明之地" ? "一处还没记下名字的地方" : `${place}这边的事`,
      stage: "seed",
      place,
      actors: Array.from(new Set(list.flatMap((e) => e.audience))).slice(0, 8),
      fromRound: rounds[0] ?? 1,
      lastRound: rounds[rounds.length - 1] ?? 1,
      evidenceRounds: rounds,
    };
    threads.push(thread);
    for (const e of list) e.threadId = id;
  }
  // 生长阶段只在这里统一终判（固定顺序、确定性）：久未动的线先判 settled，其余按证据轮数长。
  // maxRound 取全部轮次的最大值——存档乱序（恢复/回放）时末元素不是最大轮。
  const maxRound = turns.length ? Math.max(...turns.map((t) => t.round || 0)) : 0;
  for (const th of threads) {
    if (maxRound - th.lastRound >= 3) th.stage = "settled";
    else if (th.evidenceRounds.length >= 2) th.stage = "growing";
  }

  // 往来：只有「已知的人」+「有远程通道」+「确实发生了事」才会冒出消息。
  // 概率由 seed 决定（可测、可回放），不凭空聊天、不替 NPC 编剧情。
  const messages: RemoteMessage[] = [];
  const knownPeople = (input.knownPeople || []).filter(Boolean);
  const knownSet = new Set(knownPeople);
  const remoteOpen = input.remoteEnabled ?? skin.remoteEnabled;
  for (const e of events) {
    const here = (input.peopleByPlace?.[e.place] || []).filter((p) => knownSet.has(p));
    if (canContact({ known: here.length > 0, accepted: false, channelOpen: remoteOpen }).allowed) {
      if (here.length >= 2 && rng() < 0.38) {
        messages.push({
          id: `msg-g-${e.round}-${e.id}`, round: e.round, channel: "group",
          form: skin.groupForm, from: here[0], to: `${skin.groupLabel}·${e.place || "此地"}`,
          text: `几个人就「${e.text}」说了几句`, initiatedBy: "world",
          sourcePlace: e.place || "", sourceScope: e.scope,
        });
      }
      if (rng() < 0.28) {
        messages.push({
          id: `msg-p-${e.round}-${e.id}`, round: e.round, channel: "private",
          form: skin.privateForm, from: here[Math.floor(rng() * here.length)], to: "你",
          text: `就「${e.text}」递来一句话`, initiatedBy: "npc",
          sourcePlace: e.place || "", sourceScope: e.scope,
        });
      }
    }
  }

  // 观察点：选了某地就只看此地（消息按源事件所在地精确归属）+ 全世界事件；没选就是全景。
  const focus = input.focusPlace || "";
  const visibleEvents = focus
    ? events.filter((e) => e.place === focus || e.scope === "global")
    : events;
  const visibleThreads = focus
    ? threads.filter((th) => th.place === focus)
    : threads;
  const visibleMessages = focus
    ? messages.filter((m) => (m.sourcePlace || "") === focus || m.sourceScope === "global")
    : messages;

  return {
    skin,
    threads: visibleThreads,
    events: visibleEvents,
    messages: visibleMessages,
    echoes,
    timeClues,
    places: Array.from(seenPlaces).filter(Boolean),
    recorded: turns.length,
    notice: turns.length
      ? "这里只把已经发生的事摆开给你看。故事线由写正文的那一路去长，不会自己往正文里塞字。"
      : "世界还没有开始。",
  };
}
