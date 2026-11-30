/**
 * 关系 → 谱系（2026-11-27）
 *
 * 角色卡上的「关系」不是一串名字，是一张**族谱**：谁在他上面、谁跟他平辈、
 * 谁是他下面的人。这件事只靠字面判定，不做语义推断——理由和归组那套一样：
 * 推断会把「义兄」写成亲哥，玩家看到的是一段不存在的关系；字面判据至少可复现。
 *
 * 两条踩过的坑都写进了规则顺序里：
 *   ① 「妻子」里有「子」，先判「子」会把老婆排到下一代 → 妻/夫/嫂 必须排在「子」前面；
 *   ② 「族侄」里的「族」是同辈字，但它是侄——「侄」先命中才对。
 *
 * 所以 GEN_RULES 是**有序**的，先判的赢，不是一张表查一次就完。
 */

export type KinGroup = "kin" | "close" | "other";
export type Gen = "up" | "same" | "down";

export interface RelationLike {
  name?: string;
  relation?: string;
  level?: number;
  kind?: KinGroup;
}

export const GEN_LABEL: Record<Gen, string> = { up: "上一代", same: "同辈", down: "下一代" };
export const GROUP_LABEL: Record<KinGroup, string> = { kin: "家族", close: "亲密", other: "其余" };
export const GEN_ORDER: Gen[] = ["up", "same", "down"];

const SWORN_RE = /义兄|义弟|义姐|义妹|结义|结拜|把兄弟/;
/** 师门要先判：「师兄」里有「兄」、「弟子」里有「子」，让血亲规则先命中就成亲哥亲儿子了 */
const SECT_RE = /师[兄弟姐妹叔伯侄]|师父|师尊|恩师|徒弟|弟子|同门|门主|掌门/;
const KIN_RE =
  /父|母|爹|娘|兄|弟|姐|妹|儿|女|子|叔|伯|姑|舅|姨|婶|侄|甥|爷|奶|祖|孙|妻|夫|嫂|媳|婿|族|嫡|庶/;
const CLOSE_RE =
  /道侣|双修|情人|心上人|相好|挚友|至交|好友|战友|同袍|盟友/;

/**
 * 归组：字面判据，判不出就进「其余」，不硬塞。
 * 顺序有意义——「义兄」的「义」是明确的结义字，让「兄」先命中就会写成血亲。
 */
export function groupOf(r: RelationLike): KinGroup {
  if (r.kind === "kin" || r.kind === "close" || r.kind === "other") return r.kind;
  const s = String(r.relation || "");
  if (SWORN_RE.test(s)) return "close";
  if (SECT_RE.test(s)) return "close";
  if (KIN_RE.test(s)) return "kin";
  if (CLOSE_RE.test(s)) return "close";
  return "other";
}

/** 辈分：有序匹配，先判的赢 */
const GEN_RULES: Array<{ key: Gen; re: RegExp }> = [
  { key: "up", re: /祖|爷|奶|姥|父|母|爹|娘|叔|伯|姑|舅|姨|婶|婆|翁|岳|太君/ },
  { key: "same", re: /妻子|丈夫|内人|拙荆|娘子|^妻|^夫|嫂/ },
  { key: "down", re: /长子|次子|幼子|子|女|儿|侄|甥|孙|婿|媳/ },
  { key: "same", re: /兄|弟|姐|妹|堂|表|族/ },
];

/**
 * 辈分：有序匹配，先判的赢
 *
 * 双向词要单独处理：「父女」两个字同时指着上面和下面，光看这个词判不出方向。
 * 但名字会说话——`{name:"女儿", relation:"父女"}` 里的名字就是"她是谁"，
 * 按名字判就对了。名字本身不是称谓（徐氏、裴锦）时，说明这词是双向的平辈词
 * （夫妻/兄弟/姐妹），落同辈。
 */
const PAIR_RE = /父女|父子|母女|母子|夫妻|夫妇|兄弟|姐妹|兄妹|姐弟|叔侄|姑侄|祖孙/;

function matchGen(s: string): Gen | null {
  if (!s) return null;
  for (const row of GEN_RULES) if (row.re.test(s)) return row.key;
  return null;
}

export function genOf(relation?: string, name?: string): Gen | null {
  const s = String(relation || "");
  if (PAIR_RE.test(s)) {
    const byName = matchGen(String(name || ""));
    if (byName) return byName;
    return "same"; // 夫妻/兄弟这类双向平辈词
  }
  return matchGen(s);
}

export function splitGroups(relations: RelationLike[] | undefined) {
  const groups: Record<KinGroup, RelationLike[]> = { kin: [], close: [], other: [] };
  for (const r of relations || []) {
    if (!r?.name) continue;
    groups[groupOf(r)].push(r);
  }
  return groups;
}

/** 按辈分切家族（判不出辈分的留在同辈——不猜） */
export function kinByGen(kin: RelationLike[]) {
  const out: Record<Gen, RelationLike[]> = { up: [], same: [], down: [] };
  for (const r of kin) {
    const g = genOf(r.relation, r.name) || "same";
    out[g].push(r);
  }
  return out;
}

/**
 * 「一门几口」——从关系里算，不编。
 * 同姓＝血亲（取出现最多的那个姓），姻亲＝妻/夫/嫂/媳/婿/婆/翁。
 * 少于 3 条家族关系就不说这句：两口人也叫「一门」，听着像凑数。
 */
export function familyLine(kin: RelationLike[]): string | null {
  if (kin.length < 3) return null;
  const tally = new Map<string, number>();
  for (const r of kin) {
    const s = String(r.name || "").trim().slice(0, 1);
    if (!s) continue;
    tally.set(s, (tally.get(s) || 0) + 1);
  }
  const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < 2) return null;
  const affine = kin.filter((r) => /妻|夫|嫂|媳|婿|婆|翁/.test(String(r.relation || ""))).length;
  const parts = [`${top[0]}姓 ${top[1]} 人`];
  if (affine > 0) parts.push(`姻亲 ${affine} 人`);
  return `一门 ${kin.length} 口：${parts.join("、")}`;
}

/** 亲疏排序（只看绝对值：仇人也是"有关系"，别把 -80 排到最后） */
export function byCloseness<T extends { level?: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => Math.abs(b.level ?? 0) - Math.abs(a.level ?? 0));
}
