/**
 * 叙事世界引擎内核 · 确定性世界 tick + 知情数据层（2026-11-15 野心批次）
 *
 * 定调（野心企划 F4/F5/F7）：
 *  - F4：确定性时钟与 seed PRNG（复用 world-simulation 的 LCG 思路）——世界可复现、可回放、可分享；
 *  - F5（收敛版）：势力意图 / 环境事件 / 后果队列 / 关系衰减，**确定性状态机版**，
 *    不额外调 LLM——"先用确定性状态机模拟出同等『世界活着』的观感，LLM 只把结算写成叙事"；
 *  - F7 数据层：每个实体的知情集合（perception），本轮只做数据与判定，不动调用链。
 *
 * 与 world-simulation.buildWorldPush 的分工：
 *  - buildWorldPush 是「投影」——把已经发生的轮次摆开给人看；
 *  - tickWorld 是「推演」——世界在自己的拍上往前走一步，长出新事件候选（不落库、不进正文）。
 *  两者都不调模型；GM 叙事者接线后才由那一路把推演写成活的正文。
 *
 * 硬规矩：同 seed 同状态 → 同结果（可测、可回放）；禁 Math.random / Date.now。
 */

// ── 一、世界自己的状态（不是第二份世界真相，是推演用的最小拍面） ────────────────

/** 势力意图：谁想在哪儿做什么、多想要。intensity 低会自然消散，高会推进成事件。 */
export interface FactionIntent {
  faction: string;
  place: string;
  want: string;
  /** 1-100。越高越快兑现；每拍自然衰减 1（世界不是永动机） */
  intensity: number;
  sinceTick: number;
  /** 兑现时对世界状态的改变——宗门的山门被破，就得留下"山门已破"。 */
  effect?: { path: string; value: unknown };
  /** 兑现事件的知情范围（faction = 势力内部知道、外面要打听） */
  scope?: "local" | "faction" | "global";
  /** 主体类型：势力（门派/帮会）还是个人。只影响事件腔调，不影响结算。 */
  kind?: "faction" | "person";
}

/** 后果队列：之前种下的因，到拍自动结果——后果不再靠模型「记得」。 */
export interface PendingConsequence {
  id: string;
  dueTick: number;
  text: string;
  place: string;
  audience: string[];
  /** 产生方声明的档位（world-events 会复核，不能凭空升格） */
  importance?: "minor" | "notable" | "major";
  scope?: "local" | "faction" | "global";
  effects?: Array<{ path: string; value: unknown }>;
  /** 玩家亲手种的：分级只看语义，不受已声明资产名单约束（他的世界他编） */
  authored?: boolean;
}

export interface WorldSimState {
  /** 世界自己的拍号（不是叙事时间——叙事时间归叙事者写进正文） */
  tick: number;
  factions: FactionIntent[];
  consequences: PendingConsequence[];
  /** 关系网：每拍向 0 衰减 1（Relationship Graph that decays over time） */
  relations: Array<{ a: string; b: string; level: number }>;
}

export const EMPTY_SIM: WorldSimState = { tick: 0, factions: [], consequences: [], relations: [] };

/** tick 产出的事件候选：喂给面板「此时此地」，标 sim 来源。不进正文、不落库。 */
export interface SimEvent {
  tick: number;
  place: string;
  audience: string[];
  text: string;
  /** 每条都能指到来源：这事件是哪条意图/后果长出来的 */
  source: string;
  /** 2026-11-17：候选自带的分级与知情范围——转成世界事实时由 world-events 复核（不信任外部声明） */
  importance?: "minor" | "notable" | "major";
  scope?: "local" | "faction" | "global";
  /** 兑现时对世界状态的改变（"这里是废墟"这类，比一句描述硬） */
  effects?: Array<{ path: string; value: unknown }>;
  /** 玩家亲手种的（透传给 world-events 做分级，不受资产名单约束） */
  authored?: boolean;
}

// ── 二、确定性 PRNG（与 world-simulation 同款 LCG，独立实例不串流） ─────────────

export function makeSimRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ── 三、tick：世界走一步 ─────────────────────────────────────────────────────

