/**
 * 世界素材池 · 把「作者已经写好的东西」变成游戏本能用的世界卡
 *
 * 缘起（2026-11-28 真机）：游戏本建好之后，世界卡里空荡荡——玩家明明在小说项目里
 * 写了人族、地理、势力、货币，进游戏却一条都不在。不是没写，是**没人搬**：
 * 素材躺在 `sourceSnapshot` 里，账本的 `worldCards` 从来只有游玩中自动登记的几条。
 * 于是「世界卡」这一栏看起来像个要玩家自己填的空表。
 *
 * 本文件只做一件事：给定作者已写好的素材（世界书条目 / 结构化表格行），
 * 产出一批可以直接进账本的世界卡。它不读库、不调模型、不写库——纯函数，可单测。
 *
 * ── 三条判据（都不是"能放就放"）────────────────────────────────
 * 1. **常驻只给世界骨相**：depth≤2 每轮都进提示词，位置有限（一轮最多 14 条）。
 *    地理/势力/种族/力量体系/法则/货币/物理这几类，玩家不提也在影响叙述；
 *    功法、物品、人物关系、历史、文化必须提到才带。
 * 2. **同名按标题去重，世界书条目优先于表格行**：同一个「裴钧」在世界书里有传记、
 *    在人物表里有一行住址——传记信息量大，留它；表格那行只用来补空缺。
 * 3. **常驻总量封顶**：继承来的设定动辄几十条骨相，全设常驻等于前 14 条永远霸屏，
 *    后面的一辈子进不来（静默失效的经典形态）。超出的降为触发，不丢。
 */

import { ALL_WORLD_CATEGORIES, type WorldCategory } from "@/lib/world-category-classifier";
import { suggestCategory } from "./narrative/worldcard";
import { WORLD_SETUP_LABELS } from "./world-setup";
import type { SagaWorldCard } from "./narrative/types";

/** 作者已写好的素材（形状刻意贴 LorebookEntry / LoreTable，方便直接传库里的行） */
export interface MaterialLore {
  title?: string;
  content?: string;
  category?: string;
  keys?: unknown;
  depth?: number;
  insertionOrder?: number;
}

export interface MaterialTableColumn {
  key?: string;
  label?: string;
}

export interface MaterialTable {
  name?: string;
  key?: string;
  category?: string;
  columns?: unknown;
  rows?: unknown;
}

export interface MaterialBundle {
  lore?: MaterialLore[];
  tables?: MaterialTable[];
}

/** 世界的骨相：玩家不提，它也在影响这一句怎么写 */
export const BACKBONE_CATEGORIES: ReadonlySet<WorldCategory> = new Set<WorldCategory>([
  "geography", // 地图、地名——"此刻在哪"全靠它
  "faction", // 谁在这片地方说了算
  "creature", // 种族（人族/妖族…）
  "magic_system", // 力量体系
  "fate_system", // 命运体系
  "law", // 规则法则
  "currency", // 货币——不说"银子"也会用到
  "physics", // 物理
]);

/** 常驻名额上限（触发位还要留给"这轮真提到了"的卡） */
export const RESIDENT_QUOTA = 12;

/** 一次继承的条数软上限：跟 NARRATIVE_CAPS.worldCards 一致，超了要报出来，不静默吞 */
export const MAX_IMPORT = 400;

/** 表格里不算"实体"的表类：属性表、时间线是给填表引擎用的，转成卡只会稀释语义 */
const SKIP_TABLE_CATEGORIES = new Set(["attribute", "timeline"]);

/** LoreTable.category → 引擎实体类型（交给 suggestCategory 归到 15 类） */
const TABLE_ENTITY_TYPE: Record<string, string> = {
  person: "character",
  place: "location",
  item: "item",
  faction: "faction",
  creature: "creature",
};

const IDENTITY_KEYS = ["name", "名称", "名字", "title", "姓名", "称谓"];

