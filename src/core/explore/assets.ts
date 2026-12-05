/**
 * 已选设定的共享资产视图。
 *
 * step 只表示“从哪个话题/步骤收下来”，不决定资产类型；
 * kind 才决定角色、物品、世界规则。小说探讨与游戏设定共用这一份逻辑。
 */

import { detectCardKind } from "./adopt";
import type { AdoptedItem, AdoptCard, ExploreStep } from "./types";

export type AssetKind = NonNullable<AdoptedItem["kind"]>;

export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  character: "角色",
  item: "物品",
  world: "世界/势力/规则",
  story: "故事/事件",
};

/** 统一判定：模型显式 kind 优先，旧卡按标题与正文补判；无法判断归 world。 */
export function resolveAssetKind(
  item: Pick<AdoptedItem, "kind" | "title" | "content"> & { step?: ExploreStep },
): AssetKind {
  if (item.kind === "character" || item.kind === "item" || item.kind === "world" || item.kind === "story") {
    return item.kind;
  }
  return detectCardKind(item.content, item.title) ?? "world";
}

export interface AssetGap {
  key: string;
  label: string;
  hint: string;
  /** 只用于排序，不代表必须完成的任务。 */
  priority: number;
}

/**
 * 小说/游戏开局常见的讨论维度。
 * 不检查“有没有点过步骤”，只看实际收下的资产与内容；用户明确不要的维度可以跳过。
 */
const GAP_RULES: Array<Omit<AssetGap, "priority"> & {
  priority: number;
  test: (items: AdoptedItem[], characters: AdoptedItem[], worldText: string) => boolean;
}> = [
  {
    key: "protagonist",
    label: "主角或核心视角",
    hint: "谁在推动故事，他现在想得到什么、怕失去什么",
    priority: 100,
    test: (_items, characters, text) => characters.some((c) => /主角|主人公|玩家|“我”|扮演|核心视角/.test(`${c.title}\n${c.content}`)) || /主角|主人公|玩家/.test(text),
  },
  {
    key: "opposition",
    label: "对手与冲突来源",
    hint: "谁或什么在阻止主角，双方争的具体利益是什么",
    priority: 92,
    test: (_i, _c, text) => /反派|敌人|对手|敌对|追杀|冲突|矛盾|危机|威胁|围剿|仇敌/.test(text),
  },
  {
    key: "allies",
    label: "同行者、伙伴或兄弟团",
    hint: "谁会站在主角身边，各自有什么能力、立场和分歧",
    priority: 78,
    test: (_i, characters) => characters.length >= 3 && /伙伴|同伴|兄弟|团队|小队|同行|盟友/.test(characters.map((c) => c.content).join("\n")),
  },
  {
    key: "factions",
    label: "势力、门派或组织",
    hint: "有哪些组织，它们各掌握什么资源，彼此是什么关系",
    priority: 70,
    test: (items, _c, text) => items.some((a) => /factions/.test(a.step)) || /势力|门派|宗门|世家|皇朝|朝廷|商会|组织|联盟/.test(text),
  },
  {
    key: "top_power",
    label: "顶层战力与隐世强者",
    hint: "世界的力量上限是谁，他们为什么不轻易出手",
    priority: 58,
    test: (_i, _c, text) => /顶层|巅峰|最强|隐世|老祖|强者|战力天花板|至高/.test(text),
  },
  {
    key: "power_rules",
    label: "力量体系与代价",
    hint: "如何变强、如何战斗、受到什么限制，付出什么代价",
    priority: 72,
    test: (items, _c, text) => items.some((a) => /power_system|golden_finger/.test(a.step)) || /境界|修炼|功法|异能|能力|晋升|突破|代价|规则/.test(text),
  },
  {
    key: "resources",
    label: "资源、战略体系与晋升渠道",
    hint: "修炼或组织运转需要什么资源，功劳如何换取地位，后勤由谁掌握",
    priority: 55,
    test: (_i, _c, text) => /资源|战略|晋升|升迁|功勋|贡献|补给|后勤|经济|货币|兑换/.test(text),
  },
  {
    key: "geography",
    label: "地理与关键场景",
    hint: "故事发生在哪里，重要地点之间如何连接，路上有什么危险",
    priority: 48,
    test: (items, _c, text) => items.some((a) => a.step === "map") || /地图|地理|城池|海域|山脉|路线|宗门驻地|地点/.test(text),
  },
  {
    key: "plot",
    label: "主线触发事件与阶段目标",
    hint: "故事从哪件事开始，下一阶段要达成什么，失败会失去什么",
    priority: 66,
    test: (items, _c, text) => items.some((a) => a.step === "plot_thread" || a.step === "core_conflict") || /主线|剧情|故事线|触发|阶段目标|转折|事件/.test(text),
  },
];

export interface AssetOverview {
  total: number;
  counts: Record<AssetKind, number>;
  characters: AdoptedItem[];
  items: AdoptedItem[];
  worlds: AdoptedItem[];
  stories: AdoptedItem[];
  gaps: AssetGap[];
}

