/**
 * NPC 的线 · 他手上那件没办完的事（2026-11-27 夜）
 *
 * 用户定调（原话在 `PROCESS/游戏模式-活人世界.md`）：
 *   「主动行动指的是 npc 有单独的行动，= npc 被一个玩家操控，被一个真实生存的人类操控」
 *   「每个 npc 都有物品栏；角色卡就是个人面板，当然有物品栏」
 *
 * 已有的地基（别重复造）：
 *   · 物品本来就有归属：`GameItem.owner`，`applyItemChanges` 按 (name, owner) 隔离；
 *   · 角色卡已经有「个人背包」，按 owner 过滤（`CharacterSheetPanel`）。
 *   **缺的不是栏位，是没有人往他的栏位里放过东西。**
 *
 * 所以这一层只补一件事：**他手上有一件正在办的事，办完会落到他手上**。
 *
 * 三条判据：
 *   ① **零模型**。第几步、共几步是确定性的，每轮都能推进，不花一分钱。
 *      模型只在"他这一拍具体怎么做的"才叫（下一层，不在这里）。
 *   ② **从卡上长出来**，不凭空编：行当、仇怨、亲近。三条规则，说不出理由就不给
 *     ——宁可让他闲着，也不给他派一件假事。
 *   ③ **产出进他的背包**（`items` + `owner === 他`），不是记在卡上一句话。
 *      玩家打开他的角色卡，能在「个人背包」里看到那件东西。
 */

import type { GameItem } from "./types";
import type { SagaLineStyle } from "./narrative/types";

export type PursuitCategory = "equipment" | "quest" | "consumable" | "currency";

export interface PursuitYield {
  name: string;
  category: PursuitCategory;
  /** 一句话说明它特殊在哪（进背包时的 source） */
  note?: string;
  /**
   * 从谁手上拿来的（2026-11-27）。
   *
   * 有这一条，办成时走 `transfer` 而不是 `gain`——东西是**从他手上到你手上**，
   * 不是凭空多出来一件。这是"他的行动改世界"的最小落点：
   * 他偷你的、抢你的、从你柜台底下摸走的，都在同一个 `applyItemChanges` 里。
   */
  from?: string;
}

/** 他在办的一件事。`of` = 一共几拍，`step` 从 1 起；step 到 of 即办完。 */
export interface Pursuit {
  /** 一句人话：他在办什么（面板上直接念） */
  what: string;
  step: number;
  of: number;
  /** 第几轮起的心 */
  since: number;
  /** 在哪儿办（空 = 没写清） */
  place?: string;
  /**
   * 冲谁办的（2026-11-27）：办成时要落一条**世界事实**。
   *
   * 这条事实的 `knownBy` 只有他自己——所以玩家**不会**在正文里看到，
   * 除非走到那儿、有人告诉他、或者他自己被查出来。
   * 这就是「他在你背后摸底，你可能永远不知道」的最小实现。
   */
  target?: string;
  /** 办成了落到手上的东西（没有就只落一件事，不硬塞东西） */
  yield?: PursuitYield;
}

export interface SeedPursuitInput {
  name: string;
  /** 身份/职业（"铁匠""药铺掌柜""镖师"） */
  role?: string;
  title?: string;
  background?: string;
  /** 人物卡上的关系 */
  relations?: Array<{ name: string; relation: string; level?: number }>;
  /** 他此刻所在地 */
  place?: string;
  round: number;
}

/**
 * 行当表：只认**卡上已经写了的字**。
 * 每行给"他在办什么 + 一共几拍 + 办成什么"。
 */
const CRAFTS: Array<{
  re: RegExp;
  what: string;
  of: number;
  yield: PursuitYield;
}> = [
  {
    re: /铁匠|锻|铸|匠人|打铁/,
    what: "把炉上那件东西打完",
    of: 4,
    yield: { name: "一把新打的短刀", category: "equipment", note: "他的手艺，刃口开得比别家薄" },
  },
  {
    re: /药|医|郎中|大夫|药师/,
    what: "把欠着的那副药配齐",
    of: 4,
    yield: { name: "配好的药", category: "consumable", note: "纸包上写着三味，第三味他没写全" },
  },
  {
    re: /掌柜|商人|贩|账房|东家/,
    what: "盘这个月的账",
    of: 3,
    yield: { name: "一小笔现钱", category: "currency", note: "串钱的绳子是新的" },
  },
  {
    re: /镖|捕|差役|刀客|剑|武|护院/,
    what: "查一桩压着的旧案",
    of: 5,
    yield: { name: "半张残页", category: "quest", note: "撕口很齐，像是被人故意留下的" },
  },
  {
    re: /猎|渔|樵|采药/,
    what: "进山收一趟",
    of: 3,
    yield: { name: "晒干的兽筋", category: "quest", note: "还带着山里的土腥气" },
  },
];

