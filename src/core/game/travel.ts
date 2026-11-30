/**
 * 路的远近 · 不管坐标，只管"这一路有多长"（2026-11-28）
 *
 * 用户原话：
 *   「地图应该是不用管距离，比如这里是天临城，点击前往，前往后可点击再进入…
 *    （不用特别在意方位-语义描述即可）」
 *
 * 所以这里**不算米、不算时辰表**，只算一件事：从甲到乙在树上要走多远。
 *   往下走（进）一层 = 一重门；往上走（出）一层 = 要出门，更远；
 *   根与根（两个还没建出归属的地方）= 保守算"出城"，宁远勿近。
 *
 * 这个结果只做三件事：
 *   ① 地图上点「前往」时给一句话（「上街就到」/「出城走大半日」/「出远门」）；
 *   ② 判断是不是远行：远行照去，但正文里要真的走一程、路上可能有事；
 *   ③ 交给提示词当约束——**不许瞬移**。玩家说"去西域"，不能下一句人就到了。
 *
 * 绝不拒绝（这是「自由＝知道此刻能做什么」那条铁律）：
 * 远行不是"不许去"，是"这段路要写出来"。
 */

import { breadcrumbOf, type PlaceTree } from "./place-tree";

export interface TravelEstimate {
  from: string;
  to: string;
  /**
   * 有多远（只用于分档，不是真实距离）：
   *   0 同处 · 1 一重门 · 2 上街/穿城 · 3 出城 · 4+ 远门
   */
  steps: number;
  /** 算不算远行（路上要走好几日；可能出事） */
  far: boolean;
  /** 给正文的一句话，不是给玩家看的数值 */
  phrase: string;
}

/** 远行门槛。到了这一步，正文必须写出路上的一段 */
export const FAR_STEPS = 4;

function phraseOf(steps: number, to: string, goingOut: boolean, targetTier: number, far = false): string {
  if (steps <= 0) return `已经在${to}了`;
  // 远行的说法要统一：去的是「域」「界」这种大地方，哪怕树上只隔三层，
  // 也不能说成"走大半日"——否则提示词里一边写"远行"一边写"路上带一句见闻"，自相矛盾。
  if (far) return `去${to}是出远门，路上要走好几日`;
  // 往上走（离开一个圈）要看**对面的圈有多大**：去州府是出城，回自己院里只是上街
  if (goingOut && targetTier <= 2) return `出城走大半日，才到${to}`;
  if (goingOut && targetTier === 3) return `出门上街，才到${to}`;
  if (steps === 1) return `一重门就到${to}`;
  if (steps === 2) return `上街走一段，才到${to}`;
  if (steps === 3) return `这一路不近，走大半日才到${to}`;
  return `去${to}是出远门，路上要走好几日`;
}

/**
 * 从甲到乙有多远。
 *
 * 算法：两条地址链从根往下比，最后一个相同的名字就是岔路口。
 * 往上爬几层（出门）、往下走几层（进门）——往上每层算两倍，
 * 因为"离开一个圈"比"在一个圈里走"贵：从屋里上街是一重门，
 * 从城去州府却是出城。
 *
 * 目的地的层也参与：去「域」「界」这种大地方，一律按远行算，
 * 不管树上离得多近——那是常识，不是算法。
 */
export function estimateTravel(tree: PlaceTree, from: string, to: string): TravelEstimate {
  const a = String(from || "").trim();
  const b = String(to || "").trim();
  if (!a || !b || a === b) {
    return { from: a, to: b, steps: 0, far: false, phrase: phraseOf(0, b || a, false, 4) };
  }

  const chainA = breadcrumbOf(tree, a);
  const chainB = breadcrumbOf(tree, b);
  // 查不到的地方（还没进树）当成根层的邻居：至少"要走一趟"，不假装它就在隔壁
  const la = chainA.length ? chainA : [a];
  const lb = chainB.length ? chainB : [b];

  let common = 0;
  while (common < la.length && common < lb.length && la[common] === lb[common]) common++;
  const up = la.length - common;
  const down = lb.length - common;
  const targetTier = tree.nodes[b]?.tier ?? 4;

  // 树上距离就是"跨几道门"：进屋和出门都是一道。差别在**去的那一层有多大**，
  // 由 phrase 用 targetTier 表达（出门上街 ≠ 出城去州府）。
  let steps = up + down;
  // 两个并列的根（"天临城"和"青州"还没建出归属）：保守算 3——"要出城"。
  // 给 1 会让 AI 一句"拐个弯"就跨了州。
  if (common === 0 && steps <= 2) steps = 3;
  if (steps <= 0) steps = 1;

  let far = steps >= FAR_STEPS || targetTier <= 1;
  // 判成远行就把档位抬到远行档：不然会出现"far=true 但 steps=3"，提示词里
  // 一边写"远行"一边按近路给约束，自相矛盾。
  if (far && steps < FAR_STEPS) steps = FAR_STEPS;
  far = steps >= FAR_STEPS;

  return {
    from: a,
    to: b,
    steps,
    far,
    phrase: phraseOf(steps, b, up > 0, targetTier, far),
  };
}

/** 给提示词的一行硬约束：不许瞬移 */
export function travelDirective(e: TravelEstimate): string {
  if (!e.to || e.steps <= 0) return "";
  if (e.far) {
    return `从${e.from}到${e.to}是远行（${e.phrase}）。正文必须写出路上的一段，不能一句话就已抵达；`
      + `路上可能遇到人、天气、盘查或变故，但不得因此把玩家拦在原地。`;
  }
  if (e.steps >= 2) {
    return `从${e.from}到${e.to}要穿过一段路（${e.phrase}）。正文里带一句路上的见闻再抵达。`;
  }
  return "";
}
