/**
 * 地点的「装置」分类与上图判据（2026-11-28）
 *
 * 用户原话：
 *   「去设计地图，目前地图不是我心中的那种比较好的地图。思考怎么实现地图装置
 *     （什么小医馆，小家不需要统计）」
 *
 * 现在的地图是 A1/B2 的扁平格子表：衙门和某人的屋子一样重，看不出这地方**能办什么事**。
 * 这里补两样东西：
 *
 *   一、**装置类型**（kind）——地名是"什么地方"，kind 是"这里能干什么"：
 *       官署（报官/递状）· 兵营 · 寺庙 · 书院 · 客栈 · 酒楼 · 药铺 · 市集 · 渡口 · 野外 · 宅院。
 *       判据只用名字里的字，且**有序**：先判的赢。顺序是按"最不会被误判"排的——
 *       「镇武司」有「司」也有「武」，官署先命中；「祠堂」有「祠」也有「堂」，
 *       祀在药之前；「知府衙门」有「衙」也有「府」，官在宅之前。
 *       而「府」本身留给宅院：侯府、王府、某府，多是人家。
 *
 *   二、**上图判据**（worthMapping）——不是所有地名都配占一格。
 *       用户点名的「小医馆、小家」就是被这一条挡在外面的：
 *         · 当前所在 → 必上（我在哪不能看不见）
 *         · 有角色待着 → 必上（否则人从图上消失，比不画更糟）
 *         · 世界书写过正文（≥ 20 字）→ 上（玩家自己写下的世界，算"有分量的地方"）
 *         · 其余（正文里被随口提一句的、只有名字没有内容的）→ 不上图
 *
 * 为什么用"世界书有没有正文"而不是"去过几次"：
 *   访问次数要累积、要在会话里统计，第一版拿不到；而世界书正文是玩家亲手写的，
 *   他写了三百字的地方，显然比顺口一提的地名重要。等访问数据接上再把权重加进来。
 *
 * 纯函数、零依赖。
 */

export type PlaceKind =
  | "official" // 官署
  | "army" // 兵营
  | "shrine" // 寺庙
  | "school" // 书院
  | "lodging" // 客栈驿站
  | "med" // 药铺医馆
  | "food" // 酒楼茶馆
  | "market" // 市集街坊
  | "travel" // 渡口城门
  | "land" // 山野河湖
  | "home" // 宅院
  | "other";

/**
 * 有序词表：数组顺序就是判定顺序，先命中先赢。
 * 每一行都带一句「为什么排在这」——以后加词要知道会不会抢前面的。
 */
const KIND_RULES: Array<{ kind: PlaceKind; re: RegExp }> = [
  // 官署先判：「镇武司」「大理寺」「刑部」这些字出现，就一定是办事的衙门
  { kind: "official", re: /衙|司|署|局|监|厅|狱|牢|府衙|官/ },
  // 兵营：「营」「校场」「卫所」；「堡」多为军堡
  { kind: "army", re: /营|卫所|校场|堡|烽|戍|军|寨/ },
  // 寺庙在「堂」之前：「祠堂」是祀不是药铺
  { kind: "shrine", re: /寺|庙|观|祠|庵|坛|塔|殿/ },
  // 书院在「院」之前：「书院」「学宫」是学不是宅
  { kind: "school", re: /书院|学堂|学塾|私塾|学宫|国子监|学/ },
  // 客栈驿站在「店」之外：「驿」「栈」「客栈」
  { kind: "lodging", re: /驿|栈|客栈|旅|客舍|逆旅/ },
  // 药在「堂」之后判，但仍在食之前：药铺、医馆。
  // 不吃裸「堂」——「西堂」「中堂」是宅院的屋子，「回春堂」这种不带药字的判不出就让它 other，
  // 硬塞成"药铺"比不认更糟（判断错比留白更伤，这是地图那条老判据）。
  { kind: "med", re: /药|医|诊|药堂|医馆/ },
  // 城防词先于「食」判：「北门城楼」不能被「楼」抢去当酒楼（真机踩到，地图上写着「食 北门城楼」）
  { kind: "travel", re: /城楼|城门|箭楼|望楼|鼓楼|城关|城防/ },
  // 食：酒楼茶馆饭铺
  { kind: "food", re: /楼|馆|肆|茶|酒|饭|厨|摊|食|铺/ },
  // 市集街坊
  { kind: "market", re: /市|集|坊|街|巷|桥市|墟/ },
  // 行：渡口、城门、桥、驿道
  { kind: "travel", re: /渡|埠|码头|关|门|桥|道|路|驿道/ },
  // 山野河湖。这里**故意不收「林」**：姓氏与家名太多了（林家后院、李林甫宅），
  // 收进来会把宅院判成山野；要山就用「山」「岭」「谷」这些不会误伤的字。
  { kind: "land", re: /山|岭|峰|谷|川|河|江|湖|海|原|坡|洞|崖|野|漠|洲|滩/ },
  // 宅院放最后：「府」「院」「宅」「家」——前面的都判完了，剩下这些多是住处
  { kind: "home", re: /宅|府|家|屋|舍|居|院|庄|阁|轩|堂/ },
];

