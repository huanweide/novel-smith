/**
 * 聊天的「尾巴记录」—— 说完话之后那一段机器读的增量（P1，2026-11-23）
 *
 * 用户原话：「聊天是一定权重，聊出来的东西可以生效，心情变化」
 *          「不能凭空，有逻辑，比如我说你是神，他信了他也不是神」
 *
 * 做法：同一次调用，台词写完另起一段输出
 *
 *   <<DELTA>>{"mood":"烦躁","toward":-3,"promise":{"what":"三日后渡口见","dueRound":15}}
 *
 * 前端一个字都看不到（`createDeltaStripper` 在流式里就把尾巴切掉）。
 *
 * 三条铁律：
 *   ① **白名单**：只认 mood / toward / promise / share / mention。
 *      模型想写 `status:"神"`、`power:999`？schema 里没有这个键 → 进 `rejected`，世界不变。
 *      这就是"我说你是神，他也不神"的技术保证——不是提示词拦住了它，是**这条路不存在**。
 *   ② **假分量一律丢**：说不出来要改什么、兑现不了、观测不到的（"他觉得你很特别"）
 *      全部进 `rejected` 并写明理由。宁可少一条，不许面板上写着"他记住了"而世界没变。
 *   ③ **抽取失败不许影响聊天**：解析不出来就当作没有增量，台词照常落库。
 *
 * 纯函数：不调模型、不读写库，可单测。
 */

import { appendEvent, normalizeNpcEvents, type NpcEvent } from "./world-memory";
import { isPlayerAlias } from "./world-social";
import { isGenericName } from "./character-admission";
import {
  makePromise, normalizePromises, MAX_PROMISES, PROMISE_DEFAULT_ROUNDS, type ChatPromise,
} from "./world-promise";
import { normalizeHeard, noteMention, type HeardEntry } from "./world-heard";
import { isItemCandidate } from "./item-cards";
import type { GameItem } from "./types";
import { makeOffer, normalizeOffers, MAX_OFFERS, type PendingOffer } from "./world-offer";
import { noteRumor, normalizeRumors, type ItemRumor, type RumorCredence } from "./world-rumor";

export const DELTA_MARKER = "<<DELTA>>";

/**
 * 标记的几种写法都要认（真机踩过：模型写成 `<< DELTA >>` 或 `【DELTA】`，
 * 只认一种就会静默"没有增量"，而玩家看不出区别——最难查的一类失效）。
 */
const MARKER_RE = /<<\s*DELTA\s*>>|<DELTA>|【\s*DELTA\s*】/i;

/**
 * 找标记的位置。
 *
 * 为什么不用 `RE.exec` 直接取：`<DELTA>` 是 `<<DELTA>` 的后缀。
 * 流式到达 `...<<DELTA>`（还差最后一个 `>`）时，正则会在第 1 个 `<` 处命中 `<DELTA>`，
 * 于是那个多出来的 `<` 被当成台词吐出去（真机测试抓到的期望值差异）。
 * 所以：命中 `<DELTA>` 且前一个字符也是 `<` 时，判定"还没写完"，继续等。
 */
function findMarker(s: string): { index: number; length: number } | null {
  const re = new RegExp(MARKER_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const compact = m[0].replace(/\s+/g, "").toUpperCase();
    if (compact === "<DELTA>" && s[m.index - 1] === "<") continue;
    return { index: m.index, length: m[0].length };
  }
  return null;
}

// ── 心情 ────────────────────────────────────────────────────────────────

export interface MoodState {
  name: string;
  mood: string;
  /** 这个心情从第几轮开始 */
  round: number;
  /** 怒气热度（0-10）：>=6 时衰减放宽到 8 轮，并触发意图伏笔 */
  heat?: number;
}

/** 心情过几轮自动淡掉（不淡就会"十轮前的气到现在还在"） */
export const MOOD_DECAY_ROUNDS = 3;
export const HEAT_DECAY_ROUNDS = 8;
const MAX_MOODS = 24;
const MAX_MOOD_ROUNDS = 30;

export function normalizeMoods(raw: unknown): MoodState[] {
  if (!Array.isArray(raw)) return [];
  const out: MoodState[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-MAX_MOODS * 2)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, any>;
    const name = String(o.name ?? "").trim().slice(0, 20);
    const mood = String(o.mood ?? "").trim().slice(0, 12);
    if (!name || !mood || seen.has(name)) continue;
    seen.add(name);
    const rawHeat = o.heat !== undefined ? Number(o.heat) : NaN;
    const heat = Number.isFinite(rawHeat) ? Math.max(0, Math.min(10, Math.trunc(rawHeat))) : undefined;
    out.push({
      name,
      mood,
      round: Math.max(0, Math.trunc(Number(o.round) || 0)),
      ...(heat !== undefined && heat > 0 ? { heat } : {}),
    });
  }
  return out.slice(-MAX_MOODS);
}

