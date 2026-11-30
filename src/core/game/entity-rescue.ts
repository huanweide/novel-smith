/**
 * 实体兜底（2026-11-27）：不等模型打 NE|，正文里真出现了项目角色卡上的名字就自己登记。
 *
 * ## 为什么需要这一层
 *
 * 真机实证：三垣江湖第一章跑满 3 轮，正文里「临江渡 / 三更茶楼 / 苏问渠 / 灰袍年轻人」
 * 全都在，落库却是 `entities: 0`——模型整段漏写了 `===新实体===`。
 * 提示词已改成「必写 + 给例子 + 编号理顺」，但只要还靠模型自觉，就还会漏。
 *
 * ## 判据（宁可少补，不可错补）
 *
 *   1. 名字必须**整串**出现在正文里（`includes`，不是模糊匹配）；
 *   2. 名字 ≥2 字、不是泛称（`isGenericName` 挡「店小二」「老者」）；
 *   3. **主角不补**——玩家扮演的人不是 NPC，进了 entities 会变成"去找你自己"；
 *   4. 已在 entities 里的不重复补；
 *   5. 一次最多补 4 个（多的留给下一轮，避免一口气灌进一堆背景人物）。
 *
 * 只补**人物**：项目角色卡是这本书的正式资产，名字唯一、可核对；
 * 地点/势力留给定点登记的 `NE|` 与世界书，不从正文猜（「九域三十六州地理」这类
 * 大类名一旦被当成地名，牌上就会出现「去九域三十六州地理」这种假牌）。
 */

import { isGenericName } from "./character-admission";

export interface KnownCharacter {
  name: string;
  role?: string;
  briefDescription?: string;
}

export interface RescuedEntity {
  name: string;
  type: string;
  description: string;
}

export function rescueEntitiesFromNarrative(input: {
  narrative: string;
  /** 本轮之前已经登记的实体（按名去重） */
  existing: Array<{ name: string }>;
  /** 项目角色卡（loadGameContext 里那份 ctx.characters） */
  knownCharacters: KnownCharacter[];
  /** 玩家扮演的人（独立游戏本的 playAsName）：名字相同的一律不进实体 */
  playerName?: string;
  limit?: number;
}): RescuedEntity[] {
  const text = input.narrative || "";
  if (!text) return [];
  const limit = Math.max(1, input.limit ?? 4);
  const taken = new Set((input.existing || []).map((e) => (e.name || "").trim()).filter(Boolean));
  const player = (input.playerName || "").trim();

  const out: RescuedEntity[] = [];
  for (const c of input.knownCharacters || []) {
    if (out.length >= limit) break;
    const name = (c?.name || "").trim();
    if (!name || name.length < 2) continue;
    if (taken.has(name)) continue;
    // 主角是玩家自己，不是场上的 NPC。独立游戏本的角色卡写的是中文「主角」，
    // 只认 protagonist 会把他补进实体——真机：开局实体里冒出玩家自己「沈砚」。
    if (c.role && /^(protagonist|主角|玩家|你|我)$/.test(String(c.role).trim())) continue;
    if (player && name === player) continue;
    if (isGenericName(name)) continue;
    if (!text.includes(name)) continue;
    taken.add(name);
    out.push({
      name,
      type: "character",
      description: (c.briefDescription || "").slice(0, 120),
    });
  }
  return out;
}

/**
 * 地点兜底（2026-11-27）：从正文里认"此刻在哪"，只认**作者亲手写进世界书的地名**。
 *
 * ## 为什么不能从正文猜地名
 *
 * 正文里满地都是地名感的名词：「北门龙脉」「断桥裂隙」「三更茶楼二楼」。
 * 靠分词/正则猜，迟早把「九域三十六州地理」当成一个可以去的地方。
 * 所以词表**只取世界书 geography 条目的 keys**——那是作者自己列的触发词，
 * 每一个都是他认定的地名。
 *
 * ## 两条约束
 *
 *   1. **只在当前位置为空时设 current**：已有位置就只登记进 known。
 *      否则正文里顺口提一句「断桥」就让人瞬移过去，比不认还糟。
 *   2. 取**在正文里最先出现**的那个当当前位置：先提的通常就是脚下。
 */
export function rescuePlaceFromNarrative(input: {
  narrative: string;
  lore: Array<{ title?: string; category?: string; keys?: unknown }>;
  current?: string;
  known?: string[];
}): { current?: string; register: string[] } {
  const text = input.narrative || "";
  if (!text) return { register: [] };

  // 词表：只从 geography 条目取 keys（标题多是大类名，不当词）。按条目分组——
  // 同一个地方常写成「三更茶楼 / 茶楼」两个 key，一条里只该录一个名字。
  const groups: string[][] = [];
  for (const l of input.lore || []) {
    if (l?.category !== "geography") continue;
    const keys = Array.isArray(l.keys) ? (l.keys as unknown[]) : [];
    const words: string[] = [];
    for (const k of keys) {
      const w = typeof k === "string" ? k.trim() : "";
      if (w.length < 2 || w.length > 8) continue;
      // 指示词不是地名：「那个地方」「一片林子」指的是"某一处"，不是一个可以站的坐标
      if (/[某那这][个片座条间处]|一[处片座条间]/.test(w)) continue;
      if (!words.includes(w)) words.push(w);
    }
    if (words.length) groups.push(words);
  }
  if (groups.length === 0) return { register: [] };

  // 每条的命中按「正文里第几次出现」排序；同一条命中多个 key 时取**最长**那个当名字。
  // 不取最长就会出现「正文写三更茶楼，地点账上记茶楼」——玩家点地图看到的是短名，
  // 跟他刚读到的不是同一个词（真机：current=茶楼，而正文明明写着三更茶楼）。
  const hits = groups
    .map((keys) => {
      const present = keys.filter((w) => text.includes(w)).sort((a, b) => b.length - a.length);
      return present[0] ? { w: present[0], at: text.indexOf(present[0]) } : null;
    })
    .filter((h): h is { w: string; at: number } => !!h)
    .sort((a, b) => a.at - b.at)
    .map((h) => h.w);
  if (hits.length === 0) return { register: [] };

  const known = new Set((input.known || []).map((s) => (s || "").trim()).filter(Boolean));
  const current = (input.current || "").trim();
  const register = hits.filter((w) => !known.has(w) && w !== current);
  const nextCurrent = current ? undefined : hits[0];
  return { current: nextCurrent, register };
}
