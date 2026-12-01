/**
 * 世界事件簿（2026-11-17）
 *
 * 用户定调（原话拆解）：
 *  - 「世界大事件，不是村口小事」：事件必须分级。村口老人死了、路边角色没了，不记；
 *    背景大故事中的人出了事，算。
 *  - 「具备现实影响……推演一个宗门被毁灭了、屠光了，那么真到了那地方正文 LLM 完全不知道」：
 *    推演出来的是**既成事实**，不是预言。玩家走到那里，正文必须知道，不许写成香火鼎盛。
 *  - 「信息差，信息不是共有的信息」：谁知道、知道多少，要**算**出来，不是所有人共享。
 *
 * 与 world-sim.tickWorld 的分工（一条链上两个环节，别混）：
 *  - tickWorld  = 世界在自己的拍上走一步，产出**候选**；
 *  - 本文件     = 候选转事实：分级决定记不记 → 可见性决定谁知道 → 渲染决定进不进提示词、以什么口径进。
 *
 * 硬规矩：
 *  1. 纯函数，零运行时依赖（不碰 React / Prisma / fetch）；
 *  2. 确定性：禁 Math.random / Date.now，同输入同输出，可回放核对；
 *  3. 不编造：分级与可见性都只用「已声明的世界资产」做判据，不引入任何世界常识。
 */

import { deriveIntents, tickWorld, type WorldSimState } from "./world-sim";

// ── 一、事件与分级 ──────────────────────────────────────────────────────────

/**
 * 重要性三档。判据是**证据**，不是感觉：
 *  - major  ：动了势力或地点的存亡（宗门被灭、城破易主、整条商路断了）——会改地图上的东西
 *  - notable：动了有名有姓的个体（某人死了／上位／结盟／反目）——相关的人会知道、会提
 *  - minor  ：只涉及无名个体，不改变任何已声明实体的状态（村口老人没了、路边有人骂街）——**不记**
 */
export type EventImportance = "minor" | "notable" | "major";

/** 知情范围：决定「不在此地的人能不能知道」。 */
export type EventScope = "local" | "faction" | "global";

/**
 * 世界事实。字段刻意少——每多一个字段就多一处能写反的地方。
 */
export interface WorldEvent {
  id: string;
  /** 世界自己的拍号（tickWorld 的第几拍） */
  tick: number;
  /** 落到玩家视角的第几轮（用于「你离开之后这里出了事」这类时序判断） */
  round: number;
  scope: EventScope;
  /** 发生地。global 可为空串（天下皆知的事不挂在某处） */
  place: string;
  /** 一句话事实。写事，不写景——"清河宗被血洗，山门封了"，不写"夕阳如血" */
  text: string;
  importance: EventImportance;
  /** 已经知道这件事的名字（NPC 名）。玩家的知情单独判，不混进这里 */
  knownBy: string[];
  /**
   * 状态变更：这条事件让世界哪一处变成了什么。
   * 形如 { path: "place.清河宗.status", value: "已毁·山门封闭" }。
   * 有了它，"到了那里"才不是只多一句描述，而是有可核对的世界状态。
   */
  effects?: Array<{ path: string; value: unknown }>;
  /** 可追溯来源：哪条意图 / 后果长出来的 */
  source: string;
  /**
   * 玩家亲手种的（作者权声明的事件）。
   * 它有两种可见性：**面板里作者永远看得见**，正文里角色仍要走到那儿/有人告诉他才知道。
   * 这两件事分开，才不会让"作者种了一个远方的灭门"变成"角色凭空全知"。
   */
  authored?: boolean;
}

/** 分级判据需要的世界资产索引（全部来自已声明的实体与档案，不含常识）。 */
export interface AssetIndex {
  /** 势力名（实体 type=faction，或角色 role 含势力） */
  factions: string[];
  /** 地点名（实体 type=location + 地点账） */
  places: string[];
  /** 有名有姓的人（人物档案 + 角色实体） */
  people: string[];
}

