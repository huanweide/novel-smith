/**
 * 正文称呼补扫（2026-11-26）
 *
 * 问题：模型漏打 NE| 标记时，老正文里反复出现的固定称呼（老黄、阿蘅、沈掌柜）
 * 永远不会进入热点名册——玩家看着"老黄老黄"却点不了，"语义检测去哪了"。
 *
 * 解法：从已经落库的正文里扫出**反复出现的固定称呼**，补进热点。
 * 保守三原则（对应"不造假"铁律）：
 *   1. 只认明确的称呼构词（老/阿/小 + 1-2字；姓 + 掌柜/大夫/公子/姑娘…），
 *      不把任意双字词当人名。
 *   2. 出现 ≥2 次才算——只提一次的可能是随手写的，不当固定角色。
 *   3. 只让它**可点**，不建卡、不造档案；点开走 semanticBrief 降级
 *      "路人·老黄 + 正文里那句话"，够条件了再由 NE| 正式建卡。
 *
 * 纯函数，零 LLM，可单测。
 */

/** 构词一：老/阿/小 + 恰好 1 个汉字（老黄、阿蘅、小翠）。
 *  只取 1 字：中文没词边界，取 2 字会把"老黄没动"贪成"老黄没"。 */
const PREFIX_NAME = /(老|阿|小)([\u4e00-\u9fa5])/g;
/** 构词二：单字姓 + 常见称谓（沈掌柜、陆大夫、王公子、黄叔）。
 *  2026-11-26 补辈分称谓：真机里玩家叫他「黄叔」，此前完全捕不到——
 *  同一个人有第三个叫法，卡上却只记两个，点「黄叔」就成了陌生人。 */
const SURNAME_TITLE = /([\u4e00-\u9fa5])(掌柜|大夫|公子|姑娘|少爷|娘子|师傅|师父|道长|管家|头目|镖头|叔|伯|爷|婶|姨)/g;

/** 明确不是人的词——宁可漏，不可错（错把"你爹"当人名比漏掉更伤沉浸） */
const STOP_WORDS = new Set([
  "你爹", "我爹", "他爹", "你娘", "我娘", "你妈", "老人", "老家", "老远", "老早", "老半",
  "老实", "老板", "老脸", "老命", "老本", "老东西", "老地方", "老规矩", "老样子",
  "阿弥", "阿门", "小心", "小姐", "小草", "小河", "小路", "小山", "小王八",
  "小弟", "小人", "小女", "小儿", "小可", "老夫", "老朽", "老身", "老衲",
  // 真机（未命名世界）实测误伤：老卒/老眼/老鼠/小指——身体部位与普通名词，不是人
  "老卒", "老眼", "老鼠", "小指", "老手", "老头", "老腰", "老腿", "老脚",
  "老心", "老天", "老地", "老年", "老月", "老日", "老实人", "小指头",
]);

import { isCommonSurname } from "./semantic-identity";

const TITLE_SUFFIX = /(掌柜|大夫|公子|姑娘|少爷|娘子|师傅|师父|道长|管家|头目|镖头|叔|伯|爷|婶|姨)$/;

/**
 * 老/阿/小 后面这个字必须像「人」才认（2026-11-28）。
 *
 * 真机：正文写「一行小字被墨涂了又写」，补扫把「小字」当成固定称呼，
 * 于是正文里"小字"被高亮、右栏多出一张「小字（正文收录）」的角色卡——
 * 一个普通名词变成了一位常驻角色，之后每轮都在场。
 *
 * 判据从「黑名单枚举非人词」翻过来：**白名单只认得出是人的字**——
 *   ① 常见姓氏（老黄/老周/小李/小张，这类占了绝大多数）；
 *   ② 小名常用字（小翠/阿蘅/老蔫）。
 * 其余一律不认。宁可漏掉一个真叫「小满」的路人（他还能点、只是不进卡），
 * 也不能把「小字」「小的」「小数」变成人。
 *
 * **提到模块级并导出**：角色卡准入（`character-admission`）要用同一张表——
 * 两处各写一份，改一处漏一处，下回又会长出别的「小字」。
 */
export const NICK_CHARS = new Set(
  ("翠玉兰莲荷桃杏梅菊竹云霞月星雪霜露珠环玲珑珍宝福禄寿喜顺安平康宁静" +
    "婉柔巧灵秀英芳芬娟娥妹姐弟哥娃妮仔强壮勇刚斌富贵荣华兴旺发财春秋红青紫" +
    "甜香蜜糖乐欢蘅蔫倔憨栓柱满仓丰登福来一二三四五六七八九十").split(""),
);

/** 「老/小/阿 + 这个字」是不是一个人名（姓氏或小名用字） */
export function isPersonLike(ch: string | undefined): boolean {
  return !!ch && (isCommonSurname(ch) || NICK_CHARS.has(ch));
}

export interface NameHit {
  name: string;
  count: number;
}

/**
 * 从正文里补扫反复出现的固定称呼。
 *
 * @param texts 已落库的正文段落（turns[].narrative）
 * @param known 已知名册（entities/detectedNames/角色卡名）——已在这里的不再重复给
 * @param minCount 出现几次算固定称呼（默认 2）
 */
export function scanRepeatedAddresses(
  texts: string[],
  known: string[] = [],
  minCount = 2,
): NameHit[] {
  const joined = (texts || []).filter(Boolean).join("\n");
  if (!joined) return [];
  const knownSet = new Set((known || []).filter(Boolean));
  const counts = new Map<string, number>();

  /** "老/小/阿 + 普通名词字"不是人名。真机实测误伤：老卒/老眼/老鼠/小指。
   *  用后缀字集合做通用挡，比枚举整个词更稳（新词也会命中）。 */
  const NOT_A_PERSON_TAIL = new Set([
    ..."卒眼鼠指手头脸腰腿脚心命天地年月日时晚早远近高低大小东西南北中内外".
      split(""),
    ..."子儿们家person".split(""),
  ]);

  const add = (raw: string) => {
    const name = (raw || "").trim();
    if (name.length < 2 || name.length > 4) return;
    if (STOP_WORDS.has(name) || knownSet.has(name)) return;
    if (/^(老|阿|小)/.test(name)) {
      // 老/阿/小 前缀：先过名词尾字黑名单，再要求第二字像人
      if (NOT_A_PERSON_TAIL.has(name[1])) return;
      if (!isPersonLike(name[1])) return;
    }
    // 姓+称谓构词（黄叔/沈掌柜）：首字必须是真姓，否则「大叔/三叔/李哥」全成了人名
    if (name.length === 2 && TITLE_SUFFIX.test(name) && !isCommonSurname(name[0])) return;
    counts.set(name, (counts.get(name) || 0) + 1);
  };

  for (const re of [PREFIX_NAME, SURNAME_TITLE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(joined)) !== null) add(m[0]);
  }

  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    .map(([name, count]) => ({ name, count }))
    // 出现次数多的在前；同次数按名字排，保证稳定不闪
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * 给补扫出来的名字配一句"正文里他做了什么"的简介——只摘原句，不编造。
 * 点开角色卡时作为 semanticBrief 的 description，比空壳"路人"有信息量。
 */
export function addressBrief(texts: string[], name: string, maxLen = 80): string {
  const joined = (texts || []).filter(Boolean).join("\n");
  if (!joined || !name) return "";
  const idx = joined.indexOf(name);
  if (idx < 0) return "";
  const start = Math.max(0, idx - 24);
  const end = Math.min(joined.length, idx + name.length + maxLen);
  return joined.slice(start, end).replace(/\s+/g, " ").trim();
}
