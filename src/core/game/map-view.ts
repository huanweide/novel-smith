/**
 * 全屏嵌套地图 · 布局纯函数（2026-12-02）
 *
 * 从示范页（_design/地图嵌套示范）移植的骨架，砍掉真机没有数据支撑的模式：
 *   · 方位平铺：地名没有方位数据，不造无米之炊——一律大小全等的均匀网格；
 *   · 画中画：一种看法就够；
 *   · 界页签：树自己会分层，面包屑 + 进入/返回已覆盖。
 *
 * 留下来的三条判据（示范页用真 bug 换的）：
 *   1. **视距 LOD**：进到哪层，哪层才摊开孩子（lodDepth = 焦点层 + 1），
 *      否则一次摊开整棵树，深层碎成渣；
 *   2. **分页**：一层地方多于 9 个就分页，格子大小不因地方多而缩没；
 *   3. **聚焦贴边**：块内切填满视野，视野越出画布边缘时贴边——
 *      拿邻近块的内容补边，不露画布外的纸面。
 *
 * 纯函数、零 IO、零 React——布局与取景都能对着单测念。
 */

export const MAP_W = 1600;
export const MAP_H = 800;
/** 一层一页最多几个块：9 → 3×3，格子够大、字够大（示范页定版） */
export const MAP_PAGE = 9;
/** 聚焦时块占视野的比例：进入 0.92（几乎满视野）、选定 0.88 */
export const FOCUS_FILL_ENTER = 0.92;
export const FOCUS_FILL_SELECT = 0.88;
/**
 * 容器块的嵌套预览（2026-12-02，示范页的样子）：
 * 格子塞得下（≥ 阈值）时，容器块里摆出前几个孩子的名牌——
 * 「中枢各城」里能看到九座城，不用进去了才知道里面有什么。
 */
export const MAP_PREVIEW_MAX = 6;
export const MAP_PREVIEW_MIN_W = 320;
export const MAP_PREVIEW_MIN_H = 230;

export interface MapNodeLite {
  name: string;
  parent: string;
  depth: number;
  children: string[];
  /** 有子层才能「进入」 */
  childCount?: number;
  /** 分页游标（nodeKey → 当前页），由调用方持有（React state） */
}

export interface MapTile {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  /** 这一块下有多少层（0 = 叶子） */
  childCount: number;
  /** 嵌套预览：格子里塞得下时，摆出容器块的前几个孩子（名牌，可点选） */
  kids?: string[];
  /** 分页器：这层共几页（只在有分页的父块上 >1） */
  pageCount?: number;
  pageCur?: number;
  /** 分页组键（翻页写回用） */
  pageKey?: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 9;
const PAD = [16, 12, 10, 7, 7, 7];
/** 每层块头高度：名 + 简介要装得下（示范页定版 [48,84,56,42,34,34]） */
const HEAD = [48, 84, 56, 42, 34, 34];

/** 焦点层的子清单：有子进子（「进去看里面」），没子看兄弟（屋子也要有东西可看） */
export function focusChildren(nodes: Record<string, MapNodeLite>, roots: string[], focusId: string): { items: string[]; focusDepth: number; parent: string } {
  const focus = String(focusId || "");
  const node = focus ? nodes[focus] : undefined;
  if (!node) {
    return { items: [...roots], focusDepth: -1, parent: "" };
  }
  const kids = node.children.filter((c) => nodes[c]);
  if (kids.length) return { items: kids, focusDepth: node.depth, parent: node.parent };
  // 叶子：画同层兄弟（含自己）——空白界面不如把邻居摆出来
  const sibs = node.parent && nodes[node.parent] ? nodes[node.parent].children.filter((c) => nodes[c]) : [...roots];
  return { items: sibs.length ? sibs : [node.name], focusDepth: node.depth, parent: node.parent };
}

/** 分页键：父块名 + 组序（同一块可能多组，现在每组一层） */
const pageKeyOf = (parentName: string) => `p:${parentName}`;

/**
 * 布整棵树的可见部分。
 *
 * @param pages 各分页组的当前页（缺省 0）
 */
export function layoutMap(input: {
  nodes: Record<string, MapNodeLite>;
  roots: string[];
  focusId: string;
  lodDepth: number;
  pages?: Record<string, number>;
}): MapTile[] {
  const { nodes, roots, lodDepth } = input;
  const pages = input.pages || {};
  const tiles: MapTile[] = [];
  const { items, focusDepth } = focusChildren(nodes, roots, input.focusId);

  // 分页
  const pageCount = Math.max(1, Math.ceil(items.length / MAP_PAGE));
  const key = pageKeyOf(input.focusId || "world");
  const cur = Math.min(Math.max(0, pages[key] || 0), pageCount - 1);
  const pageItems = items.slice(cur * MAP_PAGE, (cur + 1) * MAP_PAGE);

  // 均匀网格：块大小全等。格子数按**满页容量**算——每一页的块都一样大，
  // 翻页不会一块突然变大（示范页踩过：每页独立算格，翻页块忽大忽小）。
  // 行列取整的判据（示范页踩过 4-4-1 的丑）：先不浪费格子（cols×rows 恰好 ≥ PAGE
  // 且空位最少），再挑长宽比最贴画布的——PAGE=9、画布 2:1 → 3×3，不是 4×3。
  const n = pageItems.length;
  if (!n) return tiles;
  let colsN = MAP_PAGE;
  let rowsN = 1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let c = 1; c <= MAP_PAGE; c += 1) {
    const r = Math.ceil(MAP_PAGE / c);
    const waste = c * r - MAP_PAGE;
    const aspect = c / r;
    const score = waste * 2 + Math.abs(aspect - MAP_W / MAP_H);
    if (score < bestScore) {
      bestScore = score;
      colsN = c;
      rowsN = r;
    }
  }
  const cw = (MAP_W - GAP * (colsN - 1)) / colsN;
  const ch = (MAP_H - GAP * (rowsN - 1)) / rowsN;
  // 末行不满时居中（示范页的样子）：最后一行只剩 2 块就摆在中间，不沉在左下角
  const rowsShown = Math.ceil(n / colsN);
  const lastRowCount = n - (rowsShown - 1) * colsN;
  const lastRowOffset = lastRowCount < colsN ? (MAP_W - (lastRowCount * cw + (lastRowCount - 1) * GAP)) / 2 : 0;

