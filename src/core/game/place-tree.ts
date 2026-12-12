/**
 * 地点树 · 一处地方装另一处地方（2026-11-28）
 *
 * 用户要的地图是嵌套的：「这里是天临城，点击前往，前往后可点击再进入」。
 * 也就是——地图不画坐标，画**归属**：天临城在青州，北门城楼在天临城。
 *
 * 数据从哪来（按可信度排序，全都不用模型）：
 *   1. **字面包含**：已知地名里，被这个名字包含、且更短的那个，就是它的父。
 *      「天临城北宅」包含「天临城」→ 北宅在天临城里。这一条最硬，
 *      因为它就是中文地名的构造方式（大名单字 + 小名）。
 *   2. **显式声明**：存档里已经记下的父子（`parents`），优先于推断。
 *   3. 都没有 → 它是根（跟别的根并列一层）。
 *
 * 为什么不用"正文里说过 X 在 Y 里"来推：
 *   那是要读正文猜关系，猜错的代价是整张地图挂错枝，而且不能复核。
 *   字面包含错不了——「天临城北宅」就算不在地图上，它也确实是天临城的宅子。
 *
 * 纯函数、零 IO。
 */

import { canNest, tierOf, type PlaceTier } from "./place-grammar";

export interface PlaceNode {
  name: string;
  tier: PlaceTier;
  /** 父地名；空串 = 根 */
  parent: string;
  children: string[];
  /** 从根往下数第几层（0 起）；孤儿也至少是 0 */
  depth: number;
}

export interface PlaceTree {
  nodes: Record<string, PlaceNode>;
  /** 根地名（没有父的），按输入顺序 */
  roots: string[];
}

export const EMPTY_TREE: PlaceTree = { nodes: {}, roots: [] };

/** 这个名字能不能当那个名字的父：字面包含 + 层合法 */
function parentCandidate(child: string, parent: string, childTier: PlaceTier): boolean {
  if (!child || !parent || child === parent) return false;
  if (parent.length >= child.length) return false;
  if (!child.includes(parent)) return false;
  // 「天临城」包含「天临」？已知地名里未必有「天临」，有也不该当父——
  // 靠层判：父必须比子浅，且装得下。
  return canNest(tierOf(parent), childTier);
}

/**
 * 建树。
 *
 * @param names 已知地名（按首次听到的顺序，稳定输出靠它）
 * @param explicitParents 存档里显式记下的父子（可空）
 * @param loreText 世界书里每个地名写了什么（可空）。
 *   这是第三条来源，也是唯一能建出「天临城在青州」这种**字面上看不出来**的关系的证据：
 *   作者写「临江渡」时正文里提到"天临城"，那这处渡口就在天临城的地界上。
 *   只认"提到自己该在的更大那个圈"（更浅的层），不认模糊的词。
 */
export function buildPlaceTree(
  names: string[],
  explicitParents?: Record<string, string> | null,
  loreText?: Record<string, string> | null,
): PlaceTree {
  const list = Array.from(new Set((names || []).map((n) => String(n || "").trim()).filter(Boolean)));
  if (!list.length) return { nodes: {}, roots: [] };
  const known = new Set(list);
  const explicit = explicitParents && typeof explicitParents === "object" ? explicitParents : {};
  const lore = loreText && typeof loreText === "object" ? loreText : {};

  const nodes: Record<string, PlaceNode> = {};
  const parentOf: Record<string, string> = {};

  for (const name of list) {
    // ① 显式父优先。这里只校验「父确实比子浅」，不套 CAN_HOLD——
    //    人已经明确说了"这三个是嵌套的"（东荒 › 天神州 › 天临城），
    //    系统再拿自己的层级表去否他，就是拿规则压事实。
    const declared = String(explicit[name] || "").trim();
    if (declared && known.has(declared) && declared !== name && tierOf(declared) < tierOf(name)) {
      parentOf[name] = declared;
      continue;
    }
    // ② 字面包含：候选取**最长**那个（「天临城北宅」该挂「天临城」而不是「城」）
    const cands = list
      .filter((other) => parentCandidate(name, other, tierOf(name)))
      .sort((a, b) => b.length - a.length);
    if (cands.length) {
      parentOf[name] = cands[0];
      continue;
    }
    // ③ 作者自己的描述：这条地方的世界书正文里提到了一个**更大**的地方，那就是它的宿主。
    //    只看 tier 严格更浅的（避免两处同级地方因为互提而挂成一串），取最深的那个（最近的家）。
    const body = String(lore[name] || "");
    if (body) {
      const byTier = list
        .filter((other) => other !== name && body.includes(other))
        .filter((other) => canNest(tierOf(other), tierOf(name)))
        .sort((a, b) => tierOf(b) - tierOf(a));
      if (byTier.length) parentOf[name] = byTier[0];
    }
  }

  // 防环：A 的父是 B、B 的父是 A（显式声明写反了）。一路往上走，撞到自己就断开
  for (const name of list) {
    let cursor = parentOf[name];
    const seen = new Set<string>([name]);
    while (cursor) {
      if (seen.has(cursor)) {
        delete parentOf[name];
        break;
      }
      seen.add(cursor);
      cursor = parentOf[cursor];
    }
  }

  for (const name of list) {
    nodes[name] = {
      name,
      tier: tierOf(name),
      parent: parentOf[name] || "",
      children: [],
      depth: 0,
    };
  }
  const roots: string[] = [];
  for (const name of list) {
    if (parentOf[name]) nodes[parentOf[name]].children.push(name);
    else roots.push(name);
  }
  // 深度：从根往下数。孤儿（父不在清单里）算 0
  const walk = (name: string, depth: number, guard: Set<string>) => {
    if (guard.has(name)) return;
    guard.add(name);
    const node = nodes[name];
    if (!node) return;
    node.depth = depth;
    for (const c of node.children) walk(c, depth + 1, guard);
  };
  const guard = new Set<string>();
  for (const r of roots) walk(r, 0, guard);

  return { nodes, roots };
}