function str(v: unknown, max = 500): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/**
 * 小说侧的词条分类 → 游戏本 15 类。
 *
 * 真机踩到（2026-11-28）：三垣江湖的 20 条世界书里，「三垣江湖总纲」的 category 是
 * `worldview`、「货币与稀缺资源」是 `economy`、「核心冲突与主线」是 `plot`——
 * 这三个都不在 15 类白名单里，一律落到 `custom`。于是**最该每轮都在的总纲**
 * 变成了"提到才带"，而玩家根本不会在正文里写"三垣江湖总纲"这五个字。
 *
 * 这不是数据脏，是两套分类本来就不一样：小说侧按"这条设定是干嘛的"分，
 * 游戏本按"这条设定是什么"分。中间必须有一道翻译，而不是当成非法值丢掉。
 */
const CATEGORY_ALIAS: Record<string, WorldCategory> = {
  worldview: "law", // 世界总纲＝这个世界的法则，骨相，常驻
  economy: "currency", // 经济与稀缺资源 → 货币体系
  plot: "custom", // 主线剧情不是世界设定，别让它冒充骨相
  story_progression: "custom",
  style: "custom",
  character: "character_relationship",
  person: "character_relationship",
  place: "geography",
  location: "geography",
  geo: "geography",
  race: "creature",
  power_system: "magic_system",
  technique_system: "technique",
};

function normCategory(raw: unknown): WorldCategory {
  const s = typeof raw === "string" ? raw.trim() : "";
  if ((ALL_WORLD_CATEGORIES as readonly string[]).includes(s)) return s as WorldCategory;
  return CATEGORY_ALIAS[s] || "custom";
}

/**
 * 设定分组名 → 世界卡类别（2026-11-30）。
 *
 * 用户：「世界卡 包括物品都需要有对应，**不能乱**」。
 * 真机 107 条素材，`category` 全是空的、标题全是「分组名 · 具体名字」，
 * 于是 `cardsFromMaterials` 一律按 custom 收——107 张卡全堆在「自定义」，
 * 势力、地理、力量体系、旧事混成一坨。这就是"乱"。
 *
 * 为什么这里可以写映射：这些分组名不是任意数据，是**游戏本设定流程自己定的九项**
 * （`WORLD_SETUP_LABELS` 是正本）。用它的值当键，标签改了自动跟，不会两处漂。
 */
const SETUP_HEAD_CATEGORY: Record<string, WorldCategory> = {
  [WORLD_SETUP_LABELS.factions]: "faction",
  [WORLD_SETUP_LABELS.map]: "geography",
  [WORLD_SETUP_LABELS.power_system]: "magic_system",
  [WORLD_SETUP_LABELS.worldview]: "law",
  [WORLD_SETUP_LABELS.plot_thread]: "history",
};

/**
 * 一条世界书素材该归哪一类。
 *
 * 三级：作者写了分类就用它 → 标题前缀是九项分组名就按分组 → 分类器按标题猜。
 * 三级都不中才 custom。**绝不因为"没写分类"就直接塞 custom**——
 * 那是把判断责任推给玩家：他要在一百多张卡的堆里自己找。
 */
function categoryFromLore(l: { title?: unknown; category?: unknown }): WorldCategory {
  const raw = typeof l.category === "string" ? l.category.trim() : "";
  if (raw) {
    const explicit = normCategory(raw);
    if (explicit !== "custom") return explicit;
  }
  const title = typeof l.title === "string" ? l.title.trim() : "";
  if (!title) return "custom";

  const head = title.split(/[·・|｜]/)[0]?.trim() || "";
  const byHead = SETUP_HEAD_CATEGORY[head];
  if (byHead) return byHead;

  const guessed = normCategory(suggestCategory(title));
  if (guessed !== "custom") return guessed;

  /** 去掉分组前缀再猜一次：「力量与代价 · 纸鸢会」——干扰在前缀，不在名字 */
  const tail = title.split(/[·・|｜]/).slice(1).join("·").trim();
  if (tail && tail !== title) return normCategory(suggestCategory(tail));
  return "custom";
}

/** 关键词：去空、去 <2 字的短词、去重、封顶 6 个 */
function normKeys(raw: unknown, fallbackTitle: string): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const keys = [...new Set(
    list.map((k) => (typeof k === "string" ? k.trim() : "")).filter((k) => k.length >= 2),
  )].slice(0, 6);
  return keys.length ? keys : [fallbackTitle];
}