export const EMPTY_ASSETS: AssetIndex = { factions: [], places: [], people: [] };

/**
 * 从已声明的实体与档案建索引。**这是分级判据的唯一原料**：
 * 没有出现在这里的名字，就不算「世界知道的东西」——所以「村口那个老人」永远升不了格。
 */
export function buildAssetIndex(input: {
  entities?: Array<{ name: string; type: string }>;
  /** 人物档案里的名字（含主角） */
  people?: string[];
  /** 地点账里的已知地名 */
  places?: string[];
}): AssetIndex {
  const ents = input.entities || [];
  const byType = (t: string) => ents.filter((e) => e && e.type === t && e.name).map((e) => e.name);
  return {
    factions: Array.from(new Set(byType("faction"))).slice(0, 30),
    places: Array.from(new Set([...byType("location"), ...(input.places || [])].filter(Boolean))).slice(0, 40),
    people: Array.from(new Set([...byType("character"), ...(input.people || [])].filter(Boolean))).slice(0, 60),
  };
}

/**
 * 存亡级语义：势力／地点被终结。
 * 这是**中文词义**，不是世界常识——换成英文世界同样成立。
 * 词表是数据，可以改；判据是「命中已声明势力或地点 + 终结义」。
 */
const TERMINAL_WORDS = /(灭|屠|血洗|覆灭|覆没|荡平|铲平|毁|焚|烧|破城|城破|易主|夺了|占了|断了|死绝|绝户|尽数|没了|不在了|散了|垮了)/;
/** 个体级语义：有名的人出了事。 */
const PERSONAL_WORDS = /(死|亡|殁|被杀|遇害|重伤|断臂|瞎了|上位|继任|登位|结盟|反目|背叛|投了|失势|被逐|失踪|下落不明)/;

export interface ClassifyInput {
  text: string;
  /** 产生方声明的档位（可选）。声明会被证据约束，不能凭空升格 */
  declared?: EventImportance;
  scope?: EventScope;
  assets: AssetIndex;
  /**
   * 玩家亲手种的（不是引擎自动生成的）。
   *
   * 为什么它要单列：自动推演必须受「已声明资产」约束，否则模型随口一句就能灭一个门派；
   * 但玩家是作者，他写「清河宗被屠了」，清河宗在他心里就已经存在——
   * 拿"资产表里没这个名字"去否掉他的声明，等于不让他编新势力，跟自由度直接冲突。
   * 所以：作者声明只看语义，不看名单。
   */
  authored?: boolean;
}

/**
 * 分级：先看证据，再看声明。**声明只能降不能凭空升**——
 * 「村口老人死了」不管谁声明成 major，没有势力／地点／人名命中就是 minor，不记。
 * 唯一例外是 authored（玩家亲手种的）：他的世界他编，只按语义判。
 */
export function classifyImportance(input: ClassifyInput): EventImportance {
  const { text, assets } = input;
  const hitFaction = assets.factions.find((f) => f && text.includes(f));
  const hitPlace = assets.places.find((p) => p && text.includes(p));
  const hitPerson = assets.people.find((n) => n && text.includes(n));
  const terminal = TERMINAL_WORDS.test(text);
  const personal = PERSONAL_WORDS.test(text);

  // ⓪ 玩家亲手种的：只按语义判。有终结义就是大事件，其余是notable。
  //    他种「清河宗被屠了」，清河宗不需要先存在于实体表里。
  if (input.authored) {
    if (terminal) return "major";
    if (personal || input.declared === "major") return "notable";
    return "notable";
  }

  // ① 势力／地点 + 终结义 → major。这是用户举例的那一档（宗门被屠光）
  if ((hitFaction || hitPlace) && terminal) return "major";
  // ② 全局事件本身即大事件（天下皆知的事不会因为措辞平淡就变小）
  if (input.scope === "global" && (hitFaction || hitPlace || terminal)) return "major";
  // ③ 有名个体出了事 → notable
  if (hitPerson && personal) return "notable";
  // ④ 势力／地点被提到但语义不是存亡（"东市开了新铺子"）→ notable，不是 minor
  if (hitFaction || hitPlace || hitPerson) return "notable";

  // ⑤ 没有任何已声明实体命中，但语义是「设施／地方被毁」：声明过才勉强算 notable（如「南边一座小庙被烧了」）。
  //    注意这里**不认 personal**——用户原话「什么村口老人死的，路边角色就算了」：
  //    无名个体的死活不构成世界事件，不管谁声明成多重要都不记。
  if (input.declared && input.declared !== "minor" && terminal) return "notable";
  // ⑥ 其余一律 minor：村口老人死了、路边有人吵架——不记
  return "minor";
}

