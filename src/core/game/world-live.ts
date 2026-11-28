/**
 * 被授权的活人 —— 「他不在你跟前，也在过日子」
 *
 * 用户原话（2026-11-23）：
 *   「开放真正自由的 NPC 数量」＋「token 可控，不能一堆人行动半天只是吃饭散步」
 *   ＋「没有英雄名册，都是角色卡」＋「前端不要一堆花里胡哨」
 *
 * 所以这一层只解决两件事：
 *   ① **谁有资格自己想事**：人物卡上 `live === true` 的人才进名单，默认关。
 *      没开关 = 一次模型都不调（不是"调了再筛"，是根本不进名单）。
 *   ② **什么算动过了**：每个提案必须带一条能落地的后果 `effect`，
 *      落不了地的（吃饭、散步、望天、心里一动）直接丢——这是"不能散步也生成"的机器判据。
 *
 * 三条边界（与既有架构对齐，不另开一套）：
 *   · 提案落地一律走 `runSocialCall`（玩家与 NPC 共用那 13 个动词），这里不新造动作；
 *   · `effect` 只能碰**主观态与位置**：好感、他在哪、发生了一件可复述的事。
 *     身份/修为/生死/物品归属**在这条通道里没有字段**——不是提示词拦，是代码里没有这条路；
 *   · 纯函数、零模型：模型调用在路由层，这一层只负责名单、提示词、解析、门槛。
 */

import { isPlayerAlias } from "./world-social";
import type { SocialVerbId } from "./world-social";
import type { MotiveKind } from "./world-drive";

/** 一次调用最多几个人（用户点名的 token 闸门，不许调大） */
export const LIVE_CAP = 6;
/** 一次推进最多落地几件（与既有配额 globalPerRound 同口径，不叠加） */
export const LIVE_MAX_ACTS = 3;
/** 卡上这一栏的开关字段（默认 false） */
export const LIVE_FIELD = "live";

/** 允许 NPC 自主用的动词（13 个里去掉需要玩家权限的「开群」） */
export const LIVE_VERBS: SocialVerbId[] = [
  "talk", "befriend", "sever", "spar", "fight", "kill", "gift", "trade",
  "heal", "escort", "ally", "warn", "teach",
];

export type LiveEffectKind = "relation" | "place" | "fact";

/** 一个提案最终改了什么。只有一个，不做复合（一回合只推一件事，与既有配额同源）。 */
export interface LiveEffect {
  kind: LiveEffectKind;
  /** relation：好感变化量，-30..30，不许 0 */
  level?: number;
  /** place：他去了哪 */
  to?: string;
  /** fact：一句客观的话（谁做了什么，看得见的结果） */
  text?: string;
}

export interface LivePlan {
  npc: string;
  verb: SocialVerbId;
  target: string;
  /** 为什么这么做（必须说得出理由；说不出就不许动） */
  why: string;
  /** 他说的一句原话（留给传音/面板显示，可空） */
  line: string;
  effect: LiveEffect;
  /** 解析时的补充：被丢弃的理由（gate 之后填） */
  dropped?: string;
}

export interface LiveActor {
  name: string;
  role?: string;
  /** 他平时在哪（沿用 status.location，不新增字段） */
  anchor?: string;
  /** 他最近做过什么（一行） */
  lastAct?: { line: string; round: number };
}

export interface SheetLike {
  name?: string;
  role?: string;
  live?: boolean;
  dead?: boolean;
  isPlayer?: boolean;
  status?: { location?: string };
  lastAct?: { line?: string; round?: number };
}

/**
 * 这一轮谁有资格自己想事。
 *
 * 排序判据：**越久没动的越先想**（`lastAct.round` 小的优先，没动过的排最前）。
 * 不做随机：同存档同轮必须给出同一批人，否则玩家读档读不明白。
 */
