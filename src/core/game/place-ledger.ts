/**
 * 地点账 —— 纯函数，零依赖
 *
 * 对标 Evennia（2,123★）的对象模型：位置是**字段**，移动就是改字段，
 * 而不是每轮从正文里重新猜一次。
 *
 * 现状（`game-scene.ts` 注释原文）：「项目里没有地图、没有坐标」，
 * 当前地点只能「从最近 8 轮回溯」推出来。玩家随口说的「三更酒馆」
 * 下一轮就忘了，回去也认不得——这是自由度最贵的一处漏。
 *
 * 铁律：只登记**玩家自己的话**和**模型明确声明的地点实体**，
 * 不从正文里猜地名（猜错比留白更伤）。零数据库迁移，全存 extensions Json。
 */

export const MAX_KNOWN_PLACES = 24;

export interface PlaceState {
  /** 此刻所在。空串＝不知道，不硬塞一个地方 */
  current: string;
  /** 已知可去的地方（按首次听到排序，地图据此长格子） */
  known: string[];
  /** 每处去过几次（按地名） */
  visits: Record<string, number>;
  /**
   * 谁在谁里面（2026-11-28）：{ 临江渡: "天临城" }。
   *
   * 大多数父子关系能靠字面包含或世界书正文推出来（见 place-tree），
   * 这里只存**推不出来但玩家/引擎明确指定过**的：比如"这处渡口归青州"。
   * 有了它，嵌套地图的下钻才是玩家认可的那条路，而不是算法猜的。
   */
  parents?: Record<string, string>;
  /** 最后一次移动的轮次，给「隔几轮回去还认得」做证据 */
  lastRound?: number;
}

export const EMPTY_PLACES: PlaceState = { current: "", known: [], visits: {}, parents: {} };

/**
 * 书名 / 卷名不是地方（2026-11-28 真机）。
 *
 * 世界书里写着「九域三十六州地理」，引擎把它当成地点写进了 extensions.places，
 * 于是地图第一格成了"一本书"，在场四个人全挤在书里；「这儿有什么」也
 * 顶着一行"这儿有什么（九域三十六州地理）"。
 *
 * 判据放在 cleanPlaceName 里，是因为它是所有地点写入与读取的唯一闸口——
 * 只堵一个入口，下一轮模型再吐一次就复发。
 */
export const BOOKISH_PLACE_NAME = /(地理|方志|志|图|考|略|录|谱|史|传|记|纪要|通鉴|考据)$/;