/** 只有 notable 及以上才进事件簿。minor 连字段都不留，避免以后有人把它捞出来用。 */
export function isRecordable(importance: EventImportance): boolean {
  return importance === "notable" || importance === "major";
}

/** 候选（tickWorld 的 SimEvent / 玩家手动种下的种子）→ 世界事实。minor 返回 null。 */
export interface CandidateLike {
  tick: number;
  place: string;
  text: string;
  source: string;
  audience?: string[];
  importance?: EventImportance;
  scope?: EventScope;
  effects?: Array<{ path: string; value: unknown }>;
  /** 玩家亲手种的：分级只看语义，不受已声明资产名单约束 */
  authored?: boolean;
}

export function toWorldEvent(
  candidate: CandidateLike,
  opts: { round: number; assets: AssetIndex; scope?: EventScope; importance?: EventImportance; authored?: boolean }
): WorldEvent | null {
  const text = String(candidate.text || "").trim().slice(0, 200);
  if (!text) return null;
  const scope: EventScope = candidate.scope || opts.scope || "local";
  const importance = classifyImportance({
    text,
    declared: candidate.importance || opts.importance,
    scope,
    assets: opts.assets,
    authored: candidate.authored || opts.authored,
  });
  if (!isRecordable(importance)) return null;
  return {
    id: `e${candidate.tick}-${hashText(text)}`,
    tick: candidate.tick,
    round: opts.round,
    scope,
    place: String(candidate.place || "").trim().slice(0, 60),
    text,
    importance,
    knownBy: Array.from(new Set((candidate.audience || []).filter((x) => typeof x === "string" && x))).slice(0, 20),
    ...(candidate.effects?.length ? { effects: candidate.effects.slice(0, 8) } : {}),
    source: String(candidate.source || "unknown").slice(0, 80),
    ...(candidate.authored || opts.authored ? { authored: true } : {}),
  };
}

/** 确定性小哈希（去重用；非安全用途，与 world-tree 的 FNV 同一个思路但独立实现）。 */
function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36).slice(0, 6);
}

// ── 二、可见性：信息差是算出来的 ─────────────────────────────────────────────

/** 玩家视角。三样都来自存档，不猜。 */
export interface WorldViewer {
  /** 玩家扮演的角色名（用于 knownBy 命中） */
  name: string;
  /** 此刻所在（空串 = 所在不详，凡 local 事件都算不知道） */
  place: string;
  /** 玩家认识的人（人物卡 + 角色实体 + 地点账里遇到过的人） */
  acquaintances: string[];
}

/** 知情四层。区分它们是为了给正文不同口径——亲历和听说绝不能用同一种写法。 */
export type Awareness =
  /**
   * 亲历：知道全过程。
   * **当前不产出**——我们没有"事件发生时玩家在哪"的位置历史，无法诚实判定。
   * 硬凑一个「同轮同地 = 亲历」会把"事后来到废墟"写成"亲眼看着宗门被屠"，那是在编。
   * 保留这个值，等真记了逐轮位置再启用。
   */
  | "present"
  /** 此处所见：人在这儿，看见了后果，但没看见事情怎么发生的 */
  | "witness"
  /** 听说：有人告诉过他 / 天下皆知 / 他认识的人在事发地 */
  | "heard"
  /** 不知道：不注入、不暗示、不许模型凭空写出来 */
  | "unknown";

