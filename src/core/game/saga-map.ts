/**
 * 游戏本地图 —— 把"谁在哪"画成一张可核对的格子表
 *
 * 移植自 novel-forge 的世界地图，但**数据源换成本项目已有的东西**：
 *   地点：世界书 category=geography（与意图盘同源，口径必须一致）
 *   人物位置：`saga.characterSheets[name].status.location`（人物档案里就有这一栏）
 *   关系：`saga.relations`（{ 角色名: { level, reason } }，负数=敌意）
 *
 * 三条硬判据（原样保留，因为它们是用真 bug 换来的）：
 *   1. **位置必须由数据唯一决定**：同一份档案每次打开都在同一格，能对着念、能核对。
 *      所以走格子表，不做力导向——力导向每次位置都不同，玩家记不住，也没法核对。
 *   2. **画线必须先掌握坐标**：人物在格内用固定槽位排（下标的排列组合），
 *      把点交给 flex 布局再连线，线一定错位。
 *   3. **没有位置就不画在图上**：不知道某人在哪，就进「行踪不明」，
 *      不推测、不硬塞进某个格子——猜错比留白更伤。
 *
 * 纯函数、零 IO、零 LLM。
 */

import { placeKind, worthMapping, type PlaceKind } from "./place-tier";
import { buildPlaceTree, levelOf, addressOf, childrenOf, type PlaceTree } from "./place-tree";

export interface MapPerson {
  name: string;
  /** 主角自己：实心标记，永远排第一 */
  isPlayer?: boolean;
  /** 与主角的关系值（saga.relations），没有就不给颜色 */
  level?: number;
}

export interface MapCell {
  place: string;
  /** 这里是什么地方（官署/酒楼/药铺…）：地图上用一个字标出来，玩家不用猜「这格能干嘛」 */
  kind: PlaceKind;
  people: MapPerson[];
  /** 当前所在地 */
  isCurrent: boolean;
  /** 还有几个人没画下（格子放不下时报数，不静默丢人） */
  overflow: number;
}

export interface MapRelation {
  name: string;
  level: number;
  label: string;
}

/**
 * 嵌套视图（2026-11-28）。
 *
 * 用户要的不是坐标表，是「这里是天临城，点击前往，前往后可点击再进入」。
 * 所以地图多一层状态：**正在看哪一层**（focus）。它不是存档，只是浏览位置——
 * 点开青州看它下面的城，不代表人走到了青州。
 */
export interface MapNest {
  /**
   * 最外层的名字（2026-11-28）：整个世界的书名/世界名。
   * 有了它，面包屑才是「三垣江湖 › 东荒 › 天神州 › 天临城」——
   * 一路能点到最外面，而不是到"东荒"就没了。
   */
  world: string;
  /** 面包屑：斗界 › 西域 › 青州 › 天临城（到 focus 为止，可点回上层） */
  breadcrumb: string[];
  /** 这一层里所有地方（格子装不下的也列出来，界面能滚） */
  level: string[];
  /** 这一层里哪些还能再进去 */
  enterable: string[];
  /**
   * 这一层一共有多少人（2026-11-28 自查）。
   * 不能用"画出来的格子里的名字"去数：格子封顶 12 个，超了人数就少报，
   * 玩家会以为这一层就这几个人。
   */
  heads: number;
  /** 回上层用；空串 = 已经在最外层 */
  parent: string;
  /** 玩家此刻在哪的完整地址；空串 = 不知道 */
  here: string;
}

export interface SagaMap {
  cols: number;
  rows: number;
  /** row-major，长度 = cols × rows；空格子为 null */
  cells: Array<MapCell | null>;
  /** 档案里没有位置的人 */
  unplaced: MapPerson[];
  relations: MapRelation[];
  stats: { places: number; people: number; placed: number; unplaced: number };
  /** 有名字但没上图的地方（世界书里只写了一行、也没人待着的）——
   *  不画不代表不知道，列出来备查，免得玩家以为地图漏了。 */
  unshown?: Array<{ place: string; kind: PlaceKind }>;
  /** 嵌套：面包屑 / 这一层 / 能进去的（老调用方不读，不影响） */
  nest?: MapNest;
}

/** 每格最多显示几个人（再多就压成一行小字，看不清等于没画） */
export const MAP_PER_CELL = 4;

/**
 * 关系值 → 人话。数字玩家记不住，也不该记。
 * 分档依据：|level| < 20 基本是泛泛之交；≥50 才算"说得上话"；≥80 是过命的交情或死仇。
 */
export function relationLabel(level: number): string {
  if (level >= 80) return "生死之交";
  if (level >= 50) return "亲厚";
  if (level >= 20) return "相熟";
  if (level > -20) return "泛泛";
  if (level > -50) return "有隙";
  if (level > -80) return "仇怨";
  return "不共戴天";
}