/** 地名清洗：去掉「前往/来到/到了」这类动作词和标点，只留名字 */
export function cleanPlaceName(raw: unknown, max = 24): string {
  const name = String(raw ?? "")
    .replace(/^(?:前往|去往|去到|来到|到了|抵达|回到|走进|进入|在)\s*/u, "")
    .replace(/[「」『』《》"'"',，。！？!?；;：:、\s]+$/gu, "")
    .replace(/^[「」『』《》"'"'\s]+/gu, "")
    .trim()
    .slice(0, max);
  // 书名不当地点：直接返回空，调用方会把空值丢掉
  if (name && BOOKISH_PLACE_NAME.test(name)) return "";
  return name;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => cleanPlaceName(x)).filter(Boolean) : [];
}

/** 容错解析：脏存档不能让整局打不开（与 session-extensions 同一口径） */
export function normalizePlaces(raw: unknown): PlaceState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_PLACES, known: [], visits: {} };
  const o = raw as Record<string, unknown>;
  const known = Array.from(new Set(asStringArray(o.known))).slice(0, MAX_KNOWN_PLACES);
  const visits: Record<string, number> = {};
  if (o.visits && typeof o.visits === "object" && !Array.isArray(o.visits)) {
    for (const [k, v] of Object.entries(o.visits as Record<string, unknown>)) {
      const name = cleanPlaceName(k);
      const n = Number(v);
      if (name && Number.isFinite(n) && n > 0) visits[name] = Math.trunc(n);
    }
  }
  const current = cleanPlaceName(o.current);
  const lastRound = Number(o.lastRound);
  const parents: Record<string, string> = {};
  if (o.parents && typeof o.parents === "object" && !Array.isArray(o.parents)) {
    for (const [k, v] of Object.entries(o.parents as Record<string, unknown>)) {
      const child = cleanPlaceName(k);
      const parent = cleanPlaceName(v);
      // 自己是自己的爹、或者两边有一边是空/书名，一律丢掉（脏存档不能让地图挂死）
      if (child && parent && child !== parent) parents[child] = parent;
    }
  }
  return {
    current,
    // 当前所在地必须在「可去」清单里，否则地图会把玩家画到格子里却不给格子
    known: current && !known.includes(current) ? [current, ...known].slice(0, MAX_KNOWN_PLACES) : known,
    visits,
    parents,
    ...(Number.isFinite(lastRound) && lastRound > 0 ? { lastRound: Math.trunc(lastRound) } : {}),
  };
}

/**
 * 同一地方的简写归一（2026-11-27）。
 *
 * 真机：地点流水长成「三更茶楼 → 三更茶楼 → 茶楼」——同一家店，正文先写全名、
 * 后写简称，账上就成了两个地方，地图会多长出一格假的。
 *
 * 判据只用后缀，且**恰有一个候选才认**：
 *   · 已知「三更茶楼」，来「茶楼」→ 认「三更茶楼」（不新增）
 *   · 已知「茶楼」，来「三更茶楼」→ 把旧简称升级成长名（清理 visited 旧键）
 *   · 已知「三更茶楼」「望江茶楼」，来「茶楼」→ 两个候选，不猜，原样登记
 */
export function resolvePlaceName(
  prev: PlaceState,
  rawName: unknown
): { name: string; replace: string | null } {
  const p = normalizePlaces(prev);
  const name = cleanPlaceName(rawName);
  if (!name) return { name: "", replace: null };
  if (p.known.includes(name)) return { name, replace: null };
  const longer = p.known.filter((k) => k.length > name.length && k.endsWith(name));
  if (longer.length === 1) return { name: longer[0], replace: null };
  const shorter = p.known.filter((k) => name.length > k.length && name.endsWith(k));
  if (shorter.length === 1) return { name, replace: shorter[0] };
  return { name, replace: null };
}

/** 登记一个「听说了 / 见到了」的地方：只进清单，不改当前位置 */
export function registerPlace(prev: PlaceState, rawName: unknown): PlaceState {
  const p = normalizePlaces(prev);
  const { name, replace } = resolvePlaceName(p, rawName);
  if (!name) return p;
  if (replace) {
    // 旧简称升级：清单只留长名，访问次数累加过去，当前位置也跟着改名
    const known = Array.from(new Set(p.known.map((k) => (k === replace ? name : k))));
    const visits = { ...p.visits };
    if (visits[replace]) {
      visits[name] = (visits[name] || 0) + visits[replace];
      delete visits[replace];
    }
    return {
      ...p,
      known: known.slice(0, MAX_KNOWN_PLACES),
      visits,
      ...(p.current === replace ? { current: name } : {}),
    };
  }
  if (p.known.includes(name)) return p;
  return { ...p, known: [...p.known, name].slice(-MAX_KNOWN_PLACES) };
}

export interface TravelResult {
  next: PlaceState;
  moved: boolean;
  isNew: boolean;
  from: string;
  to: string;
}

/** 走、去、往一类动词（判断"这句话是不是在说移动"） */
const TRAVEL_VERB = /(去|往|到|回|赶|进|赴|返|走进|进了|回到|赶往|动身|启程)/;
/** 否定在先：「我不去茶楼」不是移动。宁可漏判，不许把拒绝当成出发 */
const NEGATED_TRAVEL = /(不|别|没|未|无需|不必)(用|要|想|必|打算)?(去|往|到|回|赶|进|赴|返)/;

/**
 * 「玩家这句话是不是在往某处去」——是就返回那个地名，否则空串。
 *
 * 真机踩到的坑：玩家写「我出门往**三更茶楼**走，想打听漕帮的事」，
 * `extractDestination` 只认「去 / 前往 / 赶往」几个动词，不认「往 X 走」；
 * 而正文兜底（rescuePlaceFromNarrative）只在 current 空着时才设位置。
 * 结果：明明说了要去，地点账一动不动，一直停在「临江渡」——
 * 开放世界的「我在哪」不跟随，后面所有探索/据点/同地事件都跟着错位。
 *
 * 判据只看三件事，不看正文（不猜）：
 *   ① 有移动动词；② 句子里出现了**已知地名**（最长优先，避免「茶楼」抢「三更茶楼」）；
 *   ③ 不是否定句、且不是当前所在地。
 */
export function detectTravelIntent(text: string, placeNames: unknown[], current = ""): string {
  const raw = String(text ?? "");
  if (!raw) return "";
  if (NEGATED_TRAVEL.test(raw)) return "";
  if (!TRAVEL_VERB.test(raw)) return "";
  const here = cleanPlaceName(current);
  const cands = (placeNames || [])
    .map((n) => cleanPlaceName(n))
    .filter((n) => n.length >= 2 && n !== here);
  if (!cands.length) return "";
  // 最长优先：「三更茶楼」先于「茶楼」被认出来，账上才不会留一个同义格子
  const hit = [...new Set(cands)].sort((a, b) => b.length - a.length).find((n) => raw.includes(n));
  return hit || "";
}

/** 移动：改的是字段，不是往输入框里打一行字 */
export function travelTo(prev: PlaceState, rawName: unknown, round = 0): TravelResult {
  const p = normalizePlaces(prev);
  const { name: to, replace } = resolvePlaceName(p, rawName);
  if (!to) return { next: p, moved: false, isNew: false, from: p.current, to: "" };
  // 简称升级：清单里的旧名换成新名，访问次数带着走（否则地图上会留一个同义格子）
  const baseKnown = replace ? p.known.map((k) => (k === replace ? to : k)) : p.known;
  const baseVisits = { ...p.visits };
  if (replace && baseVisits[replace]) {
    baseVisits[to] = (baseVisits[to] || 0) + baseVisits[replace];
    delete baseVisits[replace];
  }
  const isNew = !baseKnown.includes(to);
  const known = isNew ? [...baseKnown, to].slice(-MAX_KNOWN_PLACES) : baseKnown;
  return {
    next: {
      current: to,
      known,
      visits: { ...baseVisits, [to]: (baseVisits[to] || 0) + 1 },
      ...(round > 0 ? { lastRound: round } : {}),
    },
    moved: p.current !== to,
    isNew,
    from: p.current,
    to,
  };
}

/** 给提示词用的一句话处境，不写任何世界常识 */
export function describePlaces(p: PlaceState): string {
  const s = normalizePlaces(p);
  const where = s.current ? `此刻在「${s.current}」` : "此刻所在不详";
  const others = s.known.filter((x) => x !== s.current);
  return others.length > 0
    ? `${where}；已知可去：${others.slice(0, 12).map((x) => `「${x}」`).join("、")}`
    : where;
}
