/**
 * 游戏本 · 这一轮到底带哪几条世界设定
 *
 * 2026-11-28 之前，游戏本的世界设定有两个来源同时往提示词里灌：
 *   ① `worldLore`（引擎从**小说项目**读世界书，或从快照读）；
 *   ② `narrativeContext`（账本里的**世界卡**）。
 * 玩家在「世界」面板改了一张卡，结果 AI 用的还是项目里那条旧的——改了像没改；
 * 或者同一段设定被写两遍，白烧 token。
 *
 * 现在只有一条：**账本里的世界卡**。
 * 账本还是空的（老存档 / 素材从没搬过）才回落到作者已写的素材，
 * 且是现场构造、不写库——玩家点一次「再导一次」才固化，不替他做决定。
 */

import { selectCardsForContext } from "./narrative/worldcard";
import type { SagaWorldCard } from "./narrative/types";

/** 一轮注入的总条数（含地理兜底） */
export const SAGA_LORE_MAX = 20;
/** 常驻位：留一半给"本轮真提到了"的卡 */
export const SAGA_LORE_RESIDENT = 10;
/** 地理兜底：地名是「此刻在哪」的唯一依据，常驻位被挤掉也要补回来，但别无限补 */
export const SAGA_GEO_FLOOR = 8;
/** 一句话都没命中时的底线条数：给 AI 一个世界，别让它在真空里开写 */
export const SAGA_LORE_FALLBACK = 4;

export interface PickedSagaLore {
  cards: SagaWorldCard[];
  /** 这批是从哪来的：账本（玩家维护的）｜素材（现场兜底） */
  from: "ledger" | "materials";
  /** 地理兜底补进来的条数，供排查用 */
  geoFilled: number;
}

/**
 * @param ledgerCards   账本里的世界卡（玩家在「世界」面板看到的那批）
 * @param fallbackCards 素材现场构造的卡（只在账本为空时用）
 * @param text          本轮票据（处境 + 最近两轮正文行动）
 */
export function pickSagaLore(
  ledgerCards: SagaWorldCard[] | null | undefined,
  fallbackCards: SagaWorldCard[] | null | undefined,
  text: string,
  opts: { max?: number; residentMax?: number; geoFloor?: number; fallback?: number } = {},
): PickedSagaLore {
  const max = Math.max(1, opts.max ?? SAGA_LORE_MAX);
  const residentMax = Math.max(1, opts.residentMax ?? SAGA_LORE_RESIDENT);
  const geoFloor = Math.max(0, opts.geoFloor ?? SAGA_GEO_FLOOR);
  /**
   * 兜底条数（2026-11-28）：连常驻都没有、又一句都没命中时，按优先级给几条底色。
   * 全新一局的第一句常常是「我四处看看」——里面没有任何专有名词，
   * 严格"提到才带"等于让 AI 在真空里开写。只在结果为空时补，不补满。
   */
  const fallback = Math.max(0, opts.fallback ?? SAGA_LORE_FALLBACK);

  const ledger = Array.isArray(ledgerCards) ? ledgerCards : [];
  const fallback_ = Array.isArray(fallbackCards) ? fallbackCards : [];
  const from: "ledger" | "materials" = ledger.length > 0 ? "ledger" : "materials";
  const pool = from === "ledger" ? ledger : fallback_;
  if (!pool.length) return { cards: [], from, geoFilled: 0 };

  const picked = selectCardsForContext(pool, text || "", { max, residentMax, fallback });
  const taken = new Set(picked.map((c) => c.id || c.title));

  /**
   * 地名词表必须全带（沿用 2026-11-27 的判断）：选卡按「常驻 depth / 标题命中」筛，
   * 一条地理条目若既没常驻位、开场正文里又还没提到那个地名，就会被筛掉，
   * 于是「此刻在哪」永远建立不起来（真机：独立游戏本开局 places.current 空）。
   * 这里把 geography 无条件并入，封顶 geoFloor 条。
   */
  const geo = pool
    .filter((c) => c.category === "geography" && c.reviewStatus === "approved" && c.enabled !== false)
    .filter((c) => !taken.has(c.id || c.title))
    .slice(0, geoFloor);

  return { cards: [...picked, ...geo], from, geoFilled: geo.length };
}
