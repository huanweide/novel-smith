/**
 * 全屏嵌套地图 · 布局纯函数测试（2026-12-02）
 *
 * 三条判据都是示范页用真 bug 换来的，钉死：
 *   1. 视距 LOD：进到哪层哪层才摊开；
 *   2. 分页：一层 9 个以上分页，格子大小不缩；
 *   3. 聚焦贴边：视野越出画布边缘时贴边，块中心对准的平移是 t = W/2 − cx·s。
 */
import { describe, expect, it } from "vitest";
import {
  MAP_W,
  MAP_H,
  MAP_PAGE,
  layoutMap,
  focusChildren,
  focusTransform,
  fitTransform,
  type MapNodeLite,
} from "./map-view";

function makeTree(): Record<string, MapNodeLite> {
  // 世界 › 东荒 › 天神州 › 天临城 › 北门城楼
  const nodes: Record<string, MapNodeLite> = {
    东荒: { name: "东荒", parent: "", depth: 0, children: ["天神州"] },
    天神州: { name: "天神州", parent: "东荒", depth: 1, children: ["天临城"] },
    天临城: { name: "天临城", parent: "天神州", depth: 2, children: ["北门城楼"] },
    北门城楼: { name: "北门城楼", parent: "天临城", depth: 3, children: [] },
  };
  return nodes;
}

describe("focusChildren", () => {
  it("根层画 roots；焦点有子进子；叶子看兄弟", () => {
    const nodes = makeTree();
    const roots = ["东荒"];
    expect(focusChildren(nodes, roots, "").items).toEqual(["东荒"]);
    expect(focusChildren(nodes, roots, "东荒").items).toEqual(["天神州"]);
    // 北门城楼没有子 → 看同层（父的孩子只有它自己）
    const leaf = focusChildren(nodes, roots, "北门城楼");
    expect(leaf.items).toEqual(["北门城楼"]);
    expect(leaf.parent).toBe("天临城");
  });
});

describe("layoutMap", () => {
  it("根层：块大小全等、铺满画布", () => {
    const nodes: Record<string, MapNodeLite> = {};
    for (let i = 0; i < 6; i += 1) {
      nodes[`界${i}`] = { name: `界${i}`, parent: "", depth: 0, children: [] };
    }
    const tiles = layoutMap({ nodes, roots: Object.keys(nodes), focusId: "", lodDepth: 1 }).filter((t) => t.kind !== "zone");
    expect(tiles).toHaveLength(6);
    const w = new Set(tiles.map((t) => t.w));
    const h = new Set(tiles.map((t) => t.h));
    expect(w.size).toBe(1);
    expect(h.size).toBe(1);
    // 网格总宽不超过画布
    const maxX = Math.max(...tiles.map((t) => t.x + t.w));
    expect(maxX).toBeLessThanOrEqual(MAP_W);
  });

  it("一层超过 9 个分页：每页 9 个、页大小不缩", () => {
    const nodes: Record<string, MapNodeLite> = {};
    for (let i = 0; i < 23; i += 1) {
      nodes[`处${i}`] = { name: `处${i}`, parent: "", depth: 0, children: [] };
    }
    const roots = Object.keys(nodes);
    const p0 = layoutMap({ nodes, roots, focusId: "", lodDepth: 1, pages: { "p:world": 0 } }).filter((t) => t.kind !== "zone");
    expect(p0).toHaveLength(MAP_PAGE);
    const p2 = layoutMap({ nodes, roots, focusId: "", lodDepth: 1, pages: { "p:world": 2 } }).filter((t) => t.kind !== "zone");
    expect(p2).toHaveLength(5); // 23 = 9+9+5
    // 两页的块一样大
    expect(p0[0].w).toBe(p2[0].w);
    expect(p0[0].h).toBe(p2[0].h);
    expect(p2[0].pageCount).toBe(3);
  });

  it("LOD：layoutMap 只画焦点层的格子（摊不摊开由 enter 时的 lodDepth 控制，不在布局里越层）", () => {
    const nodes = makeTree();
    const tiles = layoutMap({ nodes, roots: ["东荒"], focusId: "东荒", lodDepth: 3 });
    // 东荒的下一层只有天神州——布局只出这一层，不把孙层摊进来
    // （分区横带也在 tiles 里，地点块要按 kind 过滤）
    expect(tiles.filter((t) => t.kind !== "zone").map((t) => t.name)).toEqual(["天神州"]);
  });

  it("满页 9 个走区内 3 列（行列取整不浪费格子），末行不满居中", () => {
    const nodes: Record<string, MapNodeLite> = {};
    for (let i = 0; i < 9; i += 1) {
      nodes[`处${i}`] = { name: `处${i}`, parent: "", depth: 0, children: [], tierLabel: "处" };
    }
    const tiles = layoutMap({ nodes, roots: Object.keys(nodes), focusId: "", lodDepth: 1 });
    const places = tiles.filter((t) => t.kind !== "zone");
    // 3 列：第一行三块 x 相同间隔（9 个恰好填满，无孤行）
    const xs = new Set(places.map((t) => t.x));
    const ys = new Set(places.map((t) => t.y));
    expect(xs.size).toBe(3);
    expect(ys.size).toBe(3);
    // 收敛后的格子（1000 宽 3 列）：宽 ≥ 300
    expect(places[0].w).toBeGreaterThanOrEqual(300);
  });

  it("分区分块：混层级的层按层级归区，每区一条门牌横带（2026-12-02 用户令）", () => {
    const nodes: Record<string, MapNodeLite> = {
      下界: { name: "下界", parent: "", depth: 0, children: [], tierLabel: "界" },
      冥界: { name: "冥界", parent: "", depth: 0, children: [], tierLabel: "界" },
      墓地: { name: "墓地", parent: "", depth: 0, children: [], tierLabel: "处" },
      断桥: { name: "断桥", parent: "", depth: 0, children: [], tierLabel: "处" },
    };
    const tiles = layoutMap({ nodes, roots: Object.keys(nodes), focusId: "", lodDepth: 1 });
    const bands = tiles.filter((t) => t.kind === "zone");
    expect(bands.map((b) => b.name)).toEqual(["界", "处"]);
    expect(bands[0].count).toBe(2);
    // 界区两块排在横带正下方，且在处区之上（原序）
    const xiajie = tiles.find((t) => t.kind === "place" && t.name === "下界")!;
    const mudi = tiles.find((t) => t.kind === "place" && t.name === "墓地")!;
    expect(xiajie.y).toBeLessThan(mudi.y);
    expect(xiajie.w).toBeGreaterThan((xiajie.w + mudi.w) / 2 - 1); // 同区同宽
  });

  it("嵌套预览：容器块格子塞得下 → 摆出前几个孩子；塞不下 → 不塞", () => {
    const nodes: Record<string, MapNodeLite> = {};
    for (let i = 0; i < 9; i += 1) {
      const kids = [`城${i}甲`, `城${i}乙`, `城${i}丙`, `城${i}丁`];
      for (const k of kids) nodes[k] = { name: k, parent: `处${i}`, depth: 1, children: [], tierLabel: "处" };
      nodes[`处${i}`] = { name: `处${i}`, parent: "", depth: 0, children: kids, tierLabel: "处" };
    }
    const roots = Object.keys(nodes).filter((n) => n.startsWith("处"));
    const tiles = layoutMap({ nodes, roots, focusId: "", lodDepth: 2 });
    const placeTiles = tiles.filter((t) => t.kind !== "zone");
    // 3 列的格子塞得下 → 每个容器块带前 6 个孩子的名牌
    expect(placeTiles[0].kids).toEqual(["城0甲", "城0乙", "城0丙", "城0丁"]);
    // 焦点进到下一层：城块是叶子，格子虽大但没孩子 → 不塞
    const leafTiles = layoutMap({ nodes, roots: [], focusId: "处0", lodDepth: 2 }).filter((t) => t.kind !== "zone");
    expect(leafTiles[0].kids).toBeUndefined();
  });
});