/** 写/覆盖某人的心情（同一人只留一条，旧的自然被替换） */
export function setMood(list: MoodState[] | undefined, input: { name: string; mood: string; round: number; heat?: number }): MoodState[] {
  const name = String(input.name || "").trim().slice(0, 20);
  const mood = String(input.mood || "").trim().slice(0, 12);
  if (!name || !mood) return list || [];
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const heat = typeof input.heat === "number" && Number.isFinite(input.heat)
    ? Math.max(0, Math.min(10, Math.trunc(input.heat)))
    : undefined;
  const rest = (list || []).filter((m) => m.name !== name && round - m.round <= MAX_MOOD_ROUNDS);
  return [...rest, { name, mood, round, ...(heat !== undefined && heat > 0 ? { heat } : {}) }].slice(-MAX_MOODS);
}

/**
 * 此刻的心情。过期（> `MOOD_DECAY_ROUNDS` 轮；heat>=6 时放宽到 `HEAT_DECAY_ROUNDS` 轮）就当没有。
 */
export function activeMood(list: MoodState[] | undefined, name: string, round: number, decay = MOOD_DECAY_ROUNDS): string {
  const n = String(name || "").trim();
  if (!n) return "";
  const hit = (list || []).find((m) => m.name === n);
  if (!hit) return "";
  const effectiveDecay = (hit.heat ?? 0) >= 6 ? Math.max(decay, HEAT_DECAY_ROUNDS) : decay;
  if (Math.max(0, Math.trunc(round) || 0) - hit.round > effectiveDecay) return "";
  return hit.mood;
}

/** 此刻的怒气值（0-10，过期归 0） */
export function activeHeat(list: MoodState[] | undefined, name: string, round: number, decay = MOOD_DECAY_ROUNDS): number {
  const n = String(name || "").trim();
  if (!n) return 0;
  const hit = (list || []).find((m) => m.name === n);
  if (!hit || !hit.heat) return 0;
  const effectiveDecay = hit.heat >= 6 ? Math.max(decay, HEAT_DECAY_ROUNDS) : decay;
  if (Math.max(0, Math.trunc(round) || 0) - hit.round > effectiveDecay) return 0;
  return hit.heat;
}

// ── 流式切尾巴 ───────────────────────────────────────────────────────────

/** 去掉末尾可能出现的半个标记（模型被截断时会出现 `<<DEL`） */
export function stripTrailingPartialMarker(text: string, marker = DELTA_MARKER): string {
  let out = String(text || "");
  const upper = out.toUpperCase();
  const m = marker.toUpperCase();
  for (let len = m.length - 1; len >= 3; len -= 1) {
    if (upper.endsWith(m.slice(0, len))) {
      out = out.slice(0, out.length - len);
      break;
    }
  }
  return out;
}

/**
 * 流式剥离器：吐给玩家的永远是「标记之前」的部分。
 *
 * 为什么不能用"整段生成完再切"：现在是一边说一边显示。模型写完台词紧接着写
 * `<<DELTA>>{...}`，若不拦，玩家会在气泡里看见一串 JSON 一闪而过。
 *
 * 做法：始终扣住末尾 `marker.length - 1` 个字符不发（可能是标记的前半截），
 * 只在确认不是标记时才吐出去。看到标记即"封口"，之后一律不吐。
 */
/**
 * 缓冲区末尾有多长是"可能正在成形的标记"——这段先扣住不发。
 *
 * 为什么需要它：逐字流式时，`<` 刚到、`<DELTA>` 还没到，若立刻吐出去，
 * 玩家气泡里就会先冒一个 `<`（真机测试抓到的期望值差异）。
 * 这里只扣正好是标记前缀的那几个字符，其余立刻吐——保住逐字手感。
 */
function partialMarkerStart(s: string): number {
  const forms = ["<<DELTA>>", "<DELTA>", "【DELTA】"];
  // 只看最后 14 个字符，从**最早**的可能起点开始试：
  // 取最后一个 "<" 会错（`<<` 有两个，取到第二个就漏掉第一个，气泡里冒出半个 "<"）
  const from = Math.max(0, s.length - 14);
  for (let i = from; i < s.length; i += 1) {
    const tail = s.slice(i);
    const compact = tail.replace(/\s+/g, "").toUpperCase();
    if (!compact) return tail.length;
    if (forms.some((f) => f.startsWith(compact))) return tail.length;
  }
  return 0;
}

