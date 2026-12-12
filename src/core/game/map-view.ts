/**
 * 嵌套地图 · 布局纯函数（2026-12-02 v3：收敛 + 分区分块）
 *
 * 用户令「地图要收敛，不要这么大」「要有分区分块，不要糊脸」：
 *   · 画布从 1600×800 收到 1000×640——组件把舞台约束成中等卡片（约 740px 宽），
 *     适配率回到 ~0.74，字号不用缩成蚂蚁；
 *   · 一层不再是一整片等大网格，而是**分区**：有下级的地方自成一块（块里摆出
 *     它的孩子名牌），没有下级的按层级（界/域/州/城/处）归块——每块一条带名
 *     的头部横带，块内成员 3 列排布，末行不满居中。
 *
 * 留下来的判据（示范页用真 bug 换的）：
 *   1. **视距 LOD**：进到哪层，哪层才摊开孩子（lodDepth = 焦点层 + 1）；
 *   2. **分页**：一层多于 9 个分页，同一区内格子大小全等；
 *   3. **聚焦贴边**：块内切填满视野，视野越出画布边缘时贴边。
 *
 * 纯函数、零 IO、零 React——布局与取景都能对着单测念。
 */

export const MAP_W = 1000;
export const MAP_H = 640;
/** 一层一页最多几个块：9 → 区内 3 列排布 */
export const MAP_PAGE = 9;
/** 聚焦时块占视野的比例：进入 0.92（几乎满视野）、选定 0.88 */
export const FOCUS_FILL_ENTER = 0.92;
export const FOCUS_FILL_SELECT = 0.88;
/**
 * 容器块的嵌套预览（示范页定版的中枢各城样式）：
 * 格子里塞得下（≥ 阈值）时，容器块里摆出前几个孩子的名牌——
 * 「中枢各城」里能看到九座城，不用进去了才知道里面有什么。
 */
export const MAP_PREVIEW_MAX = 6;
export const MAP_PREVIEW_MIN_W = 280;
export const MAP_PREVIEW_MIN_H = 150;
/** 分区头部横带的高度（区的门牌：名字 + 几处） */
export const ZONE_BAND_H = 26;
/** 分区里成员列数 */
export const ZONE_COLS = 3;

export interface MapNodeLite {
  name: string;
  parent: string;
  depth: number;
  children: string[];
  /** 分区用：界的归界块、处的归处块（不传按「处」兜底） */
  tierLabel?: string;
  /** 有子层才能「进入」 */
  childCount?: number;
  /** 分页游标（nodeKey → 当前页），由调用方持有（React state） */
}

export interface MapTile {
  /** place＝地点块；zone＝分区头部横带（不点、不当格子） */
  kind?: "place" | "zone";
  name: string;
  /** zone 块专用：这一区有几个成员 */
  count?: number;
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

export interface MapZone {
  /** 区名：容器用自己的名字，散块用层级（界 / 处 …） */
  name: string;
  members: string[];
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 8;
const ZONE_GAP = 8;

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
 * 分区分块（2026-12-02 用户令）：把这一层的块按**层级**归进几区
 * （界 / 域 / 州 / 城 / 处 …）——层级是这条数据里唯一真实的「区域语义」。
 * 容器块的孩子名牌摆在自己肚子里（示范页「中枢各城」的样子）；
 * 区的先后跟条目原序走。只有一个区时照常整幅铺（有横带，不糊脸）。
 */
export function zonesOf(items: string[], nodes: Record<string, MapNodeLite>): MapZone[] {
  const byLabel = new Map<string, string[]>();
  const order: string[] = [];
  for (const name of items) {
    const n = nodes[name];
    if (!n) continue;
    const label = n.tierLabel || "处";
    const arr = byLabel.get(label);
    if (arr) arr.push(name);
    else {
      byLabel.set(label, [name]);
      order.push(label);
    }
  }
  return order.map((label) => ({ name: label, members: byLabel.get(label) || [] }));
}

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
  const { nodes, roots } = input;
  const pages = input.pages || {};
  const tiles: MapTile[] = [];
  const { items, focusDepth } = focusChildren(nodes, roots, input.focusId);