function clean(v: unknown, max = 40): string {
  return String(v ?? "").trim().slice(0, max);
}

function hashInt(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * 他这一阵在办什么。
 *
 * 顺序：先看行当（他靠什么吃饭，事就从那儿来），再看仇怨（有账要算的人会去摸底）。
 * 两样都没有 → 返回 null。**他不办什么，是正常的**，不许为了"有内容"给他编事。
 */
export function seedPursuit(input: SeedPursuitInput): Pursuit | null {
  const name = clean(input.name);
  if (!name) return null;

  const identity = `${input.role || ""} ${input.title || ""} ${input.background || ""}`;
  for (const c of CRAFTS) {
    if (!c.re.test(identity)) continue;
    return {
      what: c.what,
      step: 1,
      of: c.of,
      since: Math.max(1, Math.floor(input.round || 1)),
      ...(input.place ? { place: clean(input.place) } : {}),
      yield: c.yield,
    };
  }

  // 有账要算的人：他去摸对方的底（不产东西——他要的不是东西）
  const enemy = (input.relations || []).find(
    (r) => /仇|敌|不共戴天/.test(r.relation || "") || (typeof r.level === "number" && r.level <= -30)
  );
  if (enemy?.name && clean(enemy.name) !== name) {
    return {
      what: `摸清${clean(enemy.name, 12)}的底`,
      step: 1,
      of: 3,
      since: Math.max(1, Math.floor(input.round || 1)),
      // 冲谁办的：办成时落一条只有他自己知道的世界事实
      target: clean(enemy.name, 20),
      ...(input.place ? { place: clean(input.place) } : {}),
    };
  }

  return null;
}

export interface AdvanceResult {
  /** 推进后的状态；null = 这件事办完了（或本来就没有） */
  pursuit: Pursuit | null;
  done: boolean;
  /** 面板/角色卡上那一行（他最近在做什么） */
  line: string;
  /** 办成了落到手上的东西（调用方负责写进 items，owner = 他） */
  yield?: PursuitYield;
  /** 从"在办"变成"办完"的那一刻才 true（调用方据此写一条世界事实） */
  justFinished: boolean;
}

/**
 * 推进一格。**纯函数、确定、零模型**。
 *
 * `of` 是总拍数：step 从 1 起，每推进一次 +1，`step >= of` 即办完。
 * 所以 of=4 表示"还要三拍"。写这么直白是因为"几拍"是最容易算错的地方。
 */
export function advancePursuit(pursuit: Pursuit | null | undefined, round: number): AdvanceResult {
  if (!pursuit || !pursuit.what) {
    return { pursuit: null, done: false, line: "", justFinished: false };
  }
  const of = Math.max(2, Math.floor(pursuit.of || 2));
  const step = Math.min(of, Math.max(1, Math.floor(pursuit.step || 1)) + 1);
  const where = pursuit.place ? `在${pursuit.place}` : "";

  if (step >= of) {
    return {
      pursuit: null,
      done: true,
      justFinished: true,
      line: `${pursuit.what}——这件事办完了。`,
      ...(pursuit.yield ? { yield: pursuit.yield } : {}),
    };
  }
  return {
    pursuit: { ...pursuit, step },
    done: false,
    justFinished: false,
    line: `${where}${pursuit.what}，办到第 ${step} 步（共 ${of}）。`,
  };
}

/** 面板一行：他手上现在是什么状况。 */
export function describePursuit(pursuit: Pursuit | null | undefined): string {
  if (!pursuit) return "";
  const where = pursuit.place ? `在${pursuit.place}` : "";
  const pct = Math.round((Math.min(pursuit.step, pursuit.of) / Math.max(1, pursuit.of)) * 100);
  return `${where}${pursuit.what}（${pursuit.step}/${pursuit.of}，约 ${pct}%）`;
}

/**
 * 把它变成背包里的一条。
 *
 * `owner` 必须是**他**，不是玩家——这是"每个 NPC 都有物品栏"的落点。
 * 走的是同一个 `GameItem` 形状，同一个 owner 过滤，UI 不用改就能显示。
 */
export function pursuitItem(pursuit: Pursuit, round: number): GameItem | null {
  const y = pursuit.yield;
  if (!y || !y.name) return null;
  return {
    name: clean(y.name, 30),
    quantity: 1,
    category: y.category,
    source: y.note ? `${y.note}（第${round}轮他自己弄来的）` : `第${round}轮他自己弄来的`,
    acquiredRound: Math.max(1, Math.floor(round || 1)),
    /**
     * 从别人手上拿来的东西是**藏着的**（2026-11-27 用户定）：
     * 明面上能看见的是他打的那把刀；偷来的、抢来的，别人翻他背包看不见，
     * 要探查、或者有人点破，才知道他怀里有这么一件。
     */
    ...(y.from ? { hidden: true } : {}),
  };
}

/** 读档容错：形状不对的丢弃，不猜。 */
export function normalizePursuit(raw: unknown): Pursuit | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const what = clean(o.what, 40);
  if (!what) return null;
  const of = Math.max(2, Math.min(12, Math.floor(Number(o.of) || 2)));
  const step = Math.max(1, Math.min(of, Math.floor(Number(o.step) || 1)));
  const y = o.yield && typeof o.yield === "object" ? (o.yield as Record<string, unknown>) : null;
  const cat = String(y?.category || "");
  const yieldOk: PursuitYield | undefined =
    y && clean(y.name, 30) && (cat === "equipment" || cat === "quest" || cat === "consumable" || cat === "currency")
      ? {
          name: clean(y.name, 30),
          category: cat as PursuitCategory,
          ...(clean(y.note, 60) ? { note: clean(y.note, 60) } : {}),
          ...(clean(y.from, 20) ? { from: clean(y.from, 20) } : {}),
        }
      : undefined;
  return {
    what,
    step,
    of,
    since: Math.max(1, Math.floor(Number(o.since) || 1)),
    ...(clean(o.place, 20) ? { place: clean(o.place, 20) } : {}),
    ...(clean(o.target, 20) ? { target: clean(o.target, 20) } : {}),
    ...(yieldOk ? { yield: yieldOk } : {}),
  };
}