export function createDeltaStripper(marker = DELTA_MARKER) {
  void marker;
  let buf = "";
  let sealed = false;
  return {
    push(chunk: string): string {
      if (sealed) return "";
      buf += String(chunk || "");
      const hit = findMarker(buf);
      if (hit) {
        const out = buf.slice(0, hit.index);
        buf = "";
        sealed = true;
        return out;
      }
      const hold = partialMarkerStart(buf);
      if (!hold) {
        const out = buf;
        buf = "";
        return out;
      }
      const out = buf.slice(0, buf.length - hold);
      buf = buf.slice(buf.length - hold);
      return out;
    },
    /** 收尾：把扣住的那点吐出来（没有标记就全是台词；有半个标记就丢掉） */
    flush(): string {
      if (sealed) return "";
      const hit = findMarker(buf);
      const out = hit ? buf.slice(0, hit.index) : stripTrailingPartialMarker(buf);
      buf = "";
      sealed = true;
      return out;
    },
    get sealed(): boolean {
      return sealed;
    },
  };
}

// ── 解析 ────────────────────────────────────────────────────────────────

export interface ParsedDelta {
  /** 给玩家看的台词（标记之前的部分，已修剪） */
  text: string;
  /** 模型给的原始对象（**未校验**；校验在 applyChatDelta） */
  delta: Record<string, unknown> | null;
  /** 尾巴原文（截断保留，便于查模型为什么不听话） */
  rawTail: string;
  error?: string;
}

function extractJson(tail: string): string | null {
  let t = String(tail || "").trim();
  // ```json ... ``` 这种围栏也认（模型很爱加）
  t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
  const start = t.indexOf("{");
  if (start < 0) return null;
  const end = t.lastIndexOf("}");
  if (end <= start) return null;
  return t.slice(start, end + 1);
}

/**
 * 修一遍"像 JSON 但不是 JSON"的东西（只在严格解析失败后试一次）。
 *
 * 真机最常遇到的三种：`"toward": +2`（JSON 不允许前置加号）、尾逗号、
 * 中文引号。不修的话整段增量作废，而模型"看起来照做了"——最难查。
 */
function repairJson(s: string): string {
  return s
    .replace(/:\s*\+(\d+(?:\.\d+)?)/g, ":$1")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, "$1");
}

/**
 * 把一段"应该是 JSON 的文本"解析成对象（容忍围栏、尾逗号、`+2`、中文引号）。
 * 尾巴解析与降级补抽取共用同一套容错：两处各写一套必然漂移。
 */
export function parseDeltaObject(raw: string): { delta: Record<string, unknown> | null; error?: string } {
  const json = extractJson(raw);
  if (!json) return { delta: null, error: "不是 JSON" };
  const parse = (s: string) => {
    const obj = JSON.parse(s);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not-object");
    return obj as Record<string, unknown>;
  };
  try {
    return { delta: parse(json) };
  } catch {
    try {
      return { delta: parse(repairJson(json)) };
    } catch {
      return { delta: null, error: "JSON 解析失败" };
    }
  }
}

/**
 * 拆一段模型输出成「台词 + 增量」。
 * 没有标记 = 纯台词（老提示词/模型没照做），不算错。
 */
export function parseChatDelta(reply: string): ParsedDelta {
  const raw = String(reply || "");
  const hit = findMarker(raw);
  if (!hit) {
    return { text: stripTrailingPartialMarker(raw).trim(), delta: null, rawTail: "" };
  }
  const text = raw.slice(0, hit.index).trim();
  const tail = raw.slice(hit.index + hit.length).trim();
  const parsed = parseDeltaObject(tail);
  return {
    text,
    delta: parsed.delta,
    rawTail: tail.slice(0, 400),
    ...(parsed.error ? { error: parsed.error } : {}),
  };
}

/**
 * 降级补抽取的提示词（模型不肯写尾巴时用一次）。
 *
 * 为什么值得多花这一次调用：真机实测，写长人设的中小模型有一半概率不吐
 * `<<DELTA>>`（它把台词当全部任务）。而"没吐出增量"和"这次说话没分量"
 * 在数据上分不清——不补的话，P1 等于随模型心情生效。
 *
 * 成本闸门（与 `00-计划.md` 的四道闸一致）：只在**尾巴缺失**时调，
 * 一次往来最多 2 次（群聊两个回话人），maxTokens 160，温度 0.2（要的是判断不是文采）。
 */