/** 确定性 id：同一条素材反复继承不会变成两张卡 */
function materialId(title: string): string {
  let h = 0;
  const s = `import:${title}`;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `wc_import_${(h >>> 0).toString(36)}`;
}

/**
 * 这条素材该常驻还是触发。
 * 原 depth ≤2 说明作者在小说侧就标了"常驻"，但游戏本里只有骨相配常驻；
 * 一条讲"青锋剑"的物品设定每轮都带，就是在烧位置。
 */
/**
 * 这条素材该常驻还是触发。
 *
 * 判据只看一件事：**它是不是世界骨相**（地理/势力/种族/力量体系/法则/货币/物理）。
 * 骨相每轮都带，除非作者明确标了 4（"深层背景，别常驻"）。
 *
 * 为什么不用"原 depth ≤2 才算作者愿意"（2026-11-28 真机推翻了这一版）：
 * 库里 20 条世界书的 depth **全是默认的 3**——作者从没选过这个字段。
 * 按那个判据，一条常驻都没有；玩家说「往东走」时一个专有名词都命中不了，
 * 世界设定全军覆没。默认值不能当作者的意愿读。
 */
function depthOf(category: WorldCategory, originalDepth: unknown): number {
  const explicit = typeof originalDepth === "number" ? Math.trunc(originalDepth) : null;
  if (BACKBONE_CATEGORIES.has(category)) {
    if (explicit === 4) return 4;
    return 2;
  }
  if (explicit !== null) return Math.max(3, Math.min(4, explicit));
  return 3;
}

/**
 * 修已经落库的错分类卡（2026-11-30）。
 *
 * 补搬先上线、分类后修，中间那批卡是真的进库了——真机 107 张全 custom。
 * 不修的话，玩家打开世界工作台看到的仍然是「自定义 107」，等于这次修复没发生。
 *
 * 只动 `source: "import"` 且 `category === "custom"` 的卡：
 *   · 玩家自己建的卡（source 不是 import）一个字不碰；
 *   · 已经有明确分类的卡也不碰——那是作者或分类器给过的答案。
 */
export function repairImportedCategories(cards: SagaWorldCard[]): {
  cards: SagaWorldCard[];
  changed: number;
} {
  let changed = 0;
  const out = (Array.isArray(cards) ? cards : []).map((c) => {
    if (!c || c.source !== "import" || c.category !== "custom") return c;
    const cat = categoryFromLore({ title: c.title, category: c.category });
    if (cat === "custom") return c;
    changed++;
    return { ...c, category: cat, depth: depthOf(cat, c.depth) };
  });
  return { cards: out, changed };
}

/** 表格行 → 一句可读的设定正文（列名：值 · 列名：值） */
function rowToContent(
  row: Record<string, unknown>,
  columns: MaterialTableColumn[],
  identityKey: string,
): string {
  const parts: string[] = [];
  for (const col of columns) {
    const key = String(col?.key || "");
    if (!key || key === identityKey) continue;
    const v = row[key];
    if (v == null || v === "") continue;
    const text = typeof v === "string" ? v.trim() : String(v);
    if (!text || text === "0") continue;
    const label = String(col?.label || key);
    parts.push(`${label}：${text}`);
  }
  return parts.join(" · ").slice(0, 500);
}

/** 从表格一行取"这一行是谁"的列：优先 name 类，其次第一列 */
function identityOf(
  row: Record<string, unknown>,
  columns: MaterialTableColumn[],
): { key: string; value: string } {
  for (const want of IDENTITY_KEYS) {
    const col = columns.find((c) => String(c?.key || "") === want);
    if (col) {
      const v = str(row[String(col.key)], 40);
      if (v) return { key: String(col.key), value: v };
    }
  }
  for (const col of columns) {
    const key = String(col?.key || "");
    if (!key || key === "row_id") continue;
    const v = str(row[key], 40);
    if (v) return { key, value: v };
  }
  return { key: "", value: "" };
}

function columnsOf(raw: unknown): MaterialTableColumn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c: any) => ({ key: String(c?.key || ""), label: String(c?.label || c?.key || "") }))
    .filter((c) => !!c.key);
}