  pageItems.forEach((name, i) => {
    const node = nodes[name];
    if (!node) return;
    const childCount = node.childCount ?? node.children.length;
    // 嵌套预览：容器块且格子塞得下才塞（阈值判据在常量上，改一处全局生效）
    const kids =
      childCount > 0 && cw >= MAP_PREVIEW_MIN_W && ch >= MAP_PREVIEW_MIN_H
        ? node.children.filter((c) => nodes[c]).slice(0, MAP_PREVIEW_MAX)
        : undefined;
    const row = Math.floor(i / colsN);
    const col = i % colsN;
    tiles.push({
      name,
      x: Math.round((row === rowsShown - 1 ? lastRowOffset : 0) + col * (cw + GAP)),
      y: Math.round(row * (ch + GAP)),
      w: Math.round(cw),
      h: Math.round(ch),
      depth: Math.max(0, focusDepth + 1),
      childCount,
      ...(kids ? { kids } : {}),
      ...(pageCount > 1 ? { pageCount, pageCur: cur, pageKey: key } : {}),
    });
  });
  return tiles;
}

/**
 * 深层的摊开：焦点块内部的孩子（下一层）。
 * 与 layoutMap 配合：组件先画焦点层网格（layoutMap），进入某块时换 focusId 重算——
 * 没有「同一屏摊多层」的需求（LOD 判据：进到哪层哪层才摊开）。
 */

/**
 * 聚焦取景：块内切填满视野（fill），中心对准；视野越出画布边缘时贴边。
 *
 * 平移的推导：screen = fit偏移 + base×(世界坐标×s + t)，要块中心落到舞台中心，
 * 解出 t = W/2 − cx×s（base 在两边恰好约掉——示范页 v6 修正过的那个）。
 *
 * @returns fit 层不变；world 层的 { tx, ty, s }
 */
export function focusTransform(
  rect: Rect,
  stageW: number,
  stageH: number,
  fitScale: number,
  fill: number
): { tx: number; ty: number; s: number } {
  const sw = Math.max(1, stageW);
  const sh = Math.max(1, stageH);
  let s = Math.min(MAP_W / rect.w, MAP_H / rect.h) * fill;
  // 块完整可见：屏显不超过视口的 96%——右上角的「所在」徽标不许被裁掉
  //（真机踩过：舞台窄时块屏显超宽，徽标跑出视口）
  s = Math.min(s, (sw * 0.96) / (fitScale * rect.w), (sh * 0.96) / (fitScale * rect.h));
  s = Math.max(s, fitScale * 0.9); // 不比全景小太多
  const vw = sw / (fitScale * s);  // 视野（世界坐标）
  const vh = sh / (fitScale * s);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const clampX = vw >= MAP_W ? MAP_W / 2 : Math.max(vw / 2, Math.min(MAP_W - vw / 2, cx));
  const clampY = vh >= MAP_H ? MAP_H / 2 : Math.max(vh / 2, Math.min(MAP_H - vh / 2, cy));
  return { tx: MAP_W / 2 - clampX * s, ty: MAP_H / 2 - clampY * s, s };
}

/** 整画布适配（界级/根层视图）：居中放进舞台 */
export function fitTransform(stageW: number, stageH: number): { tx: number; ty: number; s: number } {
  const s = Math.min(stageW / MAP_W, stageH / MAP_H) * 0.995;
  return {
    tx: (stageW - MAP_W * s) / 2,
    ty: (stageH - MAP_H * s) / 2,
    s,
  };
}