export interface TickOptions {
  /** 后果队列每拍最多出几条（防长队列一口气刷屏） */
  maxConsequencesPerTick?: number;
  /** 意图兑现阈值：intensity ≥ 阈值才有机会在本拍推进 */
  intentThreshold?: number;
  /**
   * 意图池：当前意图不足以填满拍面时，从这里按拍号轮转补一条。
   * 没有池子的话，意图兑现一次就少一条，世界几拍之后就空了——「一直不长东西」的根因。
   * 池子由 deriveIntents 从**已声明的世界资产**派生，不是凭空编。
   */
  pool?: FactionIntent[];
  /** 拍面最多同时铺几条意图（多了会显得世界同时在打十场仗） */
  maxIntents?: number;
}

/**
 * 世界走一步：tick+1，结算四件事——
 *  ① 到期的后果出事件并离队；
 *  ② intensity ≥ 阈值的意图按 seed 概率推进成事件，其余每拍自然衰减 1（≤0 消散）;
 *  ③ 关系每拍向 0 衰减 1；
 *  ④ 意图不够就从池子里补一条，让世界持续有事可做。
 * 同 seed 同状态 → 同结果。
 */
export function tickWorld(state: WorldSimState, seed: number, opts: TickOptions = {}): { state: WorldSimState; events: SimEvent[] } {
  const rng = makeSimRng(seed ^ (state.tick * 2654435761));
  const tick = state.tick + 1;
  const events: SimEvent[] = [];
  const maxConseq = opts.maxConsequencesPerTick ?? 2;
  const threshold = opts.intentThreshold ?? 60;

  // ① 后果队列：到期的出事件（按入队序，确定性）
  const due = state.consequences.filter((c) => c.dueTick <= tick).slice(0, maxConseq);
  const remainConsequences = state.consequences.filter((c) => c.dueTick > tick || due.includes(c) === false);
  for (const c of due) {
    events.push({
      tick, place: c.place, audience: c.audience, text: c.text, source: `consequence:${c.id}`,
      ...(c.importance ? { importance: c.importance } : {}),
      ...(c.scope ? { scope: c.scope } : {}),
      ...(c.effects?.length ? { effects: c.effects } : {}),
      ...(c.authored ? { authored: true } : {}),
    });
  }

  // ② 势力意图：够强的按 seed 概率推进，不够强的自然衰减
  let factions: FactionIntent[] = [];
  for (const f of state.factions) {
    // 兑现概率（2026-11-27 从 0.4 提到 0.55）：配合「每轮一拍」，世界才真的"一直在动"。
    // 真机实测 0.4 时四轮只出一件事，玩家看不出即时演算；0.55 后多数轮次都有动静。
    if (f.intensity >= threshold && rng() < 0.55) {
      events.push({
        tick,
        place: f.place,
        audience: [],
        // 个人按「谁在哪儿 + 做了什么」，势力按「谁在哪儿动手了」——
        // 混用会出现「苏绾在东市动手了——闭门不出」这种荒谬句式。
        // 判据双保险：kind 是派生标签（读档/补池时可能丢），**动作池本身**才是真相——
        // 动作来自 PERSONAL_ACTS，就一定是个人行为，不许套"动手了"。
        text: isPersonalIntent(f)
          ? `${f.faction}在${f.place || "某处"}${f.want}`
          : `${f.faction}在${f.place || "某处"}动手了——${f.want}`,
        source: `intent:${f.faction}`,
        importance: "notable",
        ...(f.scope ? { scope: f.scope } : {}),
        ...(f.effect ? { effects: [f.effect] } : {}),
      });
      continue; // 兑现的意图从拍面移除（后续由 ④ 从池子补）
    }
    const next = { ...f, intensity: f.intensity - 1 };
    if (next.intensity > 0) factions.push(next);
  }

  // ④ 补意图：拍面空了世界就静止了。按拍号轮转取池子，同池同拍同结果。
  //    一次补到两条（原来只补一条）：开局拍面是空的，每拍补一条要三拍才铺满，
  //    前三拍基本没戏——「进来半天世界一点动静没有」就是这么来的。
  const maxIntents = opts.maxIntents ?? 3;
  if (opts.pool?.length) {
    for (let step = 0; step < 2 && factions.length < maxIntents; step += 1) {
      const cand = opts.pool[(tick + step) % opts.pool.length];
      const dup = cand && factions.some((f) => f.faction === cand.faction && f.place === cand.place);
      if (cand && !dup) {
        factions = [...factions, { ...cand, intensity: Math.max(cand.intensity, 70), sinceTick: tick }];
      }
    }
  }

  // ③ 关系衰减向 0
  const relations = state.relations
    .map((r) => ({ ...r, level: r.level > 0 ? r.level - 1 : r.level < 0 ? r.level + 1 : 0 }))
    .filter((r) => r.level !== 0);

  return {
    state: {
      tick,
      factions,
      consequences: remainConsequences,
      relations,
    },
    events,
  };
}