/** 汇总已选资产；标题与正文都参与判断，避免只看步骤名造成“已经聊过=已经拥有”。 */
export function buildAssetOverview(adopted: AdoptedItem[] | undefined): AssetOverview {
  const items = Array.isArray(adopted) ? adopted : [];
  const characters = items.filter((a) => resolveAssetKind(a) === "character");
  const assetItems = items.filter((a) => resolveAssetKind(a) === "item");
  const worlds = items.filter((a) => resolveAssetKind(a) === "world");
  const stories = items.filter((a) => resolveAssetKind(a) === "story");
  const worldText = [...worlds, ...stories].map((a) => `${a.title}\n${a.content}`).join("\n");
  const gaps = GAP_RULES
    .filter((rule) => !rule.test(items, characters, worldText))
    .map(({ key, label, hint, priority }) => ({ key, label, hint, priority }))
    .sort((a, b) => b.priority - a.priority);
  return {
    total: items.length,
    counts: {
      character: characters.length,
      item: assetItems.length,
      world: worlds.length,
      story: stories.length,
    },
    characters,
    items: assetItems,
    worlds,
    stories,
    gaps,
  };
}

/** 生成给模型看的资产清单：类型明确，步骤仅作来源。 */
export function renderAssetOverview(overview: AssetOverview, maxItems = 30): string {
  if (overview.total === 0) {
    return "目前还没有已收下的设定。先理解作者最想写的画面，不要一次列出一整套世界表单。";
  }
  const lines: string[] = [
    `已收下 ${overview.total} 项：角色 ${overview.counts.character}、物品 ${overview.counts.item}、世界/势力/规则 ${overview.counts.world}、故事/事件 ${overview.counts.story}。`,
    "以下都是作者已经选择的事实；[来源步骤] 只用于追溯，不代表卡片类型，也不决定下一步必须聊什么。",
  ];
  for (const item of [...overview.characters, ...overview.items, ...overview.worlds, ...overview.stories].slice(0, maxItems)) {
    const kind = ASSET_KIND_LABELS[resolveAssetKind(item)];
    const source = item.step || "free_talk";
    lines.push(`- [${kind}｜来源:${source}] ${item.title}：${item.content.slice(0, 150)}`);
  }
  if (overview.total > maxItems) lines.push(`- 另有 ${overview.total - maxItems} 项未展开，需要时再询问或检索。`);
  return lines.join("\n");
}

/** 缺口只用于引导：明确不是待办清单，用户可以否决。 */
export function renderAssetGaps(overview: AssetOverview, maxGaps = 4): string {
  if (!overview.gaps.length) {
    return "常见故事资产已有覆盖。接下来优先检查它们是否互相冲突、是否有具体事件可演，以及作者当前想聊什么。";
  }
  const picks = overview.gaps.slice(0, maxGaps);
  return [
    "根据已选内容，以下方向可能还缺，但不是必须完成的清单：",
    ...picks.map((g) => `- ${g.label}：${g.hint}`),
    "每轮最多挑一个与作者当前话题最相关的缺口，用一个问题或一个具体例子引导；不要一次把这些缺口全部抛给作者。作者明确说不需要就接受，不质疑、不说教。",
  ].join("\n");
}

/** 当前话题相关卡：优先同类型，其次同来源步骤，避免长对话把关键人物和规则冲掉。 */
export function selectRelevantAssets(
  adopted: AdoptedItem[] | undefined,
  currentStep: ExploreStep,
  message: string,
  limit = 15,
): AdoptedItem[] {
  const items = Array.isArray(adopted) ? adopted : [];
  const text = String(message || "");
  const scored = items.map((item, index) => {
    const hay = `${item.title}\n${item.content}`;
    const mentions = Array.from(new Set([item.title, ...(item.keys || [])]))
      .filter((name) => name && name.length >= 2 && text.includes(name)).length;
    const score = mentions * 10 + (item.step === currentStep ? 2 : 0) + Math.min(index, 20) * 0.05;
    return { item, score };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.item);
}

/** 收卡时统一构造已选项，小说与游戏不再各写一套类型推断。 */
export function adoptedFromCard(card: AdoptCard, timestamp = Date.now()): AdoptedItem {
  return {
    id: `adopt_${timestamp}_${Math.random().toString(36).slice(2, 6)}`,
    step: card.step,
    title: card.title,
    content: card.content,
    timestamp,
    kind: resolveAssetKind(card),
    // 名字/称号/世界分类必须跟着卡一起收下，否则建本时又只能从标题拆
    ...(card.name ? { name: card.name } : {}),
    ...(card.role ? { role: card.role } : {}),
    ...(card.category ? { category: card.category } : {}),
  };
}

/**
 * 同名同类型 = 同一张资产的迭代版本。
 * 标题允许带「角色·」「势力·」等来源前缀；比较时去掉前缀与空白。
 */
export function normalizeAssetTitle(title: string): string {
  return String(title || "")
    .replace(/^(?:角色|人物|势力|门派|组织|物品|道具|世界|设定|地图|地点)[·:：\-\s]+/u, "")
    .replace(/[\s「」『』【】]/g, "")
    .trim()
    .toLowerCase();
}

export function findExistingAsset(
  adopted: AdoptedItem[],
  candidate: Pick<AdoptCard, "title" | "content" | "kind" | "step">,
): AdoptedItem | undefined {
  const title = normalizeAssetTitle(candidate.title);
  if (!title) return undefined;
  const kind = resolveAssetKind(candidate);
  return adopted.find((item) =>
    resolveAssetKind(item) === kind && normalizeAssetTitle(item.title) === title,
  );
}

/** 覆盖时保留 id、首次来源与已有分类，更新正文、类型和时间。 */
export function mergeAssetRevision(existing: AdoptedItem, revision: AdoptedItem): AdoptedItem {
  return {
    ...existing,
    ...revision,
    id: existing.id,
    step: existing.step,
    category: revision.category || existing.category,
    keys: revision.keys || existing.keys,
    timestamp: Date.now(),
  };
}
