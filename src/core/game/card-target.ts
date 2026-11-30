/**
 * 点一个名字该开哪张卡（2026-11-30）。
 *
 * 用户原话两句，分两次说清：
 *   ① 「语义层获取的是 人物 / 世界卡 的信息……而不是点开都是人物，
 *      比如点开是物品 是势力 是别的」
 *   ② 「世界卡 包括物品都需要有对应，不能乱，世界卡不是一堆吗」
 *
 * 第 ② 句是第 ① 句的补刀：**只判对"类别"还不够，要落到"那一张卡"上**。
 * 世界卡不是一张表，是一堆卡——「照夜刀」写在「逆刃刀魂（金手指）」这张卡的
 * 触发词里，「临江渡」写在「九域三十六州地理」的触发词里。
 * 只按标题精确匹配，这两个都找不到，于是摊开新建，卡越点越多、越点越乱。
 *
 * 判据五层，从硬到软：
 *   ① 已知角色卡 → 当人（人物面板带交谈套话，把一个人误判成世界卡等于藏功能）
 *   ② 卡**精确命中**：标题同名 或 触发词同名 → 就是那张卡
 *   ③ 卡**包含命中**：标题/触发词里含有这个名字（「镇武司」⊂「皇朝与镇武司」）
 *   ④ 可点词典判出类别（`hotspot-index`，小说侧同一套）
 *   ⑤ 名字后缀（中文构词常识：…司/帮/宗 是机构，…城/渡/桥 是地方）
 *
 * ②③ 在 ④ 之前：卡是作者写下的硬证据，词典是猜的。
 * 全不中才回落到人物面板——那是兜底能力（能对着他说话），不是默认答案。
 */
import type { WorldCategory } from "@/lib/world-category-classifier";
import type { HotspotKind } from "./hotspot-index";

export type ClickTarget =
  | { kind: "person" }
  | {
      kind: "card";
      category: WorldCategory;
      /**
       * 命中的那张卡的名字（不是玩家点的那个词）。
       * 有它，前端才能直接展开那张卡；没有就说明"这一类里还没有这张卡"，
       * 前端应摊开新建、把玩家点的名字填进去。
       */
      title?: string;
    };

/** 可点类型 → 世界卡模块。character / other 不在这里，它们要走兜底 */
const KIND_TO_MODULE: Record<string, WorldCategory> = {
  faction: "faction",
  place: "geography",
  item: "item",
  // 怪物按人物处理：它能说话、能交手，套的是人物面板
};

/**
 * 包含命中时的优先序（2026-11-30）。
 *
 * 一个词常常同时是组织和道具的一部分：「镇武司」既是「皇朝与镇武司」也是「镇武司令牌」。
 * 玩家喊它是在指那个衙门，不是在指腰间那块牌子——所以组织与地点排在前，
 * 道具排最后。这不是猜，是"人怎么称呼一个单位"的常识。
 */
const CONTAIN_PRIORITY = ["faction", "geography", "place", "location", "item"];

/**
 * 卡里的 category 可能是中文、可能是旧英文别名。
 * 这里做一次归一，认不出就返回 null（宁可不认，也不塞进错误板块）。
 */
const CATEGORY_ALIAS: Record<string, WorldCategory> = {
  faction: "faction",
  organization: "faction",
  geography: "geography",
  location: "geography",
  place: "geography",
  item: "item",
  // 中文（老存档 / 手工改过的卡）
  势力: "faction",
  地理: "geography",
  物品: "item",
  道具: "item",
};

/** 15 类里能直接当"可点模块"的，就是全部——世界卡本来就是一堆，不止三块 */
const ALL_CATEGORIES: WorldCategory[] = [
  "geography",
  "faction",
  "item",
  "magic_system",
  "technique",
  "creature",
  "culture",
  "history",
  "law",
  "currency",
  "character_relationship",
  "custom",
  "fate_system",
  "physics",
  "public_system",
];

export function normalizeCategory(raw: unknown): WorldCategory | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const alias = CATEGORY_ALIAS[s];
  if (alias) return alias;
  return (ALL_CATEGORIES as string[]).includes(s) ? (s as WorldCategory) : null;
}

/**
 * 名字后缀判类别（2026-11-30）。
 *
 * 为什么需要它：正文里的「镇武司」是语义检测扫出来的**称呼**（模型老写「从镇武司衙门出来」），
 * 它既不在角色卡里，素材里也没有同名条目——于是只能开人物面板，而它是个衙门。
 *
 * 这里用的不是业务枚举，是**中文构词常识**：叫「…司 / …帮 / …宗」的是机构，
 * 叫「…城 / …渡 / …桥」的是地方，叫「…刀 / …印 / …丹」的是物件。
 * 猜错也不致命：开的是那个类别的面板，玩家在那儿能新建或改掉。
 * 只在前四条都没命中时才用。
 */