/** 种一条意图 / 后果 / 关系（纯函数，返回新状态）。 */
export function seedIntent(state: WorldSimState, intent: FactionIntent): WorldSimState {
  return { ...state, factions: [...state.factions, intent] };
}
export function seedConsequence(state: WorldSimState, consequence: PendingConsequence): WorldSimState {
  return { ...state, consequences: [...state.consequences, consequence] };
}
export function setRelation(state: WorldSimState, a: string, b: string, level: number): WorldSimState {
  const rest = state.relations.filter((r) => !((r.a === a && r.b === b) || (r.a === b && r.b === a)));
  if (level === 0) return { ...state, relations: rest };
  // 键序规范化（字典序小的在前）：同一对关系不管从哪边写入都是同一条
  const [x, y] = a <= b ? [a, b] : [b, a];
  return { ...state, relations: [...rest, { a: x, b: y, level }] };
}

// ── 三·补 · 从已声明资产派生意图 ──────────────────────────────────────────────

/**
 * 意图的动作池。分轻/重两档：
 *  - 轻：势力摩擦，只够 notable（山下的规矩、盘个铺子）
 *  - 重：带终结义（夺了 / 占了），命中地点就会升 major —— 这是"推演也能出大事件"的唯一来源，
 *    但它是**从已声明的势力与地点长出来的**，不是凭空捏一个宗门然后灭掉。
 * 词是中文词义，不是世界常识；换语言世界同样成立。
 */
const INTENT_ACTS: Array<{ want: string; heavy: boolean }> = [
  { want: "在山下立了个规矩", heavy: false },
  { want: "封了往来的一条路", heavy: false },
  { want: "盘下了几间铺子", heavy: false },
  { want: "在山门外讨了个说法", heavy: false },
  { want: "夺了山门", heavy: true },
  { want: "占了那块地盘", heavy: true },
];

