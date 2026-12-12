/**
 * 设定包互通（2026-12-05）
 *
 * 用户令：「小说模式和游戏模式大差不差，希望这两个模式能互通；
 * 跨书、同书、跨模式导入都要能用，并且讨论模式里也能操作。」
 *
 * 统一中间格式 = 游戏本导出的 `novel-smith-world-setup`：
 *   { kind, scope, title, setup:{bookName,synopsis,characters,lore},
 *     characters, worldCards, storylines, causality }
 * 小说探讨快照（kind: novel-smith-explore）也能直接喂进来。
 *
 * 这里只做「读包 → AdoptedItem[]」，两个探讨页共用同一份转换，
 * 差异（游戏世界卡分类 / 小说探讨卡来源）在这一层抹平。
 */

import type { AdoptedItem, ExploreStep } from "@/core/explore/types";

type Any = Record<string, any>;

const str = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** 世界卡分类 → 探讨步骤（只决定卡片落在哪个来源标签，不决定类型）。 */
function stepForCategory(cat?: string): ExploreStep {
  switch (cat) {
    case "geography": return "map";
    case "faction": return "factions";
    case "magic_system":
    case "technique":
    case "item":
    case "fate_system": return "power_system";
    case "history": return "plot_thread";
    case "character_relationship": return "factions";
    default: return "worldview";
  }
}

function pushUnique(out: AdoptedItem[], seen: Set<string>, item: Omit<AdoptedItem, "id" | "timestamp">) {
  const title = str(item.title, 120);
  const content = str(item.content, 4000);
  if (!title || !content) return;
  const key = `${title}::${content.slice(0, 120)}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({
    ...item,
    id: `import_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title,
    content,
    timestamp: Date.now(),
  });
}

/** 游戏本导出的设定包 → 已收设定卡。 */
export function itemsFromWorldSetupBundle(raw: Any): AdoptedItem[] {
  const out: AdoptedItem[] = [];
  const seen = new Set<string>();
  const setup = raw?.setup && typeof raw.setup === "object" ? raw.setup : {};

  for (const c of Array.isArray(setup.characters) ? setup.characters : []) {
    if (!c?.name) continue;
    pushUnique(out, seen, {
      step: "protagonist",
      title: str(c.name, 60),
      content: str(c.background || c.role || "（导入的角色，待补充）"),
      kind: "character",
      ...(str(c.name, 60) ? { name: str(c.name, 60) } : {}),
      ...(str(c.role, 60) ? { role: str(c.role, 60) } : {}),
    });
  }
  for (const l of Array.isArray(setup.lore) ? setup.lore : []) {
    const cat = str(l.category, 40) || undefined;
    pushUnique(out, seen, {
      step: stepForCategory(cat),
      title: str(l.title, 120),
      content: str(l.content),
      kind: "world",
      ...(cat ? { category: cat } : {}),
      ...(Array.isArray(l.keys) ? { keys: l.keys.map((k: unknown) => str(k, 40)).filter(Boolean) } : {}),
    });
  }
  for (const c of Array.isArray(raw.worldCards) ? raw.worldCards : []) {
    if (!c?.title) continue;
    const cat = str(c.category, 40) || undefined;
    const isItem = cat === "item";
    pushUnique(out, seen, {
      step: isItem ? "power_system" : stepForCategory(cat),
      title: str(c.title, 120),
      content: str(c.content) || "（导入的世界卡，待补充）",
      kind: isItem ? "item" : "world",
      ...(cat ? { category: cat } : {}),
      ...(Array.isArray(c.keys) ? { keys: c.keys.map((k: unknown) => str(k, 40)).filter(Boolean) } : {}),
    });
  }
  for (const s of Array.isArray(raw.storylines) ? raw.storylines : []) {
    if (!s?.title) continue;
    pushUnique(out, seen, {
      step: "plot_thread",
      title: str(s.title, 120),
      content: str(s.description) || "（导入的故事线，待补充）",
      kind: "story",
      category: "history",
    });
  }
  return out;
}

/** 小说探讨快照 → 已收设定卡（快照里本来就是 AdoptedItem[]）。 */
export function itemsFromExploreSnapshot(raw: Any): AdoptedItem[] {
  const out: AdoptedItem[] = [];
  const seen = new Set<string>();
  for (const a of Array.isArray(raw?.adopted) ? raw.adopted : []) {
    if (!a?.title || !a?.content) continue;
    pushUnique(out, seen, {
      step: a.step || "free_talk",
      title: str(a.title, 120),
      content: str(a.content),
      ...(a.kind ? { kind: a.kind } : {}),
      ...(str(a.name, 60) ? { name: str(a.name, 60) } : {}),
      ...(str(a.role, 60) ? { role: str(a.role, 60) } : {}),
      ...(str(a.category, 40) ? { category: str(a.category, 40) } : {}),
      ...(Array.isArray(a.keys) ? { keys: a.keys.map((k: unknown) => str(k, 40)).filter(Boolean) } : {}),
    });
  }
  return out;
}

/**
 * 任意可识别的设定包 → 卡片。两种探讨页的「导入设定」共用。
 * 返回 null 表示格式不认识。
 */
export function itemsFromAnyBundle(raw: Any): { label: string; items: AdoptedItem[] } | null {
  const kind = str(raw?.kind, 60);
  if (kind === "novel-smith-world-setup") {
    return { label: str(raw.title, 80) || "游戏本设定", items: itemsFromWorldSetupBundle(raw) };
  }
  if (kind === "novel-smith-explore") {
    return { label: str(raw?.config?.novelName, 80) || "小说探讨设定", items: itemsFromExploreSnapshot(raw) };
  }
  return null;
}