/**
 * 玩家对一条事件的知情度。
 *
 * 判据只有四条，全部可证伪：
 * ① 事件全局 → 听说过（但"知道有这事"≠"知道细节"，正文不许写细节）；
 * ② 事件发生地 = 此刻所在 → **此处所见**（这就是「到了那里不能不知道」）。
 *    注意：这里给的是 witness 不是 present——他是"到了现场"，不是"看着它发生"。
 *    把这两者混为一谈，正文就会替他编出一段他根本不在的过程；
 * ③ knownBy 里有玩家的名字 → 听说；
 * ④ 他认识的人在事发地 → 听说（有渠道，不代表细节清楚）。
 * 其余 unknown——**不知道就是不注入**，绝不为了"世界感"给玩家全知。
 */
export function awarenessOf(viewer: WorldViewer, event: WorldEvent, opts: { atRound?: number; witnessPlaces?: string[] } = {}): Awareness {
  if (event.scope === "global") return "heard";
  const place = event.place || "";
  if (place && viewer.place && place === viewer.place) return "witness";
  if (viewer.name && event.knownBy.includes(viewer.name)) return "heard";
  // 他认识的人在事发地 → 那个人可能告诉他。这是"可能有渠道"，不是"一定知道"，
  // 所以只给 heard（可以让 NPC 提），不给 witness（不写他亲眼见过）。
  if (opts.witnessPlaces?.length && place && opts.witnessPlaces.includes(place)) {
    if (event.knownBy.some((n) => viewer.acquaintances.includes(n))) return "heard";
  }
  return "unknown";
}

// ── 三、有界选择：进提示词的永远是少数 ─────────────────────────────────────────

export interface SelectOptions {
  /** 字符预算：超了就不进，宁缺不塞 */
  budgetChars?: number;
  /** 最多几条 */
  maxItems?: number;
  /** 本轮轮次（越新越靠前） */
  atRound?: number;
  /** 玩家认识的人此刻在哪（用于「听说」判定） */
  witnessPlaces?: string[];
  /**
   * 作者视角：玩家亲手种的事件一律可见。
   * 面板用 true（他种的东西自己都看不见就说不过去）；**正文注入用 false**——
   * 否则"作者种了一个远方的灭门"会变成"角色凭空全知"，信息差当场归零。
   */
  includeAuthored?: boolean;
  /**
   * 作者窗（2026-12-01）：unknown 事件也保留，awareness 原样返回 "unknown"。
   * 只给**面板**用——作者要看见世界在自己长什么（"主角不知道的事在这里自动推演出来"）；
   * **正文注入绝不能用**：这条一旦渲染进提示词，信息差当场归零（渲染层铁律见 game-prompts worldFactsSection）。
   */
  includeUnknown?: boolean;
}

export interface KnownEvent {
  event: WorldEvent;
  awareness: Awareness;
}

const IMPORTANCE_WEIGHT: Record<EventImportance, number> = { major: 0, notable: 1, minor: 2 };
const AWARENESS_WEIGHT: Record<Awareness, number> = { present: 0, witness: 1, heard: 2, unknown: 3 };

/**
 * 挑出玩家**该知道**的事件，按「先重要、再新、再近」排序，卡预算。
 * unknown 一律剔除——这是信息差的实现，不是过滤装饰。
 */
