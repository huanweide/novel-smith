/**
 * 世界卡 · 15 类 / 自动归类 / 待审闸门
 *
 * 抄 `LorebookEntry`（schema.prisma:173-205）+ `world-category-classifier.ts`
 * 的 15 类白名单与确定性分类器 + `WorldPanel` 的「待审→已确认」闸门。
 *
 * 关键取舍（贴游戏本「受限永远低于自由」）：
 *   · 分类器只做**归类建议**，不改 world 状态、不判定「这个东西能不能存在」；
 *   · 自动登记的世界卡默认 `reviewStatus: "pending"`，不进提示词——
 *     避免 AI 随口一句名词就悄悄变成「世界设定」污染后续叙事；
 *   · 玩家在「世界」页签点确认，才 approved 并注入上下文。
 *
 * 「山卡」在本项目里不存在独立表：山门/宗门由分类器归 faction，山脉/秘境归 geography。
 */

import {
  ALL_WORLD_CATEGORIES,
  WORLD_CATEGORY_LABELS,
  classifyWorldCategory,
  type WorldCategory,
} from "@/lib/world-category-classifier";
import type { GameEntity } from "../types";
import type { SagaWorldCard } from "./types";

export { ALL_WORLD_CATEGORIES, WORLD_CATEGORY_LABELS };

/**
 * 一张卡正文的字数上限（2026-11-29 从 500 提到 1200）。
 * 势力这类要写「类型 / 宗旨 / 区域 / 人物 / 特殊 / 关系 / 处境」七段，500 字写不下。
 * 注入侧不受影响：提示词里每条仍只取前 80 字，卡本体是给作者和玩家看的。
 */
export const CARD_CONTENT_CAP = 1200;

/** 引擎实体类型 → 15 类（抄 entity-auto-creator.ts:23-43 的映射，不 import 以避开 prisma 依赖） */
const ENTITY_TYPE_MAP: Record<string, WorldCategory> = {
  character: "character_relationship",
  location: "geography",
  faction: "faction",
  item: "item",
  technique: "technique",
  creature: "creature",
  other: "custom",
};

/** 给一个名字建议世界卡分类：先按实体类型，无法判定时交给确定性关键词分类器 */
export function suggestCategory(name: string, entityType?: string): WorldCategory {
  const mapped = entityType ? ENTITY_TYPE_MAP[entityType] : undefined;
  if (mapped && mapped !== "custom") return mapped;
  const r = classifyWorldCategory(name || "");
  if (r.category && ALL_WORLD_CATEGORIES.includes(r.category)) return r.category;
  return mapped || "custom";
}

function cardId(source: string, title: string): string {
  // 确定性 id：同名不重复登记，重放同一轮也幂等
  let h = 0;
  const s = `${source}:${title}`;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `wc_${source}_${(h >>> 0).toString(36)}`;
}

const STOP_TITLES = new Set(["", "无", "未知", "主角", "玩家"]);

/** 自动登记一张世界卡（幂等：同 source+title 已存在则不重复） */
export function registerCard(
  cards: SagaWorldCard[],
  input: {
    title: string;
    category?: WorldCategory;
    entityType?: string;
    content?: string;
    depth?: number;
    source: SagaWorldCard["source"];
    round: number;
    approved?: boolean;
  },
): { cards: SagaWorldCard[]; added: SagaWorldCard | null } {
  const title = (input.title || "").trim().slice(0, 120);
  if (!title || STOP_TITLES.has(title) || title.length < 2) {
    return { cards: cards || [], added: null };
  }
  const id = cardId(input.source, title);
  if ((cards || []).some((c) => c.id === id)) return { cards: cards || [], added: null };
  /**
   * 同名只留一条（2026-11-30 真跑抓到）。
   *
   * 原来的幂等只按 id（`source:title`）判，于是同一件东西会有两条：
   * 物品词条那条走 `upsertItemCard`（`wc_item_…`，已过审），
   * 实体自动登记这条走 `wc_entity_…`（待审）——界面上「旧布裹着的长刀」出现两次，
   * 「老黄」也一样（作者卡 + 引擎立卡）。
   *
   * 用户口径是「世界卡不是一堆吗，不能乱」。所以判据从"id 不重复"收紧到
   * **"同名不重复"**：谁先来的归谁，后来的不建——要改就改那一张。
   */
  if ((cards || []).some((c) => String(c.title || "").trim() === title)) {
    return { cards: cards || [], added: null };
  }
  const card: SagaWorldCard = {
    id,
    title,
    category: input.category || suggestCategory(title, input.entityType),
    keys: [title],
    content: (input.content || "").trim().slice(0, CARD_CONTENT_CAP),
    // 玩家亲手写进「设定」的东西是世界观地基——默认常驻（2）；
    // 引擎自动登记的（实体/物品）默认关键词触发（3），免得一局下来 prompt 被杂物塞满。
    depth: input.depth ?? (input.source === "player" ? 2 : 3),
    enabled: true,
    reviewStatus: input.approved ? "approved" : "pending",
    createdRound: input.round,
    source: input.source,
  };
  return { cards: [...(cards || []), card], added: card };
}