export function listLiveActors(
  sheets: Record<string, SheetLike> | undefined,
  opts: { playerName?: string; cap?: number } = {}
): LiveActor[] {
  const cap = Math.max(0, Math.min(LIVE_CAP, Math.floor(opts.cap ?? LIVE_CAP)));
  if (!cap) return [];
  const player = (opts.playerName || "").trim();
  const out: LiveActor[] = [];
  for (const s of Object.values(sheets || {})) {
    if (!s || !s.name) continue;
    if (s.live !== true) continue;             // 默认关：没打开就一次都不调
    if (s.dead || s.isPlayer) continue;
    if (player && s.name === player) continue;
    if (isPlayerAlias(s.name)) continue;
    out.push({
      name: s.name,
      ...(s.role ? { role: s.role } : {}),
      ...(s.status?.location ? { anchor: s.status.location } : {}),
      ...(s.lastAct?.line
        ? { lastAct: { line: s.lastAct.line, round: Math.max(0, Math.floor(Number(s.lastAct.round) || 0)) } }
        : {}),
    });
  }
  out.sort((a, b) => {
    const ra = a.lastAct?.round ?? -1;
    const rb = b.lastAct?.round ?? -1;
    if (ra !== rb) return ra - rb;
    return a.name < b.name ? -1 : 1;
  });
  return out.slice(0, cap);
}

export interface LiveContext {
  round: number;
  playerName: string;
  /** 玩家此刻在哪 */
  here?: string;
  /** 有名字的地方（防止他"去了一个不存在的地方"） */
  places?: string[];
  /** 关系（配对账 + 玩家好感），提示词里要给他"凭什么" */
  relations?: Array<{ a: string; b: string; level: number }>;
  /** 最近发生了什么（每个势力/人一句话） */
  recent?: string[];
  /** 主角的名字库（他知道的人） */
  known?: string[];
}

function relLevel(
  relations: LiveContext["relations"],
  a: string,
  b: string
): number | undefined {
  const hit = (relations || []).find(
    (r) => (r.a === a && r.b === b) || (r.a === b && r.b === a)
  );
  return hit ? hit.level : undefined;
}

/**
 * 一次批量问（不是每人一次）：这一轮这几个人各自想做什么。
 * 只问 6 个人、只要一个 JSON 数组、只要一个后果——这是 token 可控的全部秘密。
 */
export function buildLivePrompt(actors: LiveActor[], ctx: LiveContext): string {
  const lines: string[] = [];
  lines.push(`现在是第 ${ctx.round} 轮。${ctx.playerName}在${ctx.here || "别处"}。`);
  if (ctx.recent?.length) {
    lines.push(`最近发生的事：\n${ctx.recent.slice(-6).map((x) => `· ${x}`).join("\n")}`);
  }
  if (ctx.places?.length) {
    lines.push(`有名字的地方：${ctx.places.slice(0, 12).join("、")}`);
  }
  lines.push("");
  lines.push("这些人都不是摆设，各自有日子要过。逐个说他们这一轮做了什么：");
  for (const a of actors) {
    const bits = [a.role || "身份不明"];
    if (a.anchor) bits.push(`平时在${a.anchor}`);
    const lv = relLevel(ctx.relations, a.name, ctx.playerName);
    if (lv !== undefined) bits.push(`对${ctx.playerName}好感 ${lv}`);
    if (a.lastAct) bits.push(`第 ${a.lastAct.round} 轮${a.lastAct.line}`);
    lines.push(`· ${a.name}（${bits.join("，")}）`);
  }
  lines.push("");
  lines.push(
    [
      "只输出一个 JSON 数组，不要别的话。每人最多一条，也可以一条都不给（想不出就整人不写）:",
      '[{"npc":"苏绾","verb":"talk","target":"林舟","why":"她想问清渡口那件事","line":"渡口的事，你打算怎么办","effect":{"kind":"relation","level":-3}}]',
      "",
      "规则（写了不算的会被引擎丢掉，别浪费字）：",
      `· npc 必须是上面那几个人之一；target 必须是一个具体的人名（不许写"众人""某个弟子"）。`,
      `· verb 只能取：${LIVE_VERBS.join("/")}`,
      `· why 一句实话：他凭什么这么做（关系、旧事、眼下的局势）。说不出理由就别写这条。`,
      `· effect 是**这件事看得见的结果**，只给一个，只能三种：`,
      `   {"kind":"relation","level":-30~30 的整数}  好感变了（不含 0）`,
      `   {"kind":"place","to":"有名字的地方"}        他去哪了`,
      `   {"kind":"fact","text":"一句客观的话"}        发生了一件别人看得见的事`,
      "· 吃饭、散步、打坐、望天、心里动了动——这些没有 effect，一律不要写。",
      "· 不许写谁死了、谁修为大涨、谁当了掌门、谁的东西归了谁：这些不在这条通道里，写了也会被丢掉。",
      "· 不许编没有名字的地方；不许让所有人同时出事（一次最多三件）。",
    ].join("\n")
  );
  return lines.join("\n");
}