  // 分页（分区之前先分页：同一区内格子全等这一条判据不变）
  const pageCount = Math.max(1, Math.ceil(items.length / MAP_PAGE));
  const key = pageKeyOf(input.focusId || "world");
  const cur = Math.min(Math.max(0, pages[key] || 0), pageCount - 1);
  const pageItems = items.slice(cur * MAP_PAGE, (cur + 1) * MAP_PAGE);
  const n = pageItems.length;
  if (!n) return tiles;

  // ── 分区分块 ──
  const zones = zonesOf(pageItems, nodes);
  // 格子高度是**满页常数**（3 行满页的高度）：页与页之间格子一样大——
  // 旧版按「本页行数」比例分高度，翻到只有 5 个的尾页格子会突然变大（示范页踩过）
  const FULL_ROWS = Math.ceil(MAP_PAGE / ZONE_COLS);
  const CELL_H = (MAP_H - ZONE_BAND_H - GAP * (FULL_ROWS - 1)) / FULL_ROWS;
  // 每区的行数决定它占多高；全部区加起来超出画布才整体压缩（少见的脏数据形态）
  const zoneRows = zones.map((z) => Math.max(1, Math.ceil(z.members.length / ZONE_COLS)));
  const totalRows = zoneRows.reduce((a, b) => a + b, 0);
  const bandTotal = ZONE_BAND_H * zones.length;
  const gapTotal = ZONE_GAP * (zones.length - 1);
  const naturalH = bandTotal + gapTotal + totalRows * CELL_H + GAP * (totalRows - zones.length);
  const squeeze = naturalH > MAP_H ? MAP_H / naturalH : 1;

  let y = (naturalH < MAP_H ? (MAP_H - naturalH) / 2 : 0) / (squeeze < 1 ? squeeze : 1);
  zones.forEach((zone, zi) => {
    // 分区头部横带（门牌）：整幅宽，不点
    const bandH = ZONE_BAND_H * squeeze;
    tiles.push({
      kind: "zone",
      name: zone.name,
      count: zone.members.length,
      x: 0,
      y: Math.round(y),
      w: MAP_W,
      h: Math.round(bandH),
      depth: Math.max(0, focusDepth + 1),
      childCount: 0,
    });
    y += bandH;

    // 区内成员：3 列网格，格子高度定死；末行不满居中
    const rows = zoneRows[zi];
    const ch = CELL_H * squeeze;
    const cw = (MAP_W - GAP * (ZONE_COLS - 1)) / ZONE_COLS;
    const m = zone.members.length;
    const lastRowCount = m - (rows - 1) * ZONE_COLS;
    const lastRowOffset = lastRowCount < ZONE_COLS ? (MAP_W - (lastRowCount * cw + (lastRowCount - 1) * GAP)) / 2 : 0;

    zone.members.forEach((name, i) => {
      const node = nodes[name];
      if (!node) return;
      const childCount = node.childCount ?? node.children.length;
      // 嵌套预览：容器块且格子塞得下才塞（阈值判据在常量上，改一处全局生效）
      const kids =
        childCount > 0 && cw >= MAP_PREVIEW_MIN_W && ch >= MAP_PREVIEW_MIN_H
          ? node.children.filter((c) => nodes[c]).slice(0, MAP_PREVIEW_MAX)
          : undefined;
      const row = Math.floor(i / ZONE_COLS);
      const col = i % ZONE_COLS;
      tiles.push({
        kind: "place",
        name,
        x: Math.round((row === rows - 1 ? lastRowOffset : 0) + col * (cw + GAP)),
        y: Math.round(y + row * (ch + GAP)),
        w: Math.round(cw),
        h: Math.round(ch),
        depth: Math.max(0, focusDepth + 1),
        childCount,
        ...(kids ? { kids } : {}),
        ...(pageCount > 1 ? { pageCount, pageCur: cur, pageKey: key } : {}),
      });
    });

    y += rows * ch + (rows - 1) * GAP * squeeze + (zi < zones.length - 1 ? ZONE_GAP * squeeze : 0);
  });
  return tiles;
}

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