/** 一批实体自动登记（去重 + 逐条给出新增，供浮体用） */
export function registerEntities(
  cards: SagaWorldCard[],
  entities: GameEntity[],
  round: number,
): { cards: SagaWorldCard[]; added: SagaWorldCard[] } {
  let next = cards || [];
  const added: SagaWorldCard[] = [];
  for (const e of entities || []) {
    const r = registerCard(next, {
      title: e?.name || "",
      entityType: e?.type,
      content: e?.description,
      source: "entity",
      round,
    });
    next = r.cards;
    if (r.added) added.push(r.added);
  }
  return { cards: next, added };
}

/** 确认 / 启用 / 停用 / 改分类（玩家在「世界」页签操作） */
export function patchCard(
  cards: SagaWorldCard[],
  id: string,
  patch: Partial<
    Pick<
      SagaWorldCard,
      | "title"
      | "category"
      | "content"
      | "depth"
      | "enabled"
      | "reviewStatus"
      | "keys"
      // 物品词条（2026-11-30）：外观填表、改名留下的旧名、生图版本
      | "appearance"
      | "aliases"
      | "avatarVersion"
      | "vital"
    >
  >,
): SagaWorldCard[] {
  return (cards || []).map((c) => {
    if (c.id !== id) return c;
    const next = { ...c };
    if (typeof patch.title === "string" && patch.title.trim()) next.title = patch.title.trim().slice(0, 120);
    if (patch.category && ALL_WORLD_CATEGORIES.includes(patch.category)) next.category = patch.category;
    if (typeof patch.content === "string") next.content = patch.content.trim().slice(0, CARD_CONTENT_CAP);
    if (typeof patch.depth === "number") next.depth = Math.max(0, Math.min(4, Math.trunc(patch.depth)));
    // keys（2026-11-26）：触发卡靠它命中；去掉空串与超短词，最多 8 个
    if (Array.isArray(patch.keys)) {
      const keys = [...new Set(patch.keys.map((k) => String(k || "").trim()).filter((k) => k.length >= 2))].slice(0, 8);
      next.keys = keys.length ? keys : [next.title];
    }
    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (patch.reviewStatus === "pending" || patch.reviewStatus === "approved") next.reviewStatus = patch.reviewStatus;
    // 物品外观：空对象等于"清空"，所以按"有键"判断，不按 truthy
    if (patch.appearance && typeof patch.appearance === "object") {
      const ap: NonNullable<SagaWorldCard["appearance"]> = {};
      for (const k of ["form", "material", "look", "marks", "state"] as const) {
        const v = String((patch.appearance as Record<string, unknown>)[k] ?? "").trim().slice(0, 40);
        if (v) ap[k] = v;
      }
      next.appearance = ap;
    }
    if (Array.isArray(patch.aliases)) {
      next.aliases = [...new Set(patch.aliases.map((a) => String(a || "").trim()).filter(Boolean))].slice(-6);
    }
    if (typeof patch.avatarVersion === "number") {
      next.avatarVersion = Math.max(0, Math.trunc(patch.avatarVersion));
    }
    if (typeof patch.vital === "boolean") next.vital = patch.vital;
    return next;
  });
}

/** 按 15 类分组（抄 WorldPanel 的板块视图，空类也保留，好让玩家看见全貌） */
export function groupCardsByCategory(cards: SagaWorldCard[]): Array<{
  category: WorldCategory;
  label: string;
  cards: SagaWorldCard[];
}> {
  return ALL_WORLD_CATEGORIES.map((category) => ({
    category,
    label: WORLD_CATEGORY_LABELS[category],
    cards: (cards || []).filter((c) => c.category === category),
  }));
}

/** 只取已确认且启用的卡（给提示词注入用），按 depth 升序（常驻优先） */
export function approvedCards(cards: SagaWorldCard[]): SagaWorldCard[] {
  return (cards || [])
    .filter((c) => c.reviewStatus === "approved" && c.enabled)
    .sort((a, b) => a.depth - b.depth || a.createdRound - b.createdRound);
}

/** 任何"有名字、有关键词、有深度"的设定条目——世界卡与小说世界书条目都满足 */
export interface DepthKeyItem {
  title: string;
  keys?: unknown;
  depth?: number;
}

/** 这条的 keys/title 有没有在本轮文本里出现（长度 <2 的短词不算，误命中太高） */
export function hitsText(item: DepthKeyItem, text: string): boolean {
  const words = [item.title, ...(Array.isArray(item.keys) ? (item.keys as string[]) : [])]
    .map((k) => (k || "").trim())
    .filter((k) => k.length >= 2);
  return words.some((k) => text.includes(k));
}

/**
 * 实体类型 → 是否常驻（2026-12-03，借 universal-lorebook-creator 的 constant 决策）。
 *
 * 只取它最保守的一条：**类型决定要不要每轮都在**。它那套 position 0-4 / order 六档
 * 没有可对照的实现（那个仓库只有一份 md、零测试），不引。
 *
 * 判据：忘了就会写错的「世界如何运转」，必须常驻——力量体系、律令、规则。
 * 具体的人、势力、物品都是「提到才该出现」，常驻反而挤掉本轮真正相关的那条。
 * geography 刻意不常驻：开局另有一段「地理全带」的旁路，重复常驻会把 15 条预算吃光
 * （一本百万字的小说光地理就能有几十条）。
 *
 * 只在 depth 仍是默认值 3 时生效——作者手调过 0/1/2/4 的一律尊重他的选择。
 */