/** 装置类型 → 地图上那一个字（同 itemGlyph 的思路：一个字就是图标） */
export const PLACE_GLYPH: Record<PlaceKind, string> = {
  official: "官",
  army: "兵",
  shrine: "祀",
  school: "学",
  lodging: "宿",
  med: "药",
  food: "食",
  market: "市",
  travel: "行",
  land: "野",
  home: "宅",
  other: "·",
};

/** 装置类型 → 人话（详情里用，地图格子只放一个字） */
export const PLACE_LABEL: Record<PlaceKind, string> = {
  official: "官署",
  army: "兵营",
  shrine: "寺庙",
  school: "书院",
  lodging: "客栈",
  med: "药铺",
  food: "酒楼",
  market: "市集",
  travel: "渡口城门",
  land: "山野",
  home: "宅院",
  other: "去处",
};

/**
 * 地名 → 装置类型。判不出就是 other，不硬塞。
 * 注意「的」后面的部分常常才是中心词（「沈记药铺的后院」→ 后院是宅院），
 * 所以先判最后一段；**最后一段判不出时退回全名再判一次**——
 * 「镇武司的牢房」的尾段是「牢房」，靠全名的「司」才认得出这是衙门。
 */
export function placeKind(rawName: string): PlaceKind {
  const name = String(rawName || "").replace(/[（(][^（()）]*[)）]/g, "").trim();
  if (!name) return "other";
  const tail = name.split(/的|之/).pop() || name;
  const target = tail.length >= 2 ? tail : name;
  for (const row of KIND_RULES) if (row.re.test(target)) return row.kind;
  if (target !== name) {
    for (const row of KIND_RULES) if (row.re.test(name)) return row.kind;
  }
  return "other";
}

/**
 * 泛称地名（2026-11-28）：这类不占地图格。
 *
 * 用户点名的「小医馆、小家」就是这一条挡的——不是因为它不重要，
 * 是因为它压根不是一个**名字**：「小医馆」可以有三个，「老王的家」谁家都行。
 * 地图画的是"这世界有哪些地方"，不是"我刚才路过了什么类别的建筑"。
 *
 * 与人物卡那条 isGenericName（店小二不立卡）同一个思路：泛称不立档。
 */
export function isGenericPlace(rawName: string): boolean {
  const s = String(rawName || "").replace(/[（(][^（()）]*[)）]/g, "").trim();
  if (!s) return true;
  if (s.includes("的")) return true; // 老王的家 / 巷口的摊子 / 沈记药铺的后院
  if (/^(一户|一家|某|那|这|几个)/.test(s)) return true;
  if (/^[小老破旧]/.test(s) && s.length <= 3) return true; // 小医馆 / 老茶馆 / 破庙
  if (/^(医馆|药铺|茶馆|酒馆|客栈|铺子|摊子|房子|屋子|院子)$/.test(s)) return true;
  return false;
}

/**
 * 这个地方配不配上地图。
 *
 * 判据的顺序是有讲究的（2026-11-28 真机踩过）：
 *   0. **泛称一律不上**——「小医馆」「小家」挡在这里，与重要不重要无关；
 *   1. 当前所在 / 有人待着 / 世界书写过正文 → 上（这三样是硬分量）；
 *   2. 名字能看出是个什么场所（placeKind ≠ other）→ 上：
 *      「临江渡」「北门城楼」「断桥」没写进世界书也该在图上，玩家走过的地方不能凭空消失；
 *   3. 剩下判不出是什么、又没分量的 → 不上图，进「还没成地方」清单。
 *
 * 第一版曾把第 2 条漏掉，结果临江渡、北门城楼全被挡在"还没成地方"里——
 * 那不是"小地方不统计"，那是地图失明。
 */
export function worthMapping(input: {
  name: string;
  /** 当前所在：必上 */
  isCurrent?: boolean;
  /** 这一刻有几个角色在这（>0 必上，人不能从图上消失） */
  peopleCount?: number;
  /** 世界书里这条有没有正文（≥ 20 字算写过） */
  loreChars?: number;
}): boolean {
  if (isGenericPlace(input.name)) return false;
  if (input.isCurrent) return true;
  if ((input.peopleCount ?? 0) > 0) return true;
  if ((input.loreChars ?? 0) >= 20) return true;
  if (placeKind(input.name) !== "other") return true;
  return false;
}