const SUFFIX_KIND: Array<[RegExp, WorldCategory]> = [
  [/(司|阁|帮|门|宗|会|堂|局|院|军|府|营|寨|教|派|殿|盟|社|家)$/, "faction"],
  [/(城|镇|村|渡|桥|山|河|湖|江|谷|岭|关|驿|州|郡|县|洲|岛|港|原|林|洞)$/, "geography"],
  [/(刀|剑|枪|弓|鞭|印|符|丹|牌|令|镜|珠|扇|琴|笛|盏|钟)$/, "item"],
];

type CardLike = { title?: string; category?: string; keys?: string[] };

/** 这张卡的触发词（去空、去重、两字起——单字触发词会把一大片误配） */
function keysOf(card: CardLike): string[] {
  const arr = Array.isArray(card.keys) ? card.keys : [];
  return Array.from(
    new Set(
      arr
        .map((k) => String(k || "").trim())
        .filter((k) => k.length >= 2)
    )
  );
}

/**
 * 在卡堆里找这个**名字属于哪一张卡**（2026-11-30）。
 *
 * 三级：标题精确 → 触发词精确 → 包含（标题或触发词）。
 * 世界工作台和点名字入口共用这一个函数——两处各写一套必然漂。
 */
export function matchCardByName<T extends CardLike>(name: string, cards: T[]): T | null {
  const n = String(name || "").trim();
  if (!n || !Array.isArray(cards) || !cards.length) return null;

  const titleOf = (c: T) => String(c.title || "").trim();

  // ① 标题同名
  const byTitle = cards.find((c) => titleOf(c) === n);
  if (byTitle) return byTitle;

  // ② 触发词同名：「照夜刀」→「逆刃刀魂（金手指）」
  const byKey = cards.find((c) => keysOf(c).includes(n));
  if (byKey) return byKey;

  /** 两字起才参与包含：单字会把「刀」「城」误配到一大片 */
  if (n.length < 2) return null;

  // ③ 包含：标题或触发词里含有这个名字，或这个名字含有它
  const loose = cards.filter((c) => {
    const t = titleOf(c);
    if (t.length >= 2 && (t.includes(n) || n.includes(t))) return true;
    return keysOf(c).some((k) => k.includes(n) || n.includes(k));
  });
  if (!loose.length) return null;

  // 按优先序取：组织 > 地点 > 道具 > 其余
  for (const kind of CONTAIN_PRIORITY) {
    const hit = loose.find((c) => normalizeCategory(c.category) === kind);
    if (hit) return hit;
  }
  return loose[0];
}

export function resolveClickTarget(input: {
  name: string;
  /** 可点词典给的类别；没有就留空 */
  hotspotKind?: HotspotKind | string | null;
  /** 这个名字是不是已知的角色卡 */
  isKnownPerson?: boolean;
  /**
   * 这个名字是不是背包里的东西（2026-11-30）。
   *
   * 用户：「世界卡 包括物品都需要有对应」。背包物品是**硬证据**——
   * 刚捡的「铜钱」还没进世界卡，靠词典和后缀都判不出来（「钱」不在后缀表里），
   * 于是落到人物面板去问一枚铜钱什么脾气。有这条，它至少开物品卡。
   */
  isKnownItem?: boolean;
  /** 世界卡索引（账本 + 世界书）：用来定位到具体那一张卡 */
  cards?: CardLike[];
}): ClickTarget {
  const name = String(input.name || "").trim();
  if (!name) return { kind: "person" };

  // ① 他是人，就该能跟他说话
  if (input.isKnownPerson) return { kind: "person" };

  // ②③ 卡命中（精确 → 包含）：落到具体那一张
  const hit = matchCardByName(name, input.cards || []);
  if (hit) {
    const cat = normalizeCategory(hit.category);
    /**
     * 人物关系卡（`character_relationship`）的标题就是人名：
     * 点「裴无咎」要开的是**他**（能交谈），不是那张关系说明。
     * 这是"卡对了但入口错了"的一种，仍然回人物面板。
     */
    if (cat && cat !== "character_relationship") {
      return { kind: "card", category: cat, title: String(hit.title || "").trim() || undefined };
    }
  }

  // ④ 背包里的东西就是物品（硬证据，优先于"单字太泛"那条——背包里真有就叫这个名）
  if (input.isKnownItem) return { kind: "card", category: "item" };

  /**
   * ⑤ 单字不往后走（2026-11-30 保留旧判据）。
   *
   * 「刀」「城」「剑」这类是**通用名词**，不是专名：正文里出现一百次也不该当成
   * "某个东西/某个地方"。让它们进词典或后缀，会把一大片误配进来——
   * 玩家点一个「刀」字，不该弹出一个物品面板让他建卡。
   * 卡匹配（②③）与背包（④）不受这条限制：硬证据优先。
   */
  if (name.length < 2) return { kind: "person" };

  const direct = KIND_TO_MODULE[String(input.hotspotKind || "")];
  if (direct) return { kind: "card", category: direct };

  // ⑥ 名字后缀（没有卡可依，只能靠构词常识）
  for (const [re, kind] of SUFFIX_KIND) {
    if (re.test(name)) return { kind: "card", category: kind };
  }

  // ⑦ 全不中：回落到人物面板（兜底能力，不是默认答案）
  return { kind: "person" };
}