/** 从根到它自己：斗界 › 西域 › 青州 › 天临城 */
export function breadcrumbOf(tree: PlaceTree, name: string): string[] {
  const out: string[] = [];
  const guard = new Set<string>();
  let cursor = String(name || "").trim();
  while (cursor && tree.nodes[cursor] && !guard.has(cursor)) {
    guard.add(cursor);
    out.unshift(cursor);
    cursor = tree.nodes[cursor].parent;
  }
  return out;
}

export function childrenOf(tree: PlaceTree, name: string): string[] {
  return tree.nodes[String(name || "").trim()]?.children || [];
}

/** 同父的兄弟（含自己）：这一层并列能"前往"的地方 */
export function siblingsOf(tree: PlaceTree, name: string): string[] {
  const node = tree.nodes[String(name || "").trim()];
  if (!node) return [];
  const list = node.parent ? tree.nodes[node.parent]?.children || [] : tree.roots;
  return list.length ? [...list] : [node.name];
}

export interface PlaceLevel {
  /** 当前正在看的那一层是谁（空串 = 看根层） */
  focus: string;
  /** 面包屑：从最外层到 focus */
  breadcrumb: string[];
  /** 这一层要画的地方 */
  items: string[];
  /** 这层里哪些地方还能再进去 */
  enterable: string[];
  /** 父层是谁（回上层用）；空串 = 已经在最外面 */
  parent: string;
}

/**
 * 当前这一层画什么。
 *
 * 规矩：
 *   · focus 有子 → 画它的子（"进去之后看到里面"）
 *   · focus 没有子 → 画它的兄弟（这地方是一间屋子，看到的是同一层的其它地方）
 *   · focus 为空或查不到 → 画根层
 *
 * 为什么"没子就画兄弟"：从「北门城楼」点进去，它里面没有登记过东西，
 * 界面上不该变成一片空白——它还在天临城里，那就把城里的其它地方摆出来。
 */
export function levelOf(tree: PlaceTree, focus?: string | null): PlaceLevel {
  const name = String(focus || "").trim();
  const node = name ? tree.nodes[name] : undefined;
  if (!node) {
    const items = [...tree.roots];
    return {
      focus: "",
      breadcrumb: [],
      items,
      enterable: items.filter((n) => childrenOf(tree, n).length > 0),
      parent: "",
    };
  }
  const kids = node.children;
  const items = kids.length ? [...kids] : siblingsOf(tree, name);
  return {
    focus: name,
    breadcrumb: breadcrumbOf(tree, name),
    items,
    enterable: items.filter((n) => childrenOf(tree, n).length > 0),
    parent: node.parent,
  };
}

/**
 * 一处地方在世界里的"地址"（给提示词用）。
 * 不写坐标、不写距离——用户明确说过不用管方位。
 */
export function addressOf(tree: PlaceTree, name: string): string {
  const chain = breadcrumbOf(tree, name);
  return chain.length ? chain.join(" › ") : String(name || "");
}