/** 名字里有没有这些字：用来判断"这个人值不值得给他一条线"（泛称不建线）。 */
export function hasOwnLife(name: string): boolean {
  const n = clean(name, 20);
  if (n.length < 2) return false;
  return !/^(他|她|那人|此人|有人|众人|旁人|一名|一个|老者|少年|少女|汉子|妇人|店小二|小二|掌柜的)$/.test(n);
}

// ── 世界开关（2026-11-27 用户当场定）─────────────────────────────────────

/**
 * 用户原话：「主动是可以自己给任何 npc 的，**可以设置全开，只要是角色卡**」。
 *
 * 所以这不是"给某几个人开权限"，是**整个世界的一个开关**：
 *   - `allLive` 关：只有卡上 `live === true` 的人动（默认，省 token）；
 *   - `allLive` 开：**所有角色卡上的人都过日子**——零模型每轮推进，够格的人写章。
 *
 * `chaptersPerRound` 是**物理上限**（一次请求能跑几次生成），不是内容上限：
 * 它决定"这一拍镜头给几个人"，不决定"有几个人在过日子"。
 */
export interface WorldSettings {
  allLive: boolean;
  chaptersPerRound: number;
  /**
   * 章名风格（2026-11-29 用户：「每章自动给章名（可自定义选择风格）」）。
   * 只影响收尾时让模型起的那三个候选叫什么，不影响正文怎么写。
   *   classic 古典回目 / plain 白描 / suspense 悬念 / off 不起名（留「第N章」）
   */
  chapterTitleStyle: ChapterTitleStyle;
  /**
   * 线的走法（2026-11-29 用户：「在工作台，可选择倾向」）：
   *   weave 多线交汇 / slow 慢节奏 / core 核心主线。
   * 只决定引擎开新线的门槛，不决定正文怎么写。
   */
  lineStyle: SagaLineStyle;
  /**
   * 语义抽取（2026-11-30）：每轮读完正文，抽出「世界因此变了什么」。
   *
   * 开着才有「他灭了 A 城 → A 城在世界数据里真的成了废墟」。
   * 代价是每轮多一次小模型调用（约正文的三成 token），所以给一个能关的开关；
   * 但**默认开**——和 allLive 同一条逻辑：省 token 是玩家主动关的路径，不是默认阉割。
   */
  semanticExtract: boolean;
  /**
   * 物品词条（2026-11-30）：拿到一件**有分量的具名物品**时，让 LLM 判一次
   * 「值不值得建词条 + 长什么样 + 要不要画图」，然后写进世界卡的物品板块。
   *
   * 关掉不影响背包：捡到的东西照样入账，只是不生成世界卡词条。
   * 默认开——用户要的是「关键物品 LLM 自行预设」；不想要的人自己关。
   */
  itemCards: boolean;
}

