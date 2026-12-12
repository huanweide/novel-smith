/**
 * 本程线索 / 伏笔回收 —— 纯函数，零 IO
 *
 * 背景（第 18 项）：玩家跑完 4 轮，背包空、关系零，界面没有任何地方告诉他
 * 「这一程你到底留下了什么」。不是没留下，是没人替他数。这里做的是**盘点**，
 * 不是奖励：只读已有状态，不写、不猜、不补零。
 *
 * 背景（第 22 项）：引擎的因果种子（`causality`）一直和「推演」混在一起陈列，
 * 玩家看不出「我埋的那件事有没有回响」。`splitCausality` 只做一件事：
 * 按 `triggered` 把它拆成「埋着的」和「已经回响」两组，界面才好分节。
 *
 * 两条铁律：
 *   1. 判据写死在本文件里，界面不再各自解释一遍；
 *   2. 一条都没有就返回空数组 + 空串，绝不输出「本程一片空白」这种正确的废话。
 */

export interface ThreadItem {
  kind: "item" | "relation" | "place" | "fact" | "promise";
  text: string;
}

export interface SessionThreads {
  items: ThreadItem[];
  relations: ThreadItem[];
  places: ThreadItem[];
  facts: ThreadItem[];
  /** 总数（概览上就显示这个数） */
  total: number;
  /** 一条给人看的摘要：「本程留下 3 样东西、2 段关系、1 个地方」 */
  line: string;
}

/** 关系要够得着才算「留下」：|level| < 10 的点头之交不记 */
const RELATION_THRESHOLD = 10;

/** 「主角」是引擎给玩家物品的默认归属写法，和 playerName 一样算玩家 */
const PLAYER_ALIASES = ["主角"];

function isPlayerOwner(owner: string | undefined, playerName: string): boolean {
  const o = (owner ?? "").trim();
  // 空 owner：老存档/引擎默认写法的物品，归玩家（否则老档背包永远是 0）
  if (!o) return true;
  return o === playerName.trim() || PLAYER_ALIASES.includes(o);
}

/**
 * 从已有状态里盘出「本程」留下了什么。
 *
 * 判据：
 *  - 物品：只算 `owner` 是玩家（空 owner / 「主角」/ playerName 都算），
 *    早于 `sinceRound` 拿到的不算；
 *  - 关系：只算涉及玩家的，且 `|level| >= 10`（微小的不算「留下」）；
 *    关系没有轮次字段，按当前全量计——关系本来就是累计曲线；
 *  - 地点：`places.visited` 去重后的数量（空名忽略）；
 *  - 事实：只算 `importance` 是 `major` / `notable` 的事件，且轮次不早于
 *    `sinceRound`；没有重要性的普通事件不进「留下」清单。
 *
 * `sinceRound` 不传 = 整程都算。没有轮次记录（undefined）的条目按「本程」算，
 * 宁可多记一件，也不让玩家手里的东西凭空消失。
 */
export function collectThreads(input: {
  items?: Array<{ name: string; quantity?: number; owner?: string; acquiredRound?: number }>;
  relations?: Array<{ a: string; b: string; level: number }>;
  places?: { visited?: string[]; current?: string };
  events?: Array<{ text: string; round: number; importance?: string }>;
  playerName: string;
  /** 从第几轮开始算"本程"（这一章的开局轮） */
  sinceRound?: number;
}): SessionThreads {
  const player = (input.playerName || "").trim();
  const since = typeof input.sinceRound === "number" ? input.sinceRound : undefined;
  const inSession = (round: number | undefined) => since === undefined || round === undefined || round >= since;

  const items: ThreadItem[] = [];
  for (const it of input.items ?? []) {
    const name = (it?.name ?? "").trim();
    if (!name) continue;
    if (!isPlayerOwner(it.owner, player)) continue;
    if (!inSession(it.acquiredRound)) continue;
    const qty = typeof it.quantity === "number" && it.quantity > 1 ? ` ×${it.quantity}` : "";
    items.push({ kind: "item", text: `${name}${qty}` });
  }

  const relations: ThreadItem[] = [];
  for (const rel of input.relations ?? []) {
    if (!rel) continue;
    const a = (rel.a ?? "").trim();
    const b = (rel.b ?? "").trim();
    if (!player || (a !== player && b !== player)) continue;
    if (Math.abs(rel.level ?? 0) < RELATION_THRESHOLD) continue;
    const other = a === player ? b : a;
    if (!other) continue;
    const signed = rel.level > 0 ? `+${rel.level}` : String(rel.level);
    relations.push({ kind: "relation", text: `与${other}：${signed}` });
  }

  const seenPlaces = new Set<string>();
  const places: ThreadItem[] = [];
  for (const p of input.places?.visited ?? []) {
    const name = (p ?? "").trim();
    if (!name || seenPlaces.has(name)) continue;
    seenPlaces.add(name);
    places.push({ kind: "place", text: name });
  }

  const facts: ThreadItem[] = [];
  for (const ev of input.events ?? []) {
    if (!ev) continue;
    const text = (ev.text ?? "").trim();
    if (!text) continue;
    const important = ev.importance === "major" || ev.importance === "notable";
    if (!important) continue;
    if (!inSession(ev.round)) continue;
    facts.push({ kind: "fact", text });
  }

  const total = items.length + relations.length + places.length + facts.length;

  return {
    items,
    relations,
    places,
    facts,
    total,
    line: buildLine({ items: items.length, relations: relations.length, places: places.length, facts: facts.length }),
  };
}

/** 只拼接非零项；一条都没有就返回空串（不给玩家看「0 样东西」） */
function buildLine(counts: { items: number; relations: number; places: number; facts: number }): string {
  const parts: string[] = [];
  if (counts.items > 0) parts.push(`${counts.items} 样东西`);
  if (counts.relations > 0) parts.push(`${counts.relations} 段关系`);
  if (counts.places > 0) parts.push(`${counts.places} 个地方`);
  if (counts.facts > 0) parts.push(`${counts.facts} 条记下的事`);
  if (parts.length === 0) return "";
  return `本程留下 ${parts.join("、")}`;
}

/**
 * 把因果种子拆成两组：埋着还没回响的、已经回响的。
 * 只做分组与字段兜底，不改写、不排序——顺序交给陈列方。
 */
export function splitCausality(list: Array<{ subject: string; description?: string; plantedRound?: number; triggered?: boolean }>): {
  /** 还没回响的（埋着） */
  planted: Array<{ subject: string; description: string; plantedRound?: number }>;
  /** 已经回响的（兑现了） */
  paid: Array<{ subject: string; description: string; plantedRound?: number }>;
} {
  const planted: Array<{ subject: string; description: string; plantedRound?: number }> = [];
  const paid: Array<{ subject: string; description: string; plantedRound?: number }> = [];

  for (const seed of list ?? []) {
    if (!seed) continue;
    const subject = (seed.subject ?? "").trim();
    if (!subject) continue;
    const item = {
      subject,
      description: (seed.description ?? "").trim(),
      ...(typeof seed.plantedRound === "number" ? { plantedRound: seed.plantedRound } : {}),
    };
    if (seed.triggered) paid.push(item);
    else planted.push(item);
  }

  return { planted, paid };
}