const RESIDENT_CATEGORIES = new Set(["law", "rule", "power", "magic_system", "system"]);

export function loreResidentDepth(category?: string | null): number {
  const c = String(category ?? "").trim().toLowerCase();
  return RESIDENT_CATEGORIES.has(c) ? 2 : 3;
}

/** 把「类型默认值」折算进 depth：显式设置过（≠3）的不动 */
export function withLoreDepth<T extends { category?: unknown; depth?: unknown }>(item: T): T & { depth: number } {
  const depth = typeof item.depth === "number" && item.depth !== 3 ? item.depth : loreResidentDepth(String(item.category ?? ""));
  return { ...item, depth };
}

/**
 * 通用选卡：常驻（depth ≤ residentDepth）全带 + 触发（depth 更高且命中文本）带，封顶 max。
 *
 * **为什么是泛型而不是给世界卡和世界书各写一份**（2026-11-27）：
 * 游戏本（SagaWorldCard）与小说世界书（LorebookEntry）是两张表，但"什么时候该把一条设定
 * 塞进提示词"这件事是同一件事。分别写两份的结果是本轮修了游戏本、小说章节游戏仍裸灌 15 条。
 * 调用方只负责"先按自己的顺序排好"（世界书按 insertionOrder 降序，世界卡按 depth+轮次）。
 *
 * 缺省 depth 按 3（触发）处理：没写深度的条目不应该默认霸占每一轮的上下文。
 *
 * `fallback`（2026-11-27 补）：**一条都没命中时**按调用方给的顺序补前 N 条。
 * 真数据暴露的问题——项目里世界书几乎全是 depth 3（默认值），玩家说「往东走」时
 * 一个专有名词都没有，严格"提到才带"等于把作者写的总纲、地理、货币全关在门外。
 * 兜底只在**结果为空**时触发，不补满：命中到了就按命中来，没命中才给底色。
 */
export function selectByDepthKeys<T extends DepthKeyItem>(
  items: T[],
  text: string,
  opts: { max?: number; residentDepth?: number; fallback?: number; residentMax?: number } = {},
): T[] {
  const max = Math.max(1, opts.max ?? 14);
  const residentDepth = opts.residentDepth ?? 2;
  const hay = text || "";
  const depthOf = (i: T) => (typeof i.depth === "number" ? i.depth : 3);
  const resident = items.filter((i) => depthOf(i) <= residentDepth);
  const triggered = items.filter((i) => depthOf(i) > residentDepth && hitsText(i, hay));
  /**
   * 常驻也要有配额（2026-11-28）：世界卡现在整库继承，一本写了一百多条设定的书里
   * 光"地理"就可能几十条。若常驻全带，`slice(0, max)` 会把触发位全吃掉——
   * 玩家说到「断桥」时那条断桥旧事反而进不来。这就是"看起来在跑、其实一半没接上"。
   *
   * 默认 residentMax = max，保持旧行为；调用方按自己的预算收紧。
   * 常驻内部也重排：本轮文本提到的先带（它多半是这一句正在写的地方）。
   */
  const residentQuota = Math.max(1, Math.min(max, opts.residentMax ?? max));
  const residentHit = resident.filter((i) => hitsText(i, hay));
  const residentRest = resident.filter((i) => !hitsText(i, hay));
  const residentPicked = [...residentHit, ...residentRest].slice(0, residentQuota);
  const picked = [...residentPicked, ...triggered];
  if (picked.length === 0) {
    const fb = Math.max(0, opts.fallback ?? 0);
    if (fb > 0) return items.slice(0, Math.min(fb, max));
  }
  return picked.slice(0, max);
}

/**
 * 给提示词挑卡（2026-11-26 修「depth/keys 写了没人读」）。
 *
 * 此前是 `approvedCards(...).slice(0, 20)` 全量灌——不管这张卡这轮用不用得上，
 * 20 张之后的部分直接丢，`depth` 只参与排序、`keys` 写了没人看。
 *
 * 现在的口径（与小说侧 recall 的关键词绿灯同构）：
 *   · depth ≤ residentDepth（默认 2）= **常驻**：世界观的地基，每轮都带；
 *   · depth ≥ 3 = **触发**：本轮文本（玩家行动 + 最近正文）提到它的名字/key 才带；
 *   · 常驻优先，其次触发，总数封顶 max（默认 14）——不再用"截断"代替"选择"。
 */
export function selectCardsForContext(
  cards: SagaWorldCard[],
  text: string,
  opts: { max?: number; residentDepth?: number; residentMax?: number; fallback?: number } = {},
): SagaWorldCard[] {
  // 排序交给 approvedCards（enabled 过滤 + 常驻优先），选法交给共用的 selectByDepthKeys。
  return selectByDepthKeys(approvedCards(cards), text, opts);
}
