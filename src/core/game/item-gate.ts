/**
 * 拾取门槛 —— 什么该进背包，什么不该
 *
 * 问题（用户原话）："主角捡起了一个树枝，他是想生火做个饭，你不能把这个树枝捡为一个道具
 * 放进主角的背包里，因为这没有意义，那就会有大量垃圾东西。"
 *
 * 三条判定，全部确定性，不问模型：
 *   1. 无价值杂物（树枝/石子/破布）→ 不入背包，只在正文里存在；
 *   2. 不是"物"的东西（称号/名号/身份）→ 进 titles，不进 items；
 *   3. 其余 → 正常入背包。
 *
 * 为什么必须在这一层拦：
 *   模型天生倾向于"玩家提到什么就发什么"，不拦的话背包三天就变成垃圾场，
 *   而背包一乱，"送礼/偷窃/使用"这些动词就失去意义。
 *
 * 保守原则：拿不准的一律**放行**。宁可多收一件，不可把剧情关键道具吞掉。
 */

/**
 * 物品名归一：模型常把“筑基丹方”写成“筑基丹丹方”（把“丹”和“丹方”叠在一起）。
 * 只处理这一种明确重复，不做近义词合并，避免把两种丹药强行并成一件。
 */
export function normalizeItemName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  return name.replace(/^(.+丹)丹方$/u, "$1方");
}

/** 任务信物与装备默认按“件”持有，同一件归还/重复上报不能把数量刷成 2。 */
export function isUniqueItemCategory(category?: string): boolean {
  // 任务类里也有可消耗的符纸、符箓、丹药；不能只因归到 quest 就禁止叠加。
  return category === "equipment";
}

/** 任务信物即使被归到 quest，也按唯一物品处理；符纸/令牌之外的任务消耗品仍可堆叠。 */
export function isUniqueItem(name: string, category?: string): boolean {
  if (isUniqueItemCategory(category)) return true;
  return category === "quest" && /(?:令牌|腰牌|玉牌|铜牌|印|玺|钥|残页|手札|密信|书信|名册|契约|地图)$/u.test(String(name || "").trim());
}

export type LootKind = "item" | "title" | "trinket";

/** 无价值杂物（精确匹配，不做模糊，避免误杀"桃木枝"这类法器） */
const TRINKET_WORDS = new Set([
  "树枝", "木棍", "枯枝", "石子", "石头", "小石子", "瓦片", "碎瓦", "破布", "布条",
  "草", "杂草", "野草", "树叶", "落叶", "泥土", "一把土", "沙子", "灰", "灰尘",
  "水", "一碗水", "一捧水", "砖头", "半块砖", "铁片", "空瓶", "木片", "绳头",
  "碎瓷", "破碗", "旧鞋", "烂菜叶", "鸡毛", "鱼骨", "骨头",
]);

/** 称号类（不是"物"，不能进背包） */
const TITLE_PATTERN =
  /(第[一二三四五六七八九十百千]+(名|人|位)?|之首|之最|称号|名号|封号|魁首|榜首|无双|无敌|第一人|天下第一|举世)/;

/** 明确的价值标记：命中就一定是物品，哪怕名字像杂物 */
const VALUE_MARKERS = /(宝|珍|稀有|传世|镇派|镇店|名器|神器|仙器|灵器|法螺|丹|符|令牌|印|令|玉|珠|刃|剑|刀|枪|弓|甲|袍)/;

function norm(s: string): string {
  return (s || "").trim().replace(/^[一二三四五六七八九十两]+(把|根|块|片|张|个|枚|颗)/, "");
}

/**
 * 判断一条"获得"是什么。
 * @param name 物品名
 * @param desc 描述（可选，有描述时更容易判成真物品）
 */
export function classifyLoot(name: string, desc?: string): LootKind {
  const n = norm(name);
  if (!n) return "trinket";

  // 称号/名号优先判——"剑道之首"含「剑」，若先跑价值标记会被误判成武器
  if (TITLE_PATTERN.test(n) && n.length <= 12) return "title";

  // 有明确价值标记 → 一定是物品，放行（防误杀"桃木枝"这类）
  if (VALUE_MARKERS.test(n)) return "item";

  // 无价值杂物 → 不入库
  if (TRINKET_WORDS.has(n)) return "trinket";

  // 有像样描述（≥8 字）的，按物品处理
  if ((desc || "").trim().length >= 8) return "item";

  return "item";
}

export interface LootCandidate {
  operation: string;
  name: string;
  desc?: string;
}