/** 世界书条目 → 卡（一条一条，不做任何合并） */
function cardFromLore(l: MaterialLore, round: number): SagaWorldCard | null {
  const title = str(l.title, 120);
  if (title.length < 2) return null;
  // 分类不能只看 category 字段：探讨生成的素材常常只有 title+content
  const category = categoryFromLore(l);
  return {
    id: materialId(title),
    title,
    category,
    keys: normKeys(l.keys, title),
    content: str(l.content, 500),
    depth: depthOf(category, l.depth),
    enabled: true,
    // 作者已经确认过的东西不需要玩家再点一遍确认——那是 60 次无意义的点击
    reviewStatus: "approved",
    createdRound: round,
    source: "import",
  };
}

/** 表格行 → 卡（一行一个实体） */
function cardsFromTable(t: MaterialTable, round: number): SagaWorldCard[] {
  const tableCat = String(t?.category || "").trim();
  if (SKIP_TABLE_CATEGORIES.has(tableCat)) return [];
  const columns = columnsOf(t?.columns);
  const rows = Array.isArray(t?.rows) ? (t.rows as Record<string, unknown>[]) : [];
  if (!columns.length || !rows.length) return [];

  const entityType = TABLE_ENTITY_TYPE[tableCat];
  const out: SagaWorldCard[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const idn = identityOf(row, columns);
    if (!idn.value || idn.value.length < 2) continue;
    const content = rowToContent(row, columns, idn.key);
    const category = entityType
      ? normCategory(suggestCategory(idn.value, entityType))
      : normCategory(suggestCategory(idn.value));
    out.push({
      id: materialId(idn.value),
      title: idn.value.slice(0, 120),
      category,
      keys: normKeys([idn.value], idn.value),
      content,
      // 表格行是"一行档案"，信息量不如一本传记——一律触发
      depth: 3,
      enabled: true,
      reviewStatus: "approved",
      createdRound: round,
      source: "import",
    });
  }
  return out;
}

export interface ImportStats {
  /** 实际产出的卡数（去重后） */
  total: number;
  fromLore: number;
  fromTables: number;
  /** 因为同名被并掉的 */
  duplicated: number;
  /** 因为常驻名额已满而降为触发的 */
  demoted: number;
  /** 超过 MAX_IMPORT 被挡下的 */
  truncated: number;
}

/**
 * 素材 → 世界卡（按标题去重，世界书条目优先）。
 *
 * 顺序：先把世界书条目按原优先级排好（insertionOrder 大的靠前），再补表格行。
 * 同名时先到者胜——所以世界书条目赢。
 */
export function cardsFromMaterials(
  bundle: MaterialBundle | null | undefined,
  opts: { round?: number } = {},
): { cards: SagaWorldCard[]; stats: ImportStats } {
  const round = opts.round ?? 0;
  const stats: ImportStats = {
    total: 0, fromLore: 0, fromTables: 0, duplicated: 0, demoted: 0, truncated: 0,
  };
  if (!bundle) return { cards: [], stats };

  const lore = Array.isArray(bundle.lore) ? [...bundle.lore] : [];
  // 小说侧已有优先级：insertionOrder 越大越靠前（0-100）
  lore.sort((a, b) => (Number(b?.insertionOrder) || 50) - (Number(a?.insertionOrder) || 50));

  const seen = new Set<string>();
  const cards: SagaWorldCard[] = [];
  const push = (c: SagaWorldCard | null, kind: "lore" | "table") => {
    if (!c) return;
    const key = c.title.trim().toLowerCase();
    if (seen.has(key)) {
      stats.duplicated++;
      return;
    }
    seen.add(key);
    cards.push(c);
    if (kind === "lore") stats.fromLore++;
    else stats.fromTables++;
  };

  for (const l of lore) push(cardFromLore(l || {}, round), "lore");
  for (const t of Array.isArray(bundle.tables) ? bundle.tables : []) {
    for (const c of cardsFromTable(t || {}, round)) push(c, "table");
  }

  // 常驻名额：骨相优先（顺序已由 lore 优先级定好），超出的降为触发。
  // 不降的话，前 14 条常驻会永远占满每一轮的注入位（真实存在的静默失效）。
  let resident = 0;
  for (const c of cards) {
    if (c.depth > 2) continue;
    resident++;
    if (resident > RESIDENT_QUOTA) {
      c.depth = 3;
      stats.demoted++;
    }
  }

  const kept = cards.slice(0, MAX_IMPORT);
  stats.truncated = cards.length - kept.length;
  stats.total = kept.length;
  return { cards: kept, stats };
}