function placeKey(s: string): string {
  return (s || "").trim();
}

/**
 * 排序：当前所在 → 人多 → 人少 → 空。
 * 为什么不按世界书顺序：地图是给人"现在该看哪"的，
 * 空格子在最后垫底，才不会让一屏全是没人的地方。
 */
function orderCells(cells: Array<{ place: string; people: MapPerson[]; isCurrent: boolean }>): typeof cells {
  return [...cells].sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (a.people.length !== b.people.length) return b.people.length - a.people.length;
    return 0;
  });
}

export function buildSagaMap(input: {
  /** 已知地点（世界书 geography + knownLocations，已去重） */
  places: string[];
  /** 当前所在（可能为空——没写清就不标） */
  currentPlace?: string;
  /** 主角名（可空） */
  playerName?: string;
  /** 人物档案里的人：名字 + 位置 */
  people?: Array<{ name: string; place?: string; level?: number }>;
  /** 与主角的关系表 */
  relations?: Record<string, { level?: number; reason?: string }>;
  /**
   * 每个地方的分量（2026-11-28）：{ 地名: { loreChars } }。
   * **只有传了它才过滤**——不传就保持老行为（传什么上什么），
   * 否则老调用方和单测会因为"没写世界书"被静默清空。
   */
  placeMeta?: Record<string, { loreChars?: number; content?: string }>;
  /** 存档里显式记下的父子（{ 临江渡: "天临城" }），可空 */
  placeParents?: Record<string, string> | null;
  // 浏览焦点：看哪一层（不改存档）。`undefined/null` = 没指定（自动落在当前所在那一层）；
  // 空串是**有意义的**——"我要看最外面那一层"（2026-11-28：不然点世界名永远回不去）
  focus?: string | null;
  /** 世界名：面包屑最外面那一层（书 / 世界的名字），空就不显示 */
  worldName?: string;
  /** 最多几列：右栏窄，默认 2 */
  maxCols?: number;
  /** 最多几个格子 */
  maxCells?: number;
}): SagaMap {
  const maxCols = Math.max(1, Math.min(input.maxCols ?? 2, 4));
  const maxCells = Math.max(1, input.maxCells ?? 6);

  const relationMap = input.relations || {};
  const playerName = (input.playerName || "").trim();
  const current = placeKey(input.currentPlace || "");

  // 人物：主角单独标记；位置按档案
  const people: MapPerson[] = [];
  const byPlace = new Map<string, MapPerson[]>();
  const unplaced: MapPerson[] = [];

  for (const p of input.people || []) {
    const name = (p.name || "").trim();
    if (!name) continue;
    const isPlayer = !!playerName && name === playerName;
    const level = typeof p.level === "number" ? p.level : relationMap[name]?.level;
    const person: MapPerson = { name, isPlayer, level };

    const place = placeKey(p.place || "");
    // 人物档案写了位置就信它——世界书的地名表常常不全，
    // 反过来把"知道在哪的人"丢进行踪不明，是更糟的谎。
    if (place) {
      const list = byPlace.get(place) || [];
      list.push(person);
      byPlace.set(place, list);
    } else {
      unplaced.push(person);
    }
    people.push(person);
  }

  // 地点集合：已知地点 ∪ 有人待着的地点（档案里写了、但世界书没登记的地方也要出现）
  const allPlaces = Array.from(new Set([...input.places.map(placeKey), ...Array.from(byPlace.keys())]))
    .filter(Boolean);

  /**
   * 建树（2026-11-28）：三层证据依次是「显式归属 → 字面包含 → 世界书正文里提到」。
   * 全部纯计算，老存档不需要任何迁移——没有 parents 也能从「天临城北宅」包含「天临城」建出来。
   */
  const loreText: Record<string, string> = {};
  for (const p of allPlaces) {
    const body = input.placeMeta?.[p]?.content;
    if (typeof body === "string" && body) loreText[p] = body;
  }
  const tree: PlaceTree = buildPlaceTree(allPlaces, input.placeParents, loreText);

  /**
   * 看哪一层。
   *
   * 没指定 focus（null/undefined）→ 自动落在「当前所在的那一层」：
   * 玩家打开地图，先要看到的是"我现在在哪一片、周围有什么"，不是最外层的世界总图。
   * 但**空串是有意义的**：玩家点面包屑第一格（世界名）就是"我要看最外面"，
   * 这时不能再被 autofocus 拽回当前层——真机踩到：点世界名点了没反应。
   */
  const hereNode = current ? tree.nodes[current] : undefined;
  const hasFocus = input.focus !== undefined && input.focus !== null;
  const autoFocus = hasFocus ? String(input.focus) : (hereNode?.parent || "");
  const level = levelOf(tree, autoFocus);
  const inLevel = new Set(level.items);

  /**
   * 上图过滤（2026-11-28）：只留"有分量"的地方。
   * 判据见 place-tier.worthMapping——「小医馆、小家」就是这么沉下去的：
   * 没人待、不是当前所在、世界书里也没写过它，就不占一格。
   * 被挡下的不丢：进 unshown 清单，地图底下列出来备查。
   *
   * 只在这一层里筛：别的地方属于别的层，混进来会让"进去/回上层"失去意义。
   */
  const meta = input.placeMeta;
  const kept: string[] = [];
  const unshown: Array<{ place: string; kind: PlaceKind }> = [];
  for (const p of allPlaces) {
    const peopleCount = (byPlace.get(p) || []).length;
    const isCurrent = p === current;
    /**
     * 有下级的地方必上（2026-11-28 真机）：前置骨架里的「东荒」「天神州」既没人在、
     * 世界书里也没单独写过它，被"分量"判据挡掉之后，地图上 `0 处`——
     * 骨架写进去了却没法点，等于没写。能装下别处的地方本身就是有分量的。
     */
    const hasKids = childrenOf(tree, p).length > 0;
    const pass = meta
      ? hasKids || worthMapping({ name: p, isCurrent, peopleCount, loreChars: meta[p]?.loreChars ?? 0 })
      : true;
    if (!pass) {
      unshown.push({ place: p, kind: placeKind(p) });
      continue;
    }
    if (inLevel.has(p)) kept.push(p);
  }
  /**
   * 这一层一个都没留下时不分层（退回全量）：
   * 进了一个还没写过的圈，界面不该变成白板——宁可把别处的也摆出来，让人有地方可点。
   *
   * 截断前先按权重排（2026-11-28 自查）：格子上限 12，直接 slice 会按世界书顺序砍，
   * 砍掉的可能是"我现在站的地方"。规矩与 orderCells 一致：当前所在 → 有人 → 能进去 → 其余。
   */
  const cellWeight = (p: string) => {
    if (p === current) return 0;
    if ((byPlace.get(p) || []).length > 0) return 1;
    if (childrenOf(tree, p).length > 0) return 2;
    return 3;
  };
  const ranked = [...kept].sort(
    (a, b) => cellWeight(a) - cellWeight(b) || allPlaces.indexOf(a) - allPlaces.indexOf(b),
  );
  const placeList = (kept.length ? ranked : allPlaces).slice(0, maxCells);

  const ordered = orderCells(
    placeList.map((place) => ({
      place,
      people: (byPlace.get(place) || []).sort((a, b) => {
        if (!!a.isPlayer !== !!b.isPlayer) return a.isPlayer ? -1 : 1;
        return Math.abs(b.level ?? 0) - Math.abs(a.level ?? 0);
      }),
      isCurrent: place === current,
    }))
  );

  const cols = Math.max(1, Math.min(maxCols, Math.ceil(Math.sqrt(Math.max(ordered.length, 1)))));
  const rows = Math.max(1, Math.ceil(ordered.length / cols));

  const cells: Array<MapCell | null> = new Array(cols * rows).fill(null);
  ordered.forEach((c, i) => {
    const shown = c.people.slice(0, MAP_PER_CELL);
    cells[i] = {
      place: c.place,
      kind: placeKind(c.place),
      people: shown,
      isCurrent: c.isCurrent,
      overflow: Math.max(0, c.people.length - shown.length),
    };
  });

  // 关系清单：只列有明确数值的，按 |level| 从重到轻
  const relations: MapRelation[] = Object.entries(relationMap)
    .map(([name, r]) => ({ name, level: typeof r?.level === "number" ? r.level : 0 }))
    .filter((r) => r.name && r.name !== playerName)
    .sort((a, b) => Math.abs(b.level) - Math.abs(a.level))
    .slice(0, 6)
    .map((r) => ({ ...r, label: relationLabel(r.level) }));

  return {
    cols,
    rows,
    cells,
    unplaced,
    relations,
    stats: {
      places: ordered.length,
      people: people.length,
      placed: people.length - unplaced.length,
      unplaced: unplaced.length,
    },
    unshown,
    nest: {
      world: String(input.worldName || "").trim().slice(0, 40),
      breadcrumb: level.breadcrumb,
      level: level.items,
      enterable: level.enterable,
      heads: level.items.reduce((n, p) => n + (byPlace.get(p) || []).length, 0),
      parent: level.parent,
      /** 玩家在哪：完整地址，不是坐标。不知道就空着，不编 */
      here: current ? addressOf(tree, current) : "",
    },
  };
}