export interface LootGateResult {
  /** 允许进背包的 */
  keep: LootCandidate[];
  /** 被挡下的杂物（正文里仍然存在，只是不进背包） */
  trinkets: LootCandidate[];
  /** 被识别为称号的（进 titles，不进 items） */
  titles: LootCandidate[];
}

/**
 * 批量过闸。
 * 只有 `gain` 需要过闸——消耗/丢弃/损毁必须照常处理，否则背包里的东西删不掉。
 */
export function gateLoot(changes: LootCandidate[]): LootGateResult {
  const keep: LootCandidate[] = [];
  const trinkets: LootCandidate[] = [];
  const titles: LootCandidate[] = [];

  for (const c of changes || []) {
    if (!c || !c.name) continue;
    if (c.operation !== "gain") {
      keep.push(c);
      continue;
    }
    const kind = classifyLoot(c.name, c.desc);
    if (kind === "trinket") trinkets.push(c);
    else if (kind === "title") titles.push(c);
    else keep.push(c);
  }
  return { keep, trinkets, titles };
}

/**
 * 玩家亲手处置（用掉 / 扔掉）某件东西时，模型对**同一件**的处置回执全是噪音：
 * 扣减已经由引擎按玩家意图执行了，再留一条 `equip` 就会让玩家看到
 * 「装备归字铜牌 → 消耗归字铜牌」两行——他明明只是把牌子收起来。
 *
 * 只清同一件东西的处置类回执（consume/discard/destroy/equip/unequip），
 * 不动别的物品，也不动 gain/transfer——那是世界给的结果，不是玩家的手。
 */
export function dropDisposalDuplicates<T extends { name: string; operation: string }>(
  changes: T[],
  name: string
): T[] {
  const disposal = new Set(["consume", "discard", "destroy", "equip", "unequip"]);
  return (changes || []).filter((c) => !(c.name === name && disposal.has(c.operation)));
}

/** 称号入册：去重、上限 20、新的在前 */export function mergeTitles(prev: string[] | null | undefined, incoming: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...incoming, ...(prev || [])]) {
    const n = (t || "").trim().slice(0, 20);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= 20) break;
  }
  return out;
}

/** 给界面看的一句话（"发现物品：屠龙刀" / "得到称号：天下第一"） */
export function lootNotice(c: LootCandidate, kind: LootKind): string {
  if (kind === "title") return `得到称号：${c.name}`;
  return `发现物品：${c.name}`;
}

/**
 * 物品门类（2026-11-27）：背包网格按它上色、滤镜按它分组。
 *
 * 为什么需要：`applyItemChanges` 里 `category: "other"` 是**硬编码**，
 * 而 CI| 标记本身也不带分类，于是背包里所有东西都是「其他」——
 * 网格的类别色边、类别筛选全成了摆设（真机截图：一件归字铜牌落在"其他"里）。
 *
 * 判据是纯关键词、确定性、零模型。顺序有意义：
 *   货币 → 信物/线索（牌符令印…）→ 消耗 → 装备。
 * 「归字铜牌」先命中"牌"归任务，而不是被当成装备——它是线索，不是武器。
 * 拿不准就 other，宁可不上色也不乱归。
 */
export type ItemCategory = "currency" | "quest" | "consumable" | "equipment" | "other";

const CATEGORY_RULES: Array<{ cat: ItemCategory; words: string[] }> = [
  { cat: "currency", words: ["银两", "银票", "碎银", "铜钱", "铜板", "金锭", "银锭", "钱袋", "交子", "通宝"] },
  { cat: "quest", words: ["牌", "符", "令牌", "印", "契", "卷", "册", "图", "钥", "名册", "残页", "手札", "密信", "书信", "锦囊"] },
  { cat: "consumable", words: ["药", "丹", "膏", "散", "丸", "酒", "茶", "饼", "香", "汤", "粥", "干粮", "伤药", "箭", "弹丸", "火折", "火石"] },
  { cat: "equipment", words: ["刀", "剑", "枪", "棍", "鞭", "弓", "弩", "甲", "衣", "袍", "靴", "冠", "佩", "镯", "钗", "戒", "扇", "伞", "镜"] },
];

export function classifyItemCategory(name: string): ItemCategory {
  const n = (name || "").trim();
  if (!n) return "other";
  for (const rule of CATEGORY_RULES) {
    for (const w of rule.words) {
      if (n.includes(w)) return rule.cat;
    }
  }
  return "other";
}