/**
 * 合并进已有账本：幂等、只补空白。
 *
 * "再导一次"必须能安全重复点——玩家可能改过某张卡的正文、调过深度。
 * 规则：同名已存在 → 正文空就填、关键词缺就补，别的一概不动；不存在 → 追加。
 */
export function mergeMaterials(
  existing: SagaWorldCard[],
  incoming: SagaWorldCard[],
): { cards: SagaWorldCard[]; added: number; filled: number; stats: ImportStats } {
  const base = Array.isArray(existing) ? existing : [];
  const byTitle = new Map<string, SagaWorldCard>();
  for (const c of base) byTitle.set(String(c?.title || "").trim().toLowerCase(), c);

  const cards = [...base];
  let added = 0;
  let filled = 0;
  const stats: ImportStats = {
    total: incoming.length, fromLore: 0, fromTables: 0, duplicated: 0, demoted: 0, truncated: 0,
  };

  for (const inc of incoming || []) {
    const key = String(inc?.title || "").trim().toLowerCase();
    if (!key) continue;
    const hit = byTitle.get(key);
    if (!hit) {
      cards.push(inc);
      byTitle.set(key, inc);
      added++;
      continue;
    }
    stats.duplicated++;
    const idx = cards.findIndex((c) => c === hit);
    if (idx < 0) continue;
    const next = { ...cards[idx] };
    // 先记住"原来是不是空壳"：后面一补正文，这个判断就永远为假了
    const wasBlank = !String(next.content || "").trim();
    let touched = false;
    if (wasBlank && String(inc.content || "").trim()) {
      next.content = inc.content;
      touched = true;
    }
    /**
     * 自动登记的空壳卡不该占着名字（2026-11-28 自查）。
     *
     * 真机场景：玩到第 30 轮，"裴钧"早被引擎登记成一张一句话的 entity 卡；
     * 玩家点「再导一次」，作者写的那份传记进不来——因为同名已存在，而"只补空白"只在
     * **正文为空**时才填。于是一句"北境第一"永远压着三百字的传记，玩家还以为导入失败了。
     *
     * 判据保守：只在"引擎登记 + 原正文很短"时让素材覆盖。
     * 玩家手改过的卡（哪怕 source 还是 entity）正文一般不会短到 40 字以内，
     * 拿这个当下限，比给卡加一个"谁改过"的字段便宜得多。
     */
    const AUTO_SOURCES = new Set(["entity", "item", "title"]);
    const incBody = String(inc.content || "").trim();
    if (
      AUTO_SOURCES.has(next.source)
      && String(next.content || "").trim().length < 40
      && incBody.length > String(next.content || "").trim().length
    ) {
      next.content = incBody;
      next.category = inc.category;
      next.keys = inc.keys;
      next.source = "import";
      next.reviewStatus = "approved";
      touched = true;
    }
    const keys = Array.isArray(next.keys) ? next.keys.filter((k) => typeof k === "string" && k.trim()) : [];
    const onlyTitle = keys.length <= 1 && keys[0] === next.title;
    const incKeys = Array.isArray(inc.keys) ? inc.keys.filter((k) => typeof k === "string" && k.length >= 2) : [];
    if (onlyTitle && incKeys.length > 1) {
      next.keys = [...new Set([...keys, ...incKeys])].slice(0, 6);
      touched = true;
    }
    // 自动登记来的空壳卡（pending 且原本没正文）被素材补上时，素材是作者写的，可信——
    // 但只在"原来就是空的"时升级，不偷偷把玩家已经写过的东西换掉、也不帮他做确认决定。
    if (next.reviewStatus === "pending" && wasBlank && String(next.content || "").trim()) {
      next.reviewStatus = "approved";
      touched = true;
    }
    if (touched) {
      cards[idx] = next;
      filled++;
    }
  }

  return { cards, added, filled, stats };
}
