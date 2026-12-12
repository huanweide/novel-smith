/**
 * 游戏模式页面：常量（原 game/[nodeId]/page.tsx 顶部段）
 */

export const QUICK_ACTIONS = [
  { type: "observe", label: "观察", icon: "search", desc: "观察环境/人物" },
  { type: "dialogue", label: "对话", icon: "message", desc: "与角色交谈" },
  { type: "combat", label: "战斗", icon: "sword", desc: "进入战斗" },
  { type: "explore", label: "探索", icon: "map", desc: "探索新区域" },
  { type: "use_item", label: "使用物品", icon: "backpack", desc: "使用背包物品" },
  { type: "rest", label: "休息", icon: "moon", desc: "休息恢复" },
];

/**
 * 左栏两栏（2026-11-29）。
 *
 * 「势力」那一栏删掉了：它读的是会话实体里 type=faction 的行，而实体兜底
 * （rescueEntitiesFromNarrative）只从正文补人物，势力几乎永远是空列表；
 * 就算有，也只有一行名字，不能点、不能编辑。势力归世界卡「势力阵营」板块，
 * 与游戏本同一口径——同一件事不留两个入口。
 */
export const LEFT_TABS = [
  { key: "plot", label: "情节", icon: "book" },
  { key: "characters", label: "角色", icon: "user" },
] as const;

export const RIGHT_TABS = [
  { key: "text", label: "正文", icon: "file" },
  { key: "backpack", label: "背包", icon: "backpack" },
  { key: "world", label: "世界", icon: "globe" },
] as const;

/**
 * 实体类型 → 界面标签（2026-11-29）。
 *
 * 中英都认，原因是这层数据有两条来源：
 *   ① 模型按提示词写的是中文（角色/地点/物品/势力/功法/生物/其他）；
 *   ② 引擎入库前转成英文（character/location/item/faction/technique/creature/other）。
 * 界面上出现的 `state.entities` 一律是 ②，而「新实体」提示气泡里的可能还是 ①。
 * 只判一种语言，另一半就会静默退化成「实体」「暂无数据」——这不是文案问题，是列表空了。
 */
const ENTITY_TYPE_LABEL: Record<string, string> = {
  character: "角色",
  location: "地点",
  item: "物品",
  faction: "势力",
  technique: "功法",
  creature: "生物",
  other: "其他",
  角色: "角色",
  地点: "地点",
  物品: "物品",
  势力: "势力",
  功法: "功法",
  生物: "生物",
  其他: "其他",
};

export function entityTypeLabel(type?: string): string {
  return ENTITY_TYPE_LABEL[(type || "").trim()] || "实体";
}

/** 能不能作为「行动目标」的候选：有身体或有门面的那几类，不能是抽象设定 */
export function isSceneEntity(type?: string): boolean {
  const t = (type || "").trim();
  if (!t) return false;
  if (["character", "creature", "faction", "location"].includes(t)) return true;
  return ["角色", "生物", "势力", "地点"].some((k) => t.includes(k));
}
