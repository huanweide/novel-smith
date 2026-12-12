/**
 * 名字色块（2026-11-30 用户定）。
 *
 * 用户原话：「如果用户不生图模型，那么图片自动用首字，随机颜色代替角色卡和物品栏等位置，
 * 别太单调即可；如果不默认生图，生图前无图形态默认用此」。
 *
 * 四条由此确定的判据：
 *   · **有图就不该看见它**。它是"没图时"的兜底，不是装饰——有立绘的地方必须还是立绘。
 *   · **颜色由名字算出来，不是 Math.random**。视觉上一样是"随机分布"，
 *     但同一个「沈观澜」刷新不变、换设备不变。真随机每次刷新换色，会被当成 bug。
 *   · **色板手挑，不用 RGB 乱生成**。RGB 随机必然出现一半刺眼、一半发灰；
 *     这里八个色全部压在同一明度段（宣纸/赭/青灰/墨绿/藕荷/土黄/灰蓝/茶褐），
 *     深色字压在上面对比够、又不抢正文。
 *   · **取字规则分两种**：
 *     人取**首字**（姓是辨识点：「沈观澜」→沈）；
 *     物取**末字**（物名的重心在尾部：「半张长页」→页，「一两银子」→银）。
 *     后者是 2026-11-28 定的（见 `item-glyph.ts`），这里不复写一遍，直接复用。
 *
 * 纯函数、零依赖：颜色与字必须前后端算得一样，所以不能写在 JSX 里。
 */

import { itemGlyph } from "./item-glyph";

export type GlyphTone = { bg: string; fg: string };

/** 八个色，明度接近、色相拉开：同一屏里八个角色也不糊成一片 */
export const GLYPH_TONES: GlyphTone[] = [
  { bg: "#DCCDB6", fg: "#4A3826" }, // 赭石
  { bg: "#C3CCC4", fg: "#2C3A33" }, // 青灰
  { bg: "#DDB9B0", fg: "#6E2A22" }, // 淡朱
  { bg: "#BEC9B4", fg: "#223B34" }, // 墨绿
  { bg: "#CFC3CD", fg: "#453146" }, // 藕荷
  { bg: "#E0D2A8", fg: "#4E3F1C" }, // 土黄
  { bg: "#BCC7D1", fg: "#24313B" }, // 灰蓝
  { bg: "#D6BFA4", fg: "#4A3524" }, // 茶褐
];

/** FNV-1a：短字符串也能散开，且同名恒定 */
function hashOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function glyphToneOf(name: string): GlyphTone {
  const key = String(name || "").trim();
  if (!key) return GLYPH_TONES[0];
  return GLYPH_TONES[hashOf(key) % GLYPH_TONES.length];
}

/** 去掉括号注释与空白（「旧刀（裹布已解）」→「旧刀」） */
export function stripGlyphName(raw: string): string {
  return String(raw || "")
    .replace(/[（(][^（()）]*[)）]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

/**
 * 人取首字。
 *
 * 跳过开头的标点与数字（「1 号巡丁」→「号」），全跳过就退回第一个字符；
 * 实在没有就给「?」——空格子在格网里会被当成"这里没东西"。
 */
export function personInitial(raw: string): string {
  const name = stripGlyphName(raw);
  if (!name) return "?";
  for (let i = 0; i < name.length; i += 1) {
    const ch = name[i];
    if (/[\p{P}\p{S}\d]/u.test(ch)) continue;
    return ch.toUpperCase();
  }
  return "?";
}

/**
 * 该显示哪个字。
 *
 * `item` 走 `itemGlyph`（末字，2026-11-28 的判据），
 * `person` 走首字。加新类别时想清楚"这个名字哪一段才是辨识点"。
 */
export function glyphOf(name: string, kind: "person" | "item" = "person"): string {
  return kind === "item" ? itemGlyph(name) : personInitial(name);
}