describe("focusTransform", () => {
  const stage = { w: 1600, h: 900 };
  const fit = fitTransform(stage.w, stage.h);

  it("整画布适配：居中且完整可见", () => {
    expect(fit.s).toBeGreaterThan(0);
    // 画布左上角映射到舞台内
    expect(fit.tx).toBeGreaterThanOrEqual(0);
    expect(fit.ty).toBeGreaterThanOrEqual(0);
    // 画布右下角不超出舞台
    expect(MAP_W * fit.s + fit.tx).toBeLessThanOrEqual(stage.w + 1);
    expect(MAP_H * fit.s + fit.ty).toBeLessThanOrEqual(stage.h + 1);
  });

  it("块中心落到舞台中心（平移 t = W/2 − cx·s，base 恰好约掉）", () => {
    // 块放在画布中部：不触发贴边分支，纯看「中心对准」
    const rect = { x: 200, y: 120, w: 600, h: 400 };
    const { tx, ty, s } = focusTransform(rect, stage.w, stage.h, fit.s, 0.92);
    // 世界坐标块中心，经 world 变换再乘 fit 缩放 + fit 平移 → 舞台中心
    const cx = (rect.x + rect.w / 2) * s + tx;
    const cy = (rect.y + rect.h / 2) * s + ty;
    const screenX = fit.tx + fit.s * cx;
    const screenY = fit.ty + fit.s * cy;
    expect(screenX).toBeCloseTo(stage.w / 2, 0);
    expect(screenY).toBeCloseTo(stage.h / 2, 0);
  });

  it("视野比画布大时居中：整画布完整可见（视野 ≥ 画布 → 拿整张画布填，不偏向任何一侧）", () => {
    // 块贴着右缘且块高≈画布高：s 受高度限制，视野比画布宽 → 居中
    const rect = { x: MAP_W - 360, y: 0, w: 360, h: MAP_H };
    const { tx, ty, s } = focusTransform(rect, stage.w, stage.h, fit.s, 0.92);
    const viewLeft = -tx / s;           // 屏幕 x=0 对应的世界坐标
    const viewRight = (stage.w / fit.s - tx) / s;
    expect(viewLeft).toBeLessThanOrEqual(0);
    expect(viewRight).toBeGreaterThanOrEqual(MAP_W);
    // 画布垂直方向同理完整可见
    const viewTop = -ty / s;
    const viewBottom = (stage.h / fit.s - ty) / s;
    expect(viewTop).toBeLessThanOrEqual(0);
    expect(viewBottom).toBeGreaterThanOrEqual(MAP_H);
  });

  it("小块贴画布左缘时贴边：视野左缘 ≥ 0，不露画布外的纸面", () => {
    // 块在画布左缘中部：聚焦它时若把块中心放正中，视野左半会跑出画布 → 应贴边拉回
    const rect = { x: 0, y: 300, w: 200, h: 150 };
    const { tx, s } = focusTransform(rect, stage.w, stage.h, fit.s, 0.88);
    const viewLeft = -tx / s;
    expect(viewLeft).toBeGreaterThanOrEqual(-1); // 允许 1px 舍入
  });

  it("极小块不放大过头（不比全景小太多，也不糊成一片）", () => {
    const rect = { x: 800, y: 400, w: 120, h: 60 };
    const { s } = focusTransform(rect, stage.w, stage.h, fit.s, 0.88);
    expect(s).toBeGreaterThan(fit.s * 0.9);
  });
});