export function selectKnownEvents(events: WorldEvent[], viewer: WorldViewer, opts: SelectOptions = {}): KnownEvent[] {
  const budget = opts.budgetChars ?? 600;
  const maxItems = opts.maxItems ?? 8;
  const scored: KnownEvent[] = [];
  for (const event of events) {
    const awareness = awarenessOf(viewer, event, { atRound: opts.atRound, witnessPlaces: opts.witnessPlaces });
    // 作者视角：自己种的事必须看得见（否则面板里"种下去就消失"）。
    // 角色视角不豁免——他种在远方的事，角色走到那儿才知道。
    if (awareness === "unknown") {
      if (opts.includeUnknown) {
        // 作者窗：原样保留 unknown，由渲染层标注「尚不知情」。只进面板，不进正文。
        scored.push({ event, awareness: "unknown" });
        continue;
      }
      if (!(opts.includeAuthored && event.authored)) continue;
      scored.push({ event, awareness: "heard" });
      continue;
    }
    scored.push({ event, awareness });
  }
  scored.sort((a, b) => {
    const aw = AWARENESS_WEIGHT[a.awareness] - AWARENESS_WEIGHT[b.awareness];
    if (aw !== 0) return aw;
    const iw = IMPORTANCE_WEIGHT[a.event.importance] - IMPORTANCE_WEIGHT[b.event.importance];
    if (iw !== 0) return iw;
    return b.event.round - a.event.round || b.event.tick - a.event.tick;
  });
  const out: KnownEvent[] = [];
  let used = 0;
  for (const k of scored) {
    if (out.length >= maxItems) break;
    const cost = k.event.text.length + 24;
    if (used + cost > budget) continue;
    out.push(k);
    used += cost;
  }
  return out;
}

// ── 四、渲染：给正文的口径 ────────────────────────────────────────────────────

const AWARENESS_HEAD: Record<Exclude<Awareness, "unknown">, string> = {
  present: "亲历",
  witness: "此处所见",
  heard: "听说",
};

const AWARENESS_RULE: Record<Exclude<Awareness, "unknown">, string> = {
  // 2026-12-01：过去用「你…」写口径——小说/群像档下这句会被模型抄进旁白，
  // 满纸「你」就是这么来的。改成「当事人」的中性说法，一人称契约不受影响
  //（沉浸档的人称由 persona 契约另立，不靠这里）。
  present: "当事人当时就在场，全过程都知道，照实写。",
  witness: "当事人只在这里看见了后果，没看见事情怎么发生的——不要编过程。",
  heard: "当事人只是听过这个消息，细节不知道——可以让人提起，但不要写成亲眼见过。",
};

/**
 * 渲染成提示词块。**不是预言，是既成事实**——文案必须把这一点说死，
 * 否则模型会把它当成"将来可能发生"而随手改写。
 */
export function renderWorldFacts(known: KnownEvent[]): string {
  if (!known.length) return "";
  const groups: Record<string, KnownEvent[]> = { present: [], witness: [], heard: [] };
  for (const k of known) {
    if (k.awareness === "unknown") continue;
    groups[k.awareness].push(k);
  }
  const parts: string[] = [];
  for (const key of ["present", "witness", "heard"] as const) {
    const list = groups[key];
    if (!list.length) continue;
    parts.push(`### ${AWARENESS_HEAD[key]}（${AWARENESS_RULE[key]}）`);
    for (const k of list) {
      const where = k.event.place ? `〔${k.event.place}〕` : "";
      parts.push(`- ${where}${k.event.text}`);
      // effects 是「此处现在是什么样」，比事件文本更硬：状态写反了，故事就崩了
      for (const eff of k.event.effects || []) {
        const label = effectLabel(eff.path);
        if (label) parts.push(`  · ${label}：${stringifyValue(eff.value)}`);
      }
    }
  }
  return parts.join("\n");
}

/** 把 effect 路径翻成人话。翻不出来的返回空串（宁可不写，也不吐一条 "place.x.y：…" 给模型看）。 */
function effectLabel(path: string): string {
  const seg = String(path || "").split(".");
  if (seg.length < 3) return "";
  const [kind, name] = seg;
  const field = seg[seg.length - 1];
  if (kind === "place" && name) {
    if (field === "status" || field === "state") return `${name} 现状`;
    return "";
  }
  if (kind === "faction" && name) {
    if (field === "status" || field === "state") return `${name} 现状`;
    return "";
  }
  if (kind === "npc" && name) {
    if (field === "status" || field === "state") return `${name} 现状`;
    return "";
  }
  return "";
}

function stringifyValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return "";
  }
}

// ── 五、状态查询：到了那地方，那里现在什么样 ──────────────────────────────────

/**
 * 某地此刻的既成状态（由事件 effects 叠出来，后发生的覆盖先发生的）。
 * 用于两件事：① 注入"此处现状"；② 让玩家在面板里看见"哪些地方已经变了"。
 */
export function placeStatusFrom(events: WorldEvent[], place: string): Array<{ path: string; value: unknown; from: string }> {
  const target = String(place || "").trim();
  if (!target) return [];
  const out: Array<{ path: string; value: unknown; from: string }> = [];
  for (const e of events) {
    for (const eff of e.effects || []) {
      if (!eff.path.includes(`.${target}.`)) continue;
      const idx = out.findIndex((x) => x.path === eff.path);
      const item = { path: eff.path, value: eff.value, from: e.text };
      if (idx >= 0) out[idx] = item;
      else out.push(item);
    }
  }
  return out;
}

/** 事件簿规范化：老存档 / 手工改坏的 JSON 都不能让整局打不开。 */
export function normalizeWorldEvents(raw: unknown): WorldEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: WorldEvent[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const text = typeof o.text === "string" ? o.text.trim().slice(0, 200) : "";
    if (!text) continue;
    const id = typeof o.id === "string" && o.id ? o.id.slice(0, 40) : `e${Number(o.tick) || 0}-${hashText(text)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const importance: EventImportance = o.importance === "major" ? "major" : "notable";
    const scope: EventScope = o.scope === "global" ? "global" : o.scope === "faction" ? "faction" : "local";
    const effects = Array.isArray(o.effects)
      ? o.effects
          .filter((x): x is { path: string; value: unknown } => !!x && typeof x === "object" && typeof (x as any).path === "string")
          .slice(0, 8)
          .map((x) => ({ path: x.path.slice(0, 80), value: x.value }))
      : undefined;
    out.push({
      id,
      tick: Number.isFinite(Number(o.tick)) ? Math.trunc(Number(o.tick)) : 0,
      round: Number.isFinite(Number(o.round)) ? Math.trunc(Number(o.round)) : 0,
      scope,
      place: typeof o.place === "string" ? o.place.slice(0, 60) : "",
      text,
      importance,
      knownBy: Array.isArray(o.knownBy)
        ? o.knownBy.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 20)
        : [],
      ...(effects?.length ? { effects } : {}),
      source: typeof o.source === "string" ? o.source.slice(0, 80) : "unknown",
      ...(o.authored === true ? { authored: true } : {}),
    });
  }
  // 上限：事件簿是提示词与存档的预算，不是无限档案。超了保留「重要 + 新」的。
  if (out.length > MAX_EVENTS) {
    return out
      .sort((a, b) => IMPORTANCE_WEIGHT[a.importance] - IMPORTANCE_WEIGHT[b.importance] || b.tick - a.tick)
      .slice(0, MAX_EVENTS)
      .sort((a, b) => a.tick - b.tick);
  }
  return out;
}

/** 事件簿上限：200 条。够长了，再多就是囤积。 */
export const MAX_EVENTS = 200;

/** 追加事件（不可变）：同 id 去重，minor 不收。 */
export function appendEvents(events: WorldEvent[], incoming: WorldEvent[]): WorldEvent[] {
  const seen = new Set(events.map((e) => e.id));
  // 同一句话不记第二遍（2026-11-27 真机）：id 里带 tick，同一个人连着两拍
  // "托人递了句话出去"会以不同 id 重复入簿，玩家在面板里看到两行一样的字。
  // 事实层面它就是同一件事，重复记没有信息增量，只会把簿子撑满。
  const seenText = new Set(events.map((e) => e.text));
  const add: WorldEvent[] = [];
  for (const e of incoming) {
    if (!e || !e.text || !isRecordable(e.importance) || seen.has(e.id) || seenText.has(e.text)) continue;
    seen.add(e.id);
    seenText.add(e.text);
    add.push(e);
  }
  if (!add.length) return events;
  return normalizeWorldEvents([...events, ...add]);
}

// ── 六、一拍的全部计算：候选 → 事实 → 落库 ──────────────────────────────────

export interface TickPlan {
  sim: WorldSimState;
  /** 合并后的世界事件簿（可直接写进存档） */
  events: WorldEvent[];
  /** 本拍刚成真的条目（面板高亮用） */
  fresh: WorldEvent[];
  /** 本拍是否真的走了（没到节奏就 false，状态原样返回） */
  ticked: boolean;
}

/**
 * 世界走一拍的完整计算：**纯函数**，输入存档状态，输出可写回的状态。
 *
 * 为什么单独抽出来：自动推演（引擎每 N 轮）和玩家手动「让世界走一步」（面板）必须是
 * **同一条链**。两条链各算一套，就会出现"面板里有、正文不知道"的分叉——上一轮正是这样。
 *
 * 节奏由 every 决定：round % every === 0 才走。every = 0 关闭。
 * 默认走 3 轮一拍：10 回合的短局也能看见世界动三次，而不是等到第 6 轮才第一次响。
 */
export function planWorldTick(input: {
  prevSim: WorldSimState;
  prevEvents: WorldEvent[];
  assets: AssetIndex;
  round: number;
  /** 派生种子：同世界同结果 */
  seed: number;
  /** 每 N 轮走一拍；0 = 关闭 */
  every: number;
  /** 有名有姓的人（不含主角）：没有势力时由他们兜底推动世界 */
  people?: string[];
  /** 敌对关系（可选）：派生成「找 X 算账」 */
  hostile?: Array<{ a: string; b: string; level: number }>;
}): TickPlan {
  if (!input.every || input.every < 1 || input.round % input.every !== 0) {
    return { sim: input.prevSim, events: input.prevEvents, fresh: [], ticked: false };
  }
  const pool = deriveIntents({
    factions: input.assets.factions,
    places: input.assets.places,
    people: input.people,
    hostile: input.hostile,
    seed: input.seed,
  });

  /**
   * 首拍预铺（2026-11-27）：世界不是从「什么都没发生」开始的。
   *
   * 原来拍面上是空的，靠 tickWorld 每拍补 1–2 条，前两拍基本不可能兑现——
   * 真机表现就是「进来玩了两轮，世界一点动静没有」，即时演算成了摆设。
   * 这里在**第一拍之前**先把意图铺满：你推门进去时，城里已经在争了。
   * 仍然是确定性的（pool 由 seed 派生），不用改存档格式。
   */
  let baseSim = input.prevSim;
  if (!(baseSim.factions || []).length && pool.length) {
    baseSim = {
      ...baseSim,
      factions: pool.slice(0, Math.min(3, pool.length)).map((f) => ({
        ...f,
        intensity: Math.max(f.intensity, 70),
      })),
    };
  }

  const { state, events } = tickWorld(baseSim, input.seed ^ (baseSim.tick + 1), {
    pool,
    maxIntents: 3,
  });
  const fresh = events
    .map((e) => toWorldEvent(e, { round: input.round, assets: input.assets }))
    .filter((e): e is WorldEvent => !!e);
  // 「这一拍新成真的」必须真的进了簿才算：文本重复的会被 appendEvents 挡下，
  // 若仍回报成 fresh，正文后就会贴上一条"跟上一轮一模一样"的与此同时。
  const knownText = new Set(input.prevEvents.map((e) => e.text));
  const freshOnly = fresh.filter((e) => !knownText.has(e.text));
  return { sim: state, events: appendEvents(input.prevEvents, fresh), fresh: freshOnly, ticked: true };
}
