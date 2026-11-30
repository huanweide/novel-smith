/**
 * 语义定向 · 别名与检测统计（2026-11-26）
 *
 * 两条独立的东西放一起，因为都服务「正文里点到一个名字，到底指向谁」：
 *
 * 1) 别名定向（resolveSemanticTarget）：
 *    用户口径——「如果检测老黄=黄老九，那是同等定向；如果不清楚可以不给语义定向」。
 *    铁律：**绝不靠字猜**。中文「老黄」可能是黄老九、黄老八或任何姓黄的人，
 *    自动合并会张冠李戴，比不定向更伤沉浸。只认两种显式证据：
 *      · 角色卡上显式登记的 aliases 字段（玩家/引擎写进去的）
 *      · NE| 描述里明写的「人称X / 又名X / 绰号X」
 *    有证据 → 定向到同一张卡；没证据 → 名字原样返回，走语义降级卡，不硬指。
 *
 * 2) 检测统计（aggregateDetections）：
 *    正文右侧栏要能回答「这一局语义到底检出了什么」——角色 / 物品 / 补扫称呼各几个。
 *    纯聚合，零模型、零副作用，数据全部来自前端已有的 state。
 */

export interface AliasCarrier {
  name: string;
  aliases?: string[];
  /** 卡上任一自由文本字段，从中抽「人称X」这类显式别名声明 */
  background?: string;
  notes?: string;
}

export type ResolveVia = "exact" | "alias" | "none";

export interface ResolveResult {
  /** 最终要打开的名字（命中别名时=主卡名） */
  target: string;
  via: ResolveVia;
}

/** 显式别名句式：「人称老黄」「又名黄老九」「绰号刀客」「号青莲」。不认「老黄冲了上去」这种叙述。 */
const ALIAS_PATTERNS = [
  /人称[「"']?([\u4e00-\u9fa5]{2,6})[」"']?/g,
  /又名[「"']?([\u4e00-\u9fa5]{2,6})[」"']?/g,
  /绰号[「"']?([\u4e00-\u9fa5]{2,6})[」"']?/g,
  /(?:^|[，。；、\s])号[「"']?([\u4e00-\u9fa5]{2,6})[」"']?/g,
];

/**
 * 从一段自由描述里抽显式别名。只认固定句式，抽不到就空——不猜。
 */
export function extractAliases(text: string | undefined | null): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const re of ALIAS_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) out.add(m[1]);
  }
  return [...out];
}

/**
 * 名字 → 目标卡。三级判定，全程确定性：
 *   exact  点击名 = 某张卡的 name（或该卡 aliases 里的显式名）
 *   alias  点击名命中某张卡的 aliases → 定向到那张卡主名
 *   none   都没有 → 名字原样返回，调用方走语义降级（不给假定向）
 */
export function resolveSemanticTarget(name: string, sheets: AliasCarrier[]): ResolveResult {
  const n = (name || "").trim();
  if (!n) return { target: n, via: "none" };
  const cards = (sheets || []).filter(Boolean);
  // 1. 精确命中主名 —— 最高优先，别被别人的别名抢走
  if (cards.some((c) => (c.name || "").trim() === n)) return { target: n, via: "exact" };
  // 2. 命中某张卡显式登记的别名 → 定向到主卡名
  for (const c of cards) {
    const declared = [
      ...(Array.isArray(c.aliases) ? c.aliases : []),
      ...extractAliases(c.background),
      ...extractAliases(c.notes),
    ];
    if (declared.some((a) => (a || "").trim() === n)) {
      return { target: (c.name || "").trim() || n, via: "alias" };
    }
  }
  // 3. 没证据 —— 原样返回，不硬指到「看着像」的人
  return { target: n, via: "none" };
}

export interface DetectionCounts {
  /** NE| 实时检测到的实体名 */
  entities: string[];
  /** CI| 获得、已落背包的物品名 */
  items: string[];
  /** 正文补扫出来的反复称呼（老黄…） */
  addresses: string[];
}

export interface DetectionSummary {
  entities: number;
  items: number;
  addresses: number;
  total: number;
  /** 是否真的检出过东西——全部为 0 时右侧栏不显示，免得空卡碍眼 */
  hasAny: boolean;
}

/** 检测结果计数。名字去重，次数由调用方在别处算；这里只回答「检出了几类几个」。 */
export function aggregateDetections(d: DetectionCounts): DetectionSummary {
  const entities = [...new Set((d.entities || []).filter(Boolean))];
  const items = [...new Set((d.items || []).filter(Boolean))];
  const addresses = [...new Set((d.addresses || []).filter(Boolean))];
  const total = entities.length + items.length + addresses.length;
  return {
    entities: entities.length,
    items: items.length,
    addresses: addresses.length,
    total,
    hasAny: total > 0,
  };
}