function hashInt(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export interface DeriveIntentInput {
  /** 势力名（实体 type=faction） */
  factions: string[];
  /** 地点名（实体 type=location + 地点账） */
  places: string[];
  /**
   * 有名有姓的人（不含主角）。**只在没有势力时兜底用**。
   * 为什么需要：开局模型经常一个实体都不输出（实测 entities: []），
   * 若只认势力，世界就永远不动——面板会一直显示"这里还没发生过大事"，
   * 而真相是"根本没有什么能推"。
   */
  people?: string[];
  /** 敌对关系：level 越负越敌对；会被派生成「找 X 算账」 */
  hostile?: Array<{ a: string; b: string; level: number }>;
  /** 派生种子（saga id 之类）：同世界同结果，可回放 */
  seed: number;
}

/** 个人动作池：世界缺势力时，让有名有姓的人先动起来。全是「个人的事」，不涉及领地。
 *  措辞规矩：每条都要能直接接在「X 在<地点>」后面读通——真机踩到过
 *  「陆沉舟在临江渡动手了——连着几夜没回来」这种把状态塞进动作句式的荒谬组合。 */
const PERSONAL_ACTS: string[] = [
  "闭门不出，谁也不见",
  "托人递了句话出去",
  "收拾行李，像是要走",
  "四处打听一桩旧事",
  "把门口的东西都清了",
  "连着几夜没露面",
];

/**
 * 这条意图是不是「个人的事」。
 *
 * 不靠 `kind` 单点判断：kind 是派生标签，会在补池 / 读档 / 手写意图这些路径上丢，
 * 一丢就退回势力句式，长出「陆沉舟在临江渡动手了——闭门不出」。
 * **动作池才是真相**——want 出自 PERSONAL_ACTS，就一定是个人行为。
 */
function isPersonalIntent(f: { kind?: string; want?: string }): boolean {
  if (f.kind === "person") return true;
  const want = (f.want || "").trim();
  return !!want && PERSONAL_ACTS.includes(want);
}

/**
 * 从世界资产派生意图。**只拿已经声明过的势力、地点、人名做原料**，不编新角色。
 *
 * 为什么要有人物兜底：真实存档里最常见的情况是「开局模型没输出任何实体」。
 * 那时若只认势力，tickWorld 每拍都空转，世界永远静止——用户要的「自生长」就无从谈起。
 * 有了人物兜底，只要有一张人物卡，世界就能动；等势力长出来，再自动切回势力级。
 *
 * 确定性：同一组资产 + 同一个 seed → 同一批意图，顺序也一样。
 */
export function deriveIntents(input: DeriveIntentInput): FactionIntent[] {
  const places = (input.places || []).filter(Boolean).slice(0, 8);
  const factions = (input.factions || []).filter(Boolean).slice(0, 6);
  const people = (input.people || []).filter(Boolean).slice(0, 6);
  if (!places.length) return [];
  const out: FactionIntent[] = [];

  // ① 势力 → 动作 + 目标地（每个势力最多一条，避免一个势力铺满拍面）
  for (const f of factions) {
    const act = INTENT_ACTS[hashInt(`${f}|${input.seed}`) % INTENT_ACTS.length];
    const place = places[hashInt(`${f}#${input.seed}`) % places.length];
    out.push({
      faction: f,
      place,
      want: act.want,
      intensity: 70,
      sinceTick: 0,
      kind: "faction",
      ...(act.heavy ? { effect: { path: `place.${place}.status`, value: `${f}的人已经占住了这里` } } : {}),
    });
  }

  // ② 没有势力时，让有名有姓的人先动——世界不会因为"还没写出门派"就静止
  if (!factions.length) {
    for (const n of people) {
      const act = PERSONAL_ACTS[hashInt(`${n}|${input.seed}`) % PERSONAL_ACTS.length];
      const place = places[hashInt(`${n}#${input.seed}`) % places.length];
      out.push({ faction: n, place, want: act, intensity: 70, sinceTick: 0, kind: "person" });
    }
  }

  // ③ 敌对关系：比「在某地动手」具体得多，直接点名找谁算账
  for (const h of (input.hostile || []).slice(0, 3)) {
    if (!h.a || !h.b) continue;
    const place = places[hashInt(`${h.a}${h.b}${input.seed}`) % places.length];
    out.push({ faction: h.a, place, want: `找${h.b}算账`, intensity: 80, sinceTick: 0 });
  }

  return out.slice(0, 8);
}

// ── 四、知情数据层（F7，本轮只做数据与判定） ──────────────────────────────────

export interface Perception {
  place: string;
  /** 这个实体知道的人（正文里出现过就算知道） */
  knownPeople: string[];
}

/**
 * canKnow：一条事件对一个实体是否可见。
 * 规则只有两条（不带任何世界常识）：同地可见；全局事件（scope=global）谁都能看见。
 * "A character literally cannot reach for what it has not earned the right to know."
 */
export function canKnow(perception: Perception, event: { place: string; scope?: "local" | "faction" | "global" }): boolean {
  if (event.scope === "global") return true;
  return !!event.place && event.place === perception.place;
}

/** 一条事件的知情者：在场名单 ∩ 已知该事件所在地的实体。不知道就是不看见，不编。 */
export function audienceOf(
  peopleByPlace: Record<string, string[]>,
  event: { place: string; scope?: "local" | "faction" | "global" }
): string[] {
  if (event.scope === "global") return Object.values(peopleByPlace).flat();
  return event.place ? peopleByPlace[event.place] || [] : [];
}