export function buildDeltaExtractPrompt(input: {
  speaker: string;
  viewer: string;
  round: number;
  place?: string;
  playerLine: string;
  replyLine: string;
  core?: { want?: string; fear?: string; toward?: string };
  promiseRound?: number;
}): { system: string; user: string } {
  const nextRound = Math.max(1, Math.trunc(input.promiseRound ?? input.round + 3));
  const core = [
    input.core?.want ? `他最想要的：${input.core.want}` : "",
    input.core?.fear ? `他最怕被提的：${input.core.fear}` : "",
    input.core?.toward ? `他对玩家的态度：${input.core.toward}` : "",
  ].filter(Boolean).join("；");
  return {
    system: [
      "你是对话分析器，只输出一个 JSON 对象，不要任何解释、不要代码围栏。",
      "字段只允许：mood（八个字内的情绪）、toward（整数 -10~10）、anger（0~10 怒气）、silent（true/false 冷暴力不回）、promise、resolve_promise、share、mention、confide、offer、rumor。",
      "mood 与 toward 必填；其余没有就省略。",
      "promise 形如 {\"what\":\"一句话\",\"dueRound\":轮次} 或 {\"what\":\"…\",\"place\":\"某地\"}；说不出可核验条件的不要给。",
      "share 形如 {\"line\":\"他讲的一件自己的事\",\"weight\":\"notable\"}。",
      "mention 形如 {\"name\":\"人名\",\"role\":\"一行身份\",\"desc\":\"一条具体的事\"}；泛称（店小二/老者）不要给。",
      "不要输出身份、修为、生死、物品归属之类字段——那些不在你的权限里。",
    ].join("\n"),
    user: [
      `第 ${input.round} 轮${input.place ? `，地点：${input.place}` : ""}。`,
      `说话的人：${input.speaker}${core ? `（${core}）` : ""}。对面：${input.viewer}。`,
      `玩家说：${input.playerLine.slice(0, 160)}`,
      `${input.speaker}回：${input.replyLine.slice(0, 200)}`,
      `如果这段对话里应下了事，dueRound 请给一个大于 ${input.round} 的轮次（不写就按第 ${nextRound} 轮算）。`,
      "只输出 JSON。",
    ].join("\n"),
  };
}

// ── 提示词 ──────────────────────────────────────────────────────────────

/**
 * 给聊天的尾部记录指令。
 *
 * 写法上的取舍：**给正例给得具体，给禁令给得具体**。
 * "请只输出重要的东西"是道德劝说，"changes 为空不要输出"是格式约束——
 * 后者才有用（这条来自 `00-计划.md` 的判断，本轮落实到聊天侧）。
 */
export function buildDeltaInstruction(): string {
  return [
    "【台词说完之后，必须另起一段写一行机器记录（玩家看不到这一段）】",
    '格式就这一行：<<DELTA>>{"mood":"…","toward":1}',
    "**mood 与 toward 每次都要写**（哪怕只是「如常」和 ±1）——这两个是引擎判断「这次说话有没有分量」的最小依据。",
    "promise / share / mention 三项，有就写，没有就省略。不要写空对象 {}。",
    "· mood：你此刻的情绪，八个字以内（烦躁 / 提防但有点指望 / 心里松了）",
    "· toward：这次说话之后，你对她的态度变化，整数 -10 到 10。闲聊 ±1~2，真动了心才给 ±5 以上",
    "· anger：0 到 10 的怒气值（被羞辱、彻底翻脸时给 6 以上；不生气就省）",
    "· silent：若你决定冷暴力不回这句话，直接输出 <<DELTA>>{\"mood\":\"冷漠\",\"toward\":-3,\"silent\":true}，前面不要写任何台词",
    "· confide：按你的人设和处境，如果你会把刚才的事告诉某位熟人/亲友/靠山就写 {\"name\":\"他爹\",\"what\":\"跟他说了这事\"}；独行不想说就省",
    "· offer：你想送出或讨要某件具体物品的意愿 {\"item\":\"青锋剑\",\"dir\":\"give\"或\"want\",\"note\":\"一句话\"}（仅记意图，不直接给）",
    "· rumor：你提到某件传闻中的宝物/奇物 {\"item\":\"玄铁令\",\"what\":\"一句话传闻\",\"credence\":\"high\"|\"mid\"|\"low\"}",
    "· promise：你答应她的事。what 一句话；必须带一个能核验的条件——dueRound（第几轮前）、place（在哪）、social（哪类事成了算兑现）",
    '· resolve_promise：若对话中因局势变化或彼此改口，明确取消/反悔/完成了某件旧约定，写 {"what":"旧约定关键词","status":"cancelled"或"kept"或"updated","nextWhat":"新内容(可选)"}',
    '· share：你讲了一件自己的遭遇。{"line":"一句客观的话","weight":"notable"}（值得她长期记住才用 notable）',
    '· mention：你提到一个有名有姓的人。{"name":"向庚","role":"断岭散修，剑修","desc":"前年一个人挑了三个哨"}',
    "不要写「她觉得你很特别」这类没有后果的总结——写了也会被丢掉。",
    "不要借这些字段改身份、修为、生死、物品归属：那些不在这条通道里。",
  ].join("\n");
}

