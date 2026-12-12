/**
 * 可点实体词典（2026-11-27）。
 *
 * 起因（用户原话）：「检索机制有问题，借鉴小说模式的卡片检索颜色机制，
 * 目前物品、人物等不能完美检索区分度」。
 *
 * 现状：正文里可点的名字全挤在一个数组里（实体 + 语义词 + 别名 + 背包 + 角色卡），
 * 渲染时统一朱色下划线——人和物长得一模一样，地点干脆没进名单（世界书里的地名不可点）。
 *
 * 这里做成一张「名字 → 类型」的表，渲染按类型上色 + 换线型（色与线双编码，
 * 不靠颜色一种通道区分）。优先级从低到高写入，后面的覆盖前面的：
 *   人物名单（最低，泛称多） < 世界书（有 category） < 会话实体（模型登记的） < 背包物品（最硬）
 */

export type HotspotKind = "character" | "place" | "item" | "faction" | "other";

export interface HotspotSource {
  /** 会话实体：type 是英文枚举 character / location / faction / creature / item */
  entities?: Array<{ name?: string; type?: string }>;
  /** 背包物品（最硬：确实在身上的东西） */
  items?: Array<{ name?: string }>;
  /** 人物名单：角色卡 + 语义检测 + 归组后的别名 */
  characters?: string[];
  /** 世界书条目：category 决定类型，keys 是触发词（简称也一并进表） */
  lore?: Array<{ title?: string; category?: string; keys?: unknown }>;
}

/** 世界书 category → 可点类型；没列的一律 other（历史/文化/力量体系这些不是"东西"） */
const LORE_KIND: Record<string, HotspotKind> = {
  geography: "place",
  location: "place",
  place: "place",
  item: "item",
  faction: "faction",
  organization: "faction",
  creature: "character",
  character: "character",
};

const ENTITY_KIND: Record<string, HotspotKind> = {
  character: "character",
  creature: "character",
  location: "place",
  place: "place",
  item: "item",
  faction: "faction",
};

/** 两字以下不参与（"他""那"这类会满屏误标）；纯数字与标点也排除 */
export function isHotspotWorthy(name: unknown): name is string {
  if (typeof name !== "string") return false;
  const n = name.trim();
  if (n.length < 2 || n.length > 12) return false;
  if (/^[\d\s.。,，、；;：:！!？?·—–\-]+$/.test(n)) return false;
  return true;
}

export function buildHotspotIndex(src: HotspotSource): Map<string, HotspotKind> {
  const out = new Map<string, HotspotKind>();
  const put = (name: unknown, kind: HotspotKind) => {
    if (!isHotspotWorthy(name)) return;
    out.set((name as string).trim(), kind);
  };

  // 1. 人物名单（最低优先）
  for (const n of src.characters || []) put(n, "character");

  // 2. 世界书：标题 + 触发词都进表（简称也能点）
  for (const l of src.lore || []) {
    const catKind = LORE_KIND[String(l?.category || "")];
    const { head, name, prefixKind } = splitLoreTitle(String(l?.title || ""));
    // 有 category 用 category；没有就按标题前缀推（很多项目用「势力人群 · 三层皮」的命名法）
    const kind = catKind || prefixKind || "other";
    put(l?.title, kind);
    // 带前缀的长标题本身超过长度上限会被过滤，真正能点的是「· 」后面那个名字
    if (name && name !== head) put(name, kind);
    const keys = Array.isArray(l?.keys) ? (l.keys as unknown[]) : [];
    for (const k of keys) put(k, kind);
  }

  // 3. 会话实体（模型这一局登记的，比世界书更贴当下）
  for (const e of src.entities || []) {
    const kind = ENTITY_KIND[String(e?.type || "")] || "other";
    put(e?.name, kind);
  }

  // 4. 背包物品（最高：身上确实有的东西）
  for (const it of src.items || []) put(it?.name, "item");

  return out;
}

/**
 * 标题里的分组前缀（2026-11-27）。
 *
 * 真机：「势力人群 · 三垣江湖」「力量与代价 · 天机斗衡」——107 条世界书全是这种写法，
 * 而 category 是空的、keys 也没有。结果整本书没有一个可点的地名/势力，
 * 正文里 57 个热点全是同一个人名。这里把前缀拆出来当类型线索，
 * 「· 」后面那段才是真正能点的名字。
 */
const PREFIX_KIND: Array<{ re: RegExp; kind: HotspotKind }> = [
  { re: /^(势力|门派|组织|帮派|家族|阵营)/, kind: "faction" },
  { re: /^(地理|地点|地方|地图|城池|山川|风物)/, kind: "place" },
  { re: /^(物品|道具|器物|兵器|丹药|法宝)/, kind: "item" },
  { re: /^(人物|角色|主角|配角)/, kind: "character" },
];

export function splitLoreTitle(raw: string): {
  head: string;
  name: string;
  prefixKind?: HotspotKind;
} {
  const t = (raw || "").trim();
  const m = /^(.{2,8})\s*[·・|｜]\s*(.+)$/.exec(t);
  if (!m) return { head: t, name: t };
  const prefix = m[1].trim();
  const name = m[2].trim();
  const hit = PREFIX_KIND.find((p) => p.re.test(prefix));
  return { head: prefix, name, ...(hit ? { prefixKind: hit.kind } : {}) };
}

/** 渲染用：按名字长度降序（短名不抢先命中），只留参与渲染的 */
export function hotspotNamesByLength(index: Map<string, HotspotKind>): string[] {
  return [...index.keys()].sort((a, b) => b.length - a.length);
}

/** 类型的中文标签（title 与无障碍用） */
export const HOTSPOT_LABEL: Record<HotspotKind, string> = {
  character: "人物",
  place: "地点",
  item: "物品",
  faction: "势力",
  other: "设定",
};