export type ChapterTitleStyle = "classic" | "plain" | "suspense" | "off";

export const CHAPTER_TITLE_STYLES: ChapterTitleStyle[] = ["classic", "plain", "suspense", "off"];

const LINE_STYLES: SagaLineStyle[] = ["weave", "slow", "core"];

export const DEFAULT_WORLD_SETTINGS: WorldSettings = {
  // 默认就全开：用户要的是"活生生的世界"，省 token 是**他主动关**才有的路径，
  // 不是默认把人都关掉再让他一个个点开。
  allLive: true,
  chaptersPerRound: 3,
  chapterTitleStyle: "classic",
  // 默认核心主线：先把故事讲清楚；多线交汇是玩家主动选的口味，不是默认塞给他的。
  lineStyle: "core",
  semanticExtract: true,
  itemCards: true,
};

export function normalizeWorldSettings(raw: unknown): WorldSettings {
  // 从没设置过（老存档）→ 用默认值，不是"关"：默认全开
  if (!raw || typeof raw !== "object") return { ...DEFAULT_WORLD_SETTINGS };
  const o = raw as Record<string, unknown>;
  const n = Math.floor(Number(o.chaptersPerRound));
  const style = typeof o.chapterTitleStyle === "string" ? o.chapterTitleStyle : "";
  const lineStyle = typeof o.lineStyle === "string" ? o.lineStyle : "";
  return {
    allLive: typeof o.allLive === "boolean" ? o.allLive : DEFAULT_WORLD_SETTINGS.allLive,
    chaptersPerRound: Number.isFinite(n) ? Math.min(8, Math.max(0, n)) : DEFAULT_WORLD_SETTINGS.chaptersPerRound,
    chapterTitleStyle: (CHAPTER_TITLE_STYLES as string[]).includes(style)
      ? (style as ChapterTitleStyle)
      : DEFAULT_WORLD_SETTINGS.chapterTitleStyle,
    lineStyle: (LINE_STYLES as string[]).includes(lineStyle)
      ? (lineStyle as SagaLineStyle)
      : DEFAULT_WORLD_SETTINGS.lineStyle,
    semanticExtract:
      typeof o.semanticExtract === "boolean"
        ? o.semanticExtract
        : DEFAULT_WORLD_SETTINGS.semanticExtract,
    itemCards:
      typeof o.itemCards === "boolean" ? o.itemCards : DEFAULT_WORLD_SETTINGS.itemCards,
  };
}

/**
 * 这个人这一拍要不要动。
 *
 * 判据只有两条：他是角色卡上的一个人（不是泛称）、他没死。
 * **不看他有没有 `live` 开关**——那是个体的省 token 开关，不是"他算不算人"的门槛。
 * 全开时，所有人都在过日子；关着时，只有自己开了 live 的人动。
 */
export function shouldLive(input: {
  name: string;
  sheet: unknown;
  settings: WorldSettings;
  playerName?: string;
}): boolean {
  const name = clean(input.name, 20);
  if (!name || name === (input.playerName || "")) return false;
  if (!hasOwnLife(name)) return false;
  const sheet = (input.sheet && typeof input.sheet === "object" ? input.sheet : null) as Record<string, unknown> | null;
  if (!sheet || sheet.dead === true) return false;
  return input.settings.allLive ? true : sheet.live === true;
}