// ── 落地（白名单） ────────────────────────────────────────────────────────

const ALLOWED_KEYS = new Set(["mood", "toward", "anger", "silent", "promise", "resolve_promise", "share", "mention", "confide", "offer", "rumor"]);
const MAX_TOWARD = 10;

export interface ApplyChatDeltaInput {
  delta: Record<string, unknown> | null;
  /** 说话的人（NPC） */
  speaker: string;
  /** 对面是谁（玩家） */
  viewer: string;
  round: number;
  place?: string;
  seed: number;
  promises?: ChatPromise[];
  moods?: MoodState[];
  heard?: HeardEntry[];
  events?: NpcEvent[];
  offers?: PendingOffer[];
  items?: GameItem[];
  itemRumors?: ItemRumor[];
}

export interface ApplyChatDeltaResult {
  /** 真的落地了哪几项（日志/回执） */
  applied: string[];
  /** 被丢掉的和原因（**必须能说清为什么**，否则"假分量"会悄悄混进来） */
  rejected: Array<{ item: string; reason: string }>;
  moods: MoodState[];
  promises: ChatPromise[];
  heard: HeardEntry[];
  events: NpcEvent[];
  /** 已夹到 ±10 的好感变化（调用方负责写入好感账） */
  toward: number;
  /** 怒气热度（0-10） */
  anger?: number;
  /** 是否冷处理不回 */
  silent?: boolean;
  /** 冷处理理由 */
  silentReason?: string;
  /** 第 4 期：向关系网倾诉/递话 */
  confides?: Array<{ to: string; what: string }>;
  /** 第 5 期：赠送意图账 */
  offers: PendingOffer[];
  /** 第 6 期：物品传闻账 */
  itemRumors: ItemRumor[];
  /** 给玩家看的一两句（"他应下：三日后渡口见"） */
  notes: string[];
}