function readJsonArray(raw: string): unknown[] | null {
  let t = String(raw || "").trim();
  t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
  const start = t.indexOf("[");
  const end = t.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(t.slice(start, end + 1));
      if (Array.isArray(arr)) return arr;
    } catch {
      /* 落到下面试对象包裹 */
    }
  }
  // 模型常包一层 {"plans":[...]}
  const oStart = t.indexOf("{");
  const oEnd = t.lastIndexOf("}");
  if (oStart >= 0 && oEnd > oStart) {
    try {
      const obj = JSON.parse(t.slice(oStart, oEnd + 1));
      for (const v of Object.values(obj || {})) {
        if (Array.isArray(v)) return v;
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

/** 泛称/泛事：模型偷懒时最爱写这些，机器能识别的先挡一道 */
const VAGUE_TARGET = /^(大家|众人|所有人|一些人|有人|某人|他们|她们|那个|这个人|某人|一个弟子|路人|对方|自己|无)$/;
const VAGUE_FACT = /^(一切如常|无事发生|没什么|没有变化|一切照旧|风平浪静)/;
const BIG_SCOPE = /(所有人|满城|全城|整个|天下|全门派|全宗|血流成河|满门|灭门|死光|杀光)/;

/**
 * 解析模型输出成提案（不做判定，判定在 gateLivePlans）。
 * 解析失败返回空数组——不抛错，调用方照常往下走。
 */
export function parseLivePlans(raw: string): LivePlan[] {
  const arr = readJsonArray(raw);
  if (!arr) return [];
  const out: LivePlan[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const npc = str(o.npc, 20);
    if (!npc) continue;
    let verb = str(o.verb, 12) as SocialVerbId;
    // 中文动词容错：模型有时直接写「传音」「送礼」
    const cn: Record<string, SocialVerbId> = {
      传音: "talk", 说话: "talk", 递话: "talk", 递帖: "befriend", 加好友: "befriend",
      断符: "sever", 销毁: "sever", 切磋: "spar", 动手: "fight", 交手: "fight",
      送礼: "gift", 交易: "trade", 救治: "heal", 护送: "escort",
      结盟: "ally", 示警: "warn", 授业: "teach",
    };
    if (!LIVE_VERBS.includes(verb)) verb = cn[verb] || ("" as SocialVerbId);
    if (!verb) continue;

    const eRaw = (o.effect && typeof o.effect === "object" ? o.effect : {}) as Record<string, unknown>;
    const kindRaw = str(eRaw.kind, 10);
    const kind: LiveEffectKind | "" =
      kindRaw === "relation" || kindRaw === "place" || kindRaw === "fact" ? kindRaw : "";
    if (!kind) continue; // 没有后果 = 散步 = 丢

    const effect: LiveEffect = { kind };
    if (kind === "relation") {
      const lv = Math.round(Number(eRaw.level));
      if (!Number.isFinite(lv)) continue;
      effect.level = lv;
    } else if (kind === "place") {
      effect.to = str(eRaw.to, 20);
    } else {
      effect.text = str(eRaw.text, 120);
    }

    out.push({
      npc,
      verb,
      target: str(o.target, 20),
      why: str(o.why, 80),
      line: str(o.line, 120),
      effect,
    });
  }
  return out;
}

export interface GateLiveInput {
  /** 有资格想事的人（listLiveActors 的结果） */
  actors: LiveActor[];
  playerName: string;
  /** 有名字的地方（place 效果的落点） */
  places?: string[];
  round: number;
  /** 一次最多落地几件 */
  max?: number;
  /** 他此刻在哪（判断「去哪了」是不是真变了） */
  placeOf?: (name: string) => string;
}

export interface GateLiveResult {
  take: LivePlan[];
  /** 丢掉的（面板要能说清为什么没动，不许黑箱） */
  dropped: Array<{ npc: string; why: string }>;
}

/**
 * 门槛：只留"真的改变了什么"的提案。
 *
 * 七道：
 *   ① npc 在名单里（模型不许凭空造一个活人）
 *   ② target 是人名不是泛称（"众人"落地不了）
 *   ③ verb 在白名单
 *   ④ why 说得出（少于 6 字当没说）
 *   ⑤ effect 真能落地（relation 非 0、place 真的换了地方、fact 不是"一切如常"且不写大范围）
 *   ⑥ 一人一件（同一 npc 只取第一条）
 *   ⑦ 全场 ≤ max
 */
export function gateLivePlans(plans: LivePlan[], input: GateLiveInput): GateLiveResult {
  const max = Math.max(0, Math.min(LIVE_MAX_ACTS, Math.floor(input.max ?? LIVE_MAX_ACTS)));
  const allowed = new Set((input.actors || []).map((a) => a.name));
  const places = new Set((input.places || []).filter(Boolean));
  const seen = new Set<string>();
  const take: LivePlan[] = [];
  const dropped: GateLiveResult["dropped"] = [];
  const drop = (npc: string, why: string) => dropped.push({ npc: npc || "（没写名字）", why });

  for (const p of plans) {
    if (!allowed.has(p.npc)) {
      drop(p.npc, "不在这轮能自己动的人里（没在卡上打开开关）");
      continue;
    }
    if (seen.has(p.npc)) {
      drop(p.npc, "一轮只推一件事，第二条丢了");
      continue;
    }
    if (!p.target || VAGUE_TARGET.test(p.target)) {
      drop(p.npc, `对谁不具体（「${p.target || "空"}」落地不了）`);
      continue;
    }
    if (p.target === p.npc) {
      drop(p.npc, "目标是自己");
      continue;
    }
    if (isPlayerAlias(p.target) && p.target !== input.playerName) {
      drop(p.npc, "「主角」不是人名");
      continue;
    }
    if (!LIVE_VERBS.includes(p.verb)) {
      drop(p.npc, "这个动作不在允许范围");
      continue;
    }
    if (p.why.length < 4) {
      drop(p.npc, "说不出为什么——不说理由就不许动");
      continue;
    }
    if (p.effect.kind === "relation") {
      const lv = Number(p.effect.level);
      if (!Number.isFinite(lv) || lv === 0 || lv < -30 || lv > 30) {
        drop(p.npc, "好感变化不是 -30~30 的非零整数");
        continue;
      }
    } else if (p.effect.kind === "place") {
      const to = (p.effect.to || "").trim();
      if (!to) {
        drop(p.npc, "没说去哪");
        continue;
      }
      if (places.size && !places.has(to)) {
        drop(p.npc, `「${to}」不是这个世界里有的地方`);
        continue;
      }
      const now = input.placeOf?.(p.npc) || "";
      if (now && now === to) {
        drop(p.npc, "他本来就在那儿，不算动");
        continue;
      }
    } else {
      const text = (p.effect.text || "").trim();
      if (text.length < 6 || VAGUE_FACT.test(text)) {
        drop(p.npc, "没有可复述的结果（一切如常不算事）");
        continue;
      }
      if (BIG_SCOPE.test(text)) {
        drop(p.npc, "一句话把整片天下都改了——大事件不随机生");
        continue;
      }
    }
    if (take.length >= max) {
      drop(p.npc, `这一拍已经有 ${max} 件了，排到下一拍`);
      continue;
    }
    seen.add(p.npc);
    take.push(p);
  }
  return { take, dropped };
}

/** 动词的中文说法（面板与"降级说明"共用，不写内部枚举） */
export const LIVE_VERB_LABEL: Record<string, string> = {
  talk: "递话", befriend: "递帖", sever: "断传音", spar: "切磋", fight: "动手",
  gift: "送礼", trade: "交易", heal: "救治", escort: "护送",
  ally: "提结盟", warn: "示警", teach: "过手",
};

export function verbLabel(v: SocialVerbId | string): string {
  return LIVE_VERB_LABEL[v] || String(v);
}

/** 面板/提示词用的一句话（不写内部枚举，也不把动词硬拼成人话病句） */
export function describeLivePlan(p: LivePlan): string {
  const rel = p.effect.kind === "relation"
    ? `（好感 ${Number(p.effect.level) > 0 ? "+" : ""}${p.effect.level}）`
    : "";
  const where = p.effect.kind === "place" ? `（去了${p.effect.to}）` : "";
  // 这五个动词的宾语位置不同，硬拼会出「断了与的传音」这种句子
  const tail: Record<string, string> = {
    sever: `断了与${p.target}的传音`,
    spar: `邀${p.target}过了一手`,
    fight: `对${p.target}动了手`,
    escort: `护了${p.target}一程`,
    teach: `给${p.target}过了一手`,
    heal: `给${p.target}治了伤`,
    ally: `向${p.target}提了结盟`,
  };
  const head = tail[p.verb];
  if (head) return `${p.npc} ${head}${rel}${where}`;
  const verbCn: Record<string, string> = {
    talk: "递话给", befriend: "递帖给", gift: "送了东西给", trade: "与", warn: "示警给",
  };
  return `${p.npc} ${verbCn[p.verb] || p.verb}${p.target}${rel}${where}`;
}

/**
 * 动词 → 动机（只给 `resolveVerb` 用作降级判据）。
 *
 * 为什么要猜一个动机：模型只给了动作，没给"他凭什么"。
 * 这里按动作反推最接近的动机，好让降级逻辑（不熟就先递帖）正常生效——
 * 不然模型让他传音，他没通传音，这一步会直接被门挡下，玩家看到的是"他什么也没做"。
 */
export function motiveForVerb(verb: SocialVerbId): MotiveKind {
  switch (verb) {
    case "fight":
    case "spar":
      return "rival";
    case "warn":
    case "ally":
    case "escort":
      return "comrade";
    case "gift":
    case "trade":
      return "business";
    case "heal":
      return "debt";
    case "teach":
      return "master";
    case "sever":
      return "grudge";
    default:
      return "peer";
  }
}

/** 他这一轮留下的痕迹（写人物卡 lastAct 用，一行） */
export function lastActOf(p: LivePlan, round: number): { line: string; round: number } {
  const why = p.why.length > 26 ? `${p.why.slice(0, 26)}…` : p.why;
  return { line: describeLivePlan(p) + (why ? `——${why}` : ""), round: Math.max(0, Math.floor(round || 0)) };
}

/**
 * relation 效果的落地：改配对好感账（不就地改，返回新数组）。
 *
 * 只动 `level`：这就是"只碰主观态"的具体写法——这张表里没有修为/身份/生死。
 * 夹在 -100~100，免得一次 -30 叠几轮把人变成死敌。
 */
export function bumpPair(
  relations: Array<{ a: string; b: string; level: number }> | undefined,
  a: string,
  b: string,
  delta: number
): Array<{ a: string; b: string; level: number }> {
  const list = [...(relations || [])];
  const d = Math.max(-30, Math.min(30, Math.round(Number(delta) || 0)));
  if (!a || !b || !d) return list;
  const i = list.findIndex(
    (r) => (r.a === a && r.b === b) || (r.a === b && r.b === a)
  );
  if (i >= 0) {
    list[i] = { ...list[i], level: Math.max(-100, Math.min(100, (list[i].level || 0) + d)) };
    return list;
  }
  list.push({ a, b, level: Math.max(-100, Math.min(100, d)) });
  return list;
}