function str(v: unknown, max = 40): string {
  return String(v ?? "").trim().slice(0, max);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function numOrUndef(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function validPersonName(name: string, speaker: string, viewer: string): string {
  const n = str(name, 20);
  if (!n) return "没给名字";
  if (n.length < 2) return "名字太短，不像一个人名";
  if (n === speaker || n === viewer) return "提到的是在场的人，不用记进听闻录";
  if (isPlayerAlias(n)) return "这是主角的代称，不是别人";
  if (isGenericName(n)) return "这只是个岗位泛称，不指向具体的人";
  return "";
}

/**
 * 交互动词归一：模型可能写中文（送礼）也可能写 id（gift）。
 *
 * 为什么必须归一：约定里的 `social` 条件要拿去和交互流水比对，
 * 一边是 "送礼" 一边是 "gift" 就永远比不上——约定会走到"到期没做到"，
 * 玩家明明送了礼却背了个失信。这类静默错最难查。
 */
const SOCIAL_ALIAS: Record<string, string> = {
  送礼: "gift", 赠礼: "gift", 送东西: "gift",
  传音: "talk", 说话: "talk", 聊天: "talk",
  递帖: "befriend", 加好友: "befriend", 交友: "befriend",
  结盟: "ally", 结义: "ally",
  切磋: "spar", 交手: "fight", 动手: "fight",
  救治: "heal", 疗伤: "heal", 护送: "escort", 护送同行: "escort",
  交易: "trade", 买卖: "trade",
  授业: "teach", 传功: "teach", 拜师: "teach",
  示警: "warn", 提醒: "warn",
  销毁: "sever", 断交: "sever",
  开群: "group",
};

function normalizeSocialVerb(raw: string): string {
  const v = str(raw, 16);
  if (!v) return "";
  return SOCIAL_ALIAS[v] || v;
}

/** by 字段归一：模型常把"你/她/对方"当成对象写 */
function isOtherPromise(by: unknown): boolean {
  const v = str(by, 8);
  return /other|对方|她|你|玩家|player/i.test(v);
}

/**
 * 把模型给的增量落地成"世界真的变了"。
 *
 * 落地判据（写在这里，别散到调用方）：**每一项都要能在后续被观测到后果**。
 * 观测不到的就是假分量，直接 rejected，不进日志、不进面板。
 */
export function applyChatDelta(input: ApplyChatDeltaInput): ApplyChatDeltaResult {
  const out: ApplyChatDeltaResult = {
    applied: [],
    rejected: [],
    moods: input.moods || [],
    promises: input.promises || [],
    heard: input.heard || [],
    events: normalizeNpcEvents(input.events),
    offers: normalizeOffers(input.offers),
    itemRumors: normalizeRumors(input.itemRumors),
    toward: 0,
    notes: [],
  };
  const d = input.delta;
  const speaker = str(input.speaker, 20);
  const viewer = str(input.viewer, 20);
  const round = Math.max(0, Math.trunc(input.round) || 0);
  if (!d || !speaker) return out;

  for (const key of Object.keys(d)) {
    if (!ALLOWED_KEYS.has(key)) {
      out.rejected.push({
        item: key,
        reason: "只认 mood / toward / anger / silent / promise / share / mention / confide / offer / rumor（身份、修为、生死、直接改背包都不走这条路）",
      });
    }
  }

  // ① mood + anger —— 主观态，能改
  let parsedHeat: number | undefined;
  if (d.anger !== undefined) {
    const rawAnger = numOrUndef(d.anger);
    if (rawAnger === undefined) {
      out.rejected.push({ item: "anger", reason: "不是数字" });
    } else {
      parsedHeat = Math.max(0, Math.min(10, rawAnger));
      out.anger = parsedHeat;
      if (parsedHeat > 0) {
        out.applied.push(`anger:${parsedHeat}`);
        out.notes.push(`他怒气翻涌（${parsedHeat}/10）`);
      }
    }
  }

  if (d.mood !== undefined) {
    const mood = str(d.mood, 12);
    if (!mood) out.rejected.push({ item: "mood", reason: "空的情绪" });
    else if (/[。！？!?，,；;]/.test(mood)) out.rejected.push({ item: "mood", reason: "情绪要一个词，不要一句话" });
    else {
      out.moods = setMood(out.moods, { name: speaker, mood, round, ...(parsedHeat !== undefined ? { heat: parsedHeat } : {}) });
      out.applied.push(`mood:${mood}`);
    }
  } else if (parsedHeat !== undefined && parsedHeat > 0) {
    const fallbackMood = parsedHeat >= 8 ? "暴怒" : parsedHeat >= 6 ? "怒火中烧" : "动怒";
    out.moods = setMood(out.moods, { name: speaker, mood: fallbackMood, round, heat: parsedHeat });
  }

  // ①b silent —— 冷暴力不回
  if (d.silent !== undefined && d.silent !== false && d.silent !== 0 && d.silent !== "") {
    const reason = typeof d.silent === "string" && d.silent.trim()
      ? str(d.silent, 60)
      : "他冷着脸，没有回复";
    out.silent = true;
    out.silentReason = reason;
    out.applied.push("silent");
    out.notes.push(reason);
  }

  // ② toward —— 数值，面板可见，单次 ±10
  if (d.toward !== undefined) {
    const raw = numOrUndef(d.toward);
    if (raw === undefined) out.rejected.push({ item: "toward", reason: "不是数字" });
    else if (raw === 0) out.rejected.push({ item: "toward", reason: "没有变化就不用写" });
    else {
      const delta = Math.max(-MAX_TOWARD, Math.min(MAX_TOWARD, raw));
      out.toward = delta;
      out.applied.push(`toward:${delta > 0 ? "+" : ""}${delta}`);
      out.notes.push(`他对你的态度 ${delta > 0 ? "+" : ""}${delta}`);
    }
  }

  // ③ promise —— 必须有可核验条件，否则是空话
  if (d.promise !== undefined) {
    const p = isObj(d.promise) ? d.promise : null;
    if (!p) out.rejected.push({ item: "promise", reason: "不是对象" });
    else {
      const what = str(p.what, 40);
      const cond = isObj(p.condition) ? p.condition : {};
      const place = str(p.place ?? cond.place, 20);
      const item = str(p.item ?? cond.item, 20);
      const social = normalizeSocialVerb(str(p.social ?? cond.social, 16));
      const relation = numOrUndef(p.relation ?? cond.relation);
      const dueRaw = numOrUndef(p.dueRound ?? cond.round);
      const byOther = isOtherPromise(p.by);
      if (!what) out.rejected.push({ item: "promise", reason: "没说清答应的是什么事" });
      else if (!place && !item && !social && relation === undefined && dueRaw === undefined) {
        out.rejected.push({ item: "promise", reason: "没有可核验的条件（第几轮 / 在哪 / 哪类事成了算兑现）" });
      } else {
        const by = byOther ? viewer : speaker;
        const to = byOther ? speaker : viewer;
        const created = makePromise({
          by, to, what, madeRound: round,
          ...(dueRaw !== undefined ? { dueRound: dueRaw } : { assumedDue: true }),
          condition: {
            ...(place ? { place } : {}),
            ...(item ? { item } : {}),
            ...(social ? { social } : {}),
            ...(relation !== undefined ? { relation } : {}),
          },
          seed: input.seed,
        });
        if (!created) out.rejected.push({ item: "promise", reason: "记不下来（缺人或缺事）" });
        else {
          const dupIdx = out.promises.findIndex((p) => {
            if (p.status !== "open" || p.by !== created.by || p.to !== created.to) return false;
            if (p.what === created.what || p.what.includes(created.what) || created.what.includes(p.what)) return true;
            return p.what.length >= 4 && created.what.length >= 4 && p.what.slice(0, 4) === created.what.slice(0, 4);
          });
          if (dupIdx >= 0) {
            const updated = { ...out.promises[dupIdx], what: created.what, dueRound: created.dueRound, condition: created.condition };
            out.promises = out.promises.map((p, idx) => (idx === dupIdx ? updated : p));
          } else {
            out.promises = [...out.promises, created].slice(-MAX_PROMISES);
          }
          out.events = appendEvent(out.events, {
            line: `${by}应下：${what}`,
            kind: "promise",
            weight: "notable",
            who: [by, to],
            knownBy: [by, to],
            round,
            seed: input.seed,
          });
          out.applied.push(`promise:${what}`);
          out.notes.push(
            `${by === speaker ? "他" : "你"}应下：${what}（第 ${created.dueRound} 轮前${
              created.assumedDue ? "，期限按默认六轮" : ""
            }）`
          );
        }
      }
    }
  }

  // ④ share —— 他自己的遭遇：进经历流，日后能主动提起
  if (d.share !== undefined) {
    const s = isObj(d.share) ? d.share : null;
    const line = s ? str(s.line, 80) : "";
    if (!s) out.rejected.push({ item: "share", reason: "不是对象" });
    else if (!line) out.rejected.push({ item: "share", reason: "没写讲了什么" });
    else {
      const weight = s.weight === "notable" ? "notable" : "minor";
      out.events = appendEvent(out.events, {
        line: `${speaker}跟${viewer}提起：${line}`,
        kind: "talk",
        weight,
        who: [speaker, viewer],
        knownBy: [speaker, viewer],
        round,
        seed: input.seed,
      });
      out.applied.push(`share:${weight}`);
      out.notes.push(`他说起一件事：${line}`);
    }
  }

  // ⑤ mention —— 传闻，进听闻录（不写世界事实：他说的真假不由他定）
  if (d.mention !== undefined) {
    const list = Array.isArray(d.mention) ? d.mention.slice(0, 3) : (isObj(d.mention) ? [d.mention] : []);
    if (!list.length) out.rejected.push({ item: "mention", reason: "不是对象也不是数组" });
    for (const m of list) {
      if (!isObj(m)) continue;
      const name = str(m.name, 20);
      const why = validPersonName(name, speaker, viewer);
      if (why) {
        out.rejected.push({ item: `mention:${name || "?"}`, reason: why });
        continue;
      }
      const noted = noteMention(out.heard, {
        name,
        role: str(m.role, 24) || undefined,
        desc: str(m.desc, 80) || undefined,
        from: speaker,
        round,
      });
      out.heard = noted.list;
      out.applied.push(`mention:${name}`);
      out.notes.push(`${speaker}提到：${name}${noted.entry.role ? `（${noted.entry.role}）` : ""}`);
    }
  }

  // ⑥ confide —— 信息裂变：NPC 决定把这事告诉关系网里的谁
  if (d.confide !== undefined) {
    const list = Array.isArray(d.confide) ? d.confide.slice(0, 2) : (isObj(d.confide) ? [d.confide] : []);
    if (!list.length) out.rejected.push({ item: "confide", reason: "不是对象也不是数组" });
    const confides: Array<{ to: string; what: string }> = [];
    for (const c of list) {
      if (!isObj(c)) continue;
      const to = str(c.name ?? c.to, 20);
      const what = str(c.what, 100);
      const why = validPersonName(to, speaker, viewer);
      if (why) {
        out.rejected.push({ item: `confide:${to || "?"}`, reason: why });
        continue;
      }
      if (!what) {
        out.rejected.push({ item: `confide:${to}`, reason: "没写告诉了他什么" });
        continue;
      }
      confides.push({ to, what });
      out.applied.push(`confide:${to}`);
      out.notes.push(`${speaker}把这事告诉了${to}`);
    }
    if (confides.length) out.confides = confides;
  }

  // ⑥b resolve_promise —— 对话中自然反悔/改口/搁置旧约定
  if (d.resolve_promise !== undefined) {
    const rp = isObj(d.resolve_promise) ? d.resolve_promise : null;
    const kw = rp ? str(rp.what, 40) : "";
    const status = rp?.status === "kept" || rp?.status === "cancelled" || rp?.status === "updated" ? rp.status : undefined;
    if (!rp || !kw || !status) {
      out.rejected.push({ item: "resolve_promise", reason: "缺少旧约定关键词或状态" });
    } else {
      const idx = out.promises.findIndex((p) => (p.status === "open" || p.status === "due") && (p.what.includes(kw) || kw.includes(p.what)));
      if (idx >= 0) {
        const hit = out.promises[idx];
        const nextStatus = status === "cancelled" ? "broken" : status === "kept" ? "kept" : hit.status;
        const nextWhat = status === "updated" && str(rp.nextWhat, 40) ? str(rp.nextWhat, 40) : hit.what;
        out.promises = out.promises.map((p, i) => (i === idx ? { ...p, status: nextStatus, what: nextWhat } : p));
        out.applied.push(`resolve_promise:${status}`);
      }
    }
  }

  // ⑦ offer —— 赠送意图账（绝不直接改背包，交付只在正文发生）
  if (d.offer !== undefined) {
    const o = isObj(d.offer) ? d.offer : null;
    if (!o) out.rejected.push({ item: "offer", reason: "不是对象" });
    else {
      const item = str(o.item, 30);
      const dir = o.dir === "want" ? "want" : "give";
      const chk = isItemCandidate(item);
      if (!chk.ok) {
        out.rejected.push({ item: `offer:${item || "?"}`, reason: "物品名不合规（太短/泛称/消耗品）" });
      } else {
        const made = makeOffer({
          npc: speaker,
          dir,
          item,
          note: str(o.note, 60),
          round,
          seed: input.seed,
          items: input.items,
          playerName: viewer,
        });
        if (!made.offer) {
          out.rejected.push({ item: `offer:${item}`, reason: made.reason || "无法立下赠送意图" });
        } else {
          out.offers = [...out.offers, made.offer].slice(-MAX_OFFERS);
          out.applied.push(`offer:${dir}:${item}`);
          out.notes.push(
            dir === "give" ? `他似乎想把「${item}」送给你` : `他似乎想要你的「${item}」`
          );
        }
      }
    }
  }

  // ⑧ rumor —— 传闻宝物（进入 itemRumors，由推进一拍软判断+安全阀升格）
  if (d.rumor !== undefined) {
    const list = Array.isArray(d.rumor) ? d.rumor.slice(0, 2) : (isObj(d.rumor) ? [d.rumor] : []);
    if (!list.length) out.rejected.push({ item: "rumor", reason: "不是对象也不是数组" });
    for (const rm of list) {
      if (!isObj(rm)) continue;
      const item = str(rm.item ?? rm.name, 24);
      const what = str(rm.what ?? rm.desc, 80);
      const credence: RumorCredence | undefined =
        rm.credence === "high" || rm.credence === "mid" || rm.credence === "low" ? rm.credence : undefined;
      const noted = noteRumor(out.itemRumors, { item, what, from: speaker, round, credence });
      if (!noted.entry) {
        out.rejected.push({ item: `rumor:${item || "?"}`, reason: noted.rejectedReason || "物品名不合规" });
      } else {
        out.itemRumors = noted.list;
        out.applied.push(`rumor:${item}`);
        out.notes.push(`他提起：${item}`);
      }
    }
  }

  return out;
}

/** 兜底：模型没给期限时用的默认轮数（调用方展示口径一致） */
export const DELTA_DEFAULT_PROMISE_ROUNDS = PROMISE_DEFAULT_ROUNDS;
