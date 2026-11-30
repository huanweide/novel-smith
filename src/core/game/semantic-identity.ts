/**
 * 称呼归组 · 同一个人有几个叫法（2026-11-26）
 *
 * 真机铁证（cmwvvl4pn 第 2 章）：
 *   R9  老黄自报：「我黄老九在临江渡吃了十六年码头饭」
 *   R14 旁人确认：「你说的是码头管账那个黄老九吧？十六年了，一直替沈家看着临江渡这摊子」
 *   R2  玩家叫他：「黄叔」
 * 系统却把「老黄」「老九」建成两张卡，「黄老九」「黄叔」根本没进别名——
 * 同一个刀客被拆成两个人，点哪张都不是完整的他。
 *
 * 铁律：**只认正文里的显式证据，不做字面联想**。
 *   · 「我X」自报全名        → 短名归到 X
 *   · 同段共现「老黄…黄老九」 → 归到长名
 *   · 全名派生（黄老九 → 老黄 / 老九 / 黄叔）→ 只在全名已被证实时才派生
 * 没有证据的两个相似名字**绝不合并**（老黄可能是任何姓黄的人）。
 *
 * 纯函数，零 LLM，可单测。
 */

/** 自报全名：「我黄老九」「我是黄老九」「在下黄老九」 */
const SELF_INTRO = /(?:我|在下|敝人|本人|叫我|人称)([\u4e00-\u9fa5]{2,4})(?=[，。；、在的吃喝是也都])/g;
/** 姓氏（单字姓的常见集合；两字姓另判） */
const COMMON_SURNAMES = new Set(
  "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲台从鄂索咸籍赖卓蔺屠蒙池乔阴鬱胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍卻璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公".split("")
);

export interface AddressGroup {
  /** 主名：取正文里最长的那个称呼（黄老九 > 老黄 > 老九） */
  primary: string;
  /** 同一人的其他称呼 */
  aliases: string[];
  /** 归组依据（正文原句片段，给玩家看"凭什么"） */
  evidence: string[];
}

export interface AddressHit {
  name: string;
  count: number;
}

function isSurname(ch: string): boolean {
  return COMMON_SURNAMES.has(ch);
}

/** 供其它模块复用：这个字是不是常见姓（"黄叔"是，"大叔"不是） */
export function isCommonSurname(ch: string): boolean {
  return isSurname(ch);
}

/** 从全名派生常见称呼：黄老九 → 老九（老+排行）、老黄（老+姓）、黄叔（姓+辈分） */
function deriveFromFull(full: string): string[] {
  const out: string[] = [];
  if (full.length < 3) return out;
  const surname = full[0];
  const tail = full.slice(1);
  // 老 + 排行（老九、老三）
  if (/^老[\u4e00-\u9fa5]$/.test(tail)) out.push(tail);
  // 老 + 姓（老黄）
  if (isSurname(surname)) out.push(`老${surname}`);
  // 姓 + 辈分（黄叔、黄伯、黄哥、黄爷）
  if (isSurname(surname)) {
    for (const suf of ["叔", "伯", "哥", "爷", "婶", "姐"]) out.push(`${surname}${suf}`);
  }
  return out;
}

/**
 * 把正文里的称呼归组。输入是补扫出来的候选（老黄/老九…），
 * 输出是「主名 + 别名」的组；没有证据的名字各自独立成组（primary=自己，aliases=[]）。
 */
export function groupAddresses(texts: string[], hits: AddressHit[]): AddressGroup[] {
  const joined = (texts || []).filter(Boolean).join("\n");
  const names = [...new Set((hits || []).map((h) => h.name).filter(Boolean))];
  if (!joined || names.length === 0) return names.map((n) => ({ primary: n, aliases: [], evidence: [] }));

  // ── 证据一：正文里出现「我X」的自报全名 ──
  const intros = new Set<string>();
  SELF_INTRO.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SELF_INTRO.exec(joined)) !== null) intros.add(m[1]);

  // ── 证据二：同段里「姓 + 短名」拼出的全名（"那个黄老九" → 黄 + 老九）──
  // 这是关键一步：补扫只会产出「老九」这种两字称呼，全名要靠上下文拼回来。
  const paragraphs = joined.split(/\n{2,}|\r?\n/);
  for (const p of paragraphs) {
    for (const s of names) {
      let i = p.indexOf(s);
      while (i > 0) {
        const head = p[i - 1];
        const cand = head + s;
        // 三道约束，缺一不可：
        //   ① 短名本身是「老/小/阿 + 字」这种称呼构词
        //   ② 前面这个字是姓（黄 + 老九）
        //   ③ 拼出来的全名末字**不是姓**——否则「从老黄」会被误认成一个人
        //      （「从」也是姓，但「从老黄」只是句子里的"从"接了"老黄"）
        const looksLikeAddress = /^[老小阿][\u4e00-\u9fa5]$/.test(s);
        const tailIsSurname = isSurname(cand[cand.length - 1]);
        if (looksLikeAddress && cand.length === 3 && isSurname(head) && !tailIsSurname) {
          intros.add(cand);
        }
        i = p.indexOf(s, i + 1);
      }
    }
  }

  const link = new Map<string, { primary: string; evidence: string }>();
  const allFull = [...intros];
  for (const full of allFull) {
    if (names.includes(full)) continue; // 已在本名之列，不需要再归
    for (const short of names) {
      if (short === full) continue;
      // 短名是全名的一部分（老九 ⊂ 黄老九），或是全名的常见派生称呼（老黄 / 黄叔）
      if (full.includes(short) || deriveFromFull(full).includes(short)) {
        const i = joined.indexOf(full);
        link.set(short, {
          primary: full,
          evidence: joined.slice(Math.max(0, i - 20), i + full.length + 12).replace(/\s+/g, " "),
        });
      }
    }
  }

  // ── 证据三：同段共现（老黄 和 黄老九 出现在同一段）——
  // 上面已把「黄老九」拼出来，这里补一遍：同段出现过两个称呼就归到最长的主名。
  for (const p of paragraphs) {
    const present = names.filter((n) => p.includes(n));
    if (present.length < 2) continue;
    const longest = present.slice().sort((a, b) => b.length - a.length)[0];
    for (const n of present) {
      if (n === longest) continue;
      if (longest.includes(n) || deriveFromFull(longest).includes(n)) {
        if (!link.has(n)) {
          link.set(n, { primary: longest, evidence: p.slice(0, 60).replace(/\s+/g, " ") });
        }
      }
    }
  }

  // ── 归组 ──
  const groups = new Map<string, AddressGroup>();
  const ensure = (primary: string): AddressGroup => {
    if (!groups.has(primary)) groups.set(primary, { primary, aliases: [], evidence: [] });
    return groups.get(primary)!;
  };
  // 先把所有主名建出来（有主名的进组，没主名的自立）
  for (const n of names) {
    const l = link.get(n);
    if (l) {
      const g = ensure(l.primary);
      if (!g.aliases.includes(n)) g.aliases.push(n);
      if (l.evidence && g.evidence.length < 2) g.evidence.push(l.evidence);
    } else {
      ensure(n);
    }
  }
  // 收尾：全名一旦被证实，把正文里**确实出现过**的派生称呼也记进别名——
  // 哪怕它只出现一次（「黄叔」这种偶尔的叫法，补扫 minCount=2 抓不到，
  // 但它确实是同一个人，卡上该有）。只认字面出现过，不凭空造。
  for (const g of groups.values()) {
    if (!g.aliases.length && !intros.has(g.primary)) continue; // 没被证实的孤立名字不动
    for (const cand of deriveFromFull(g.primary)) {
      if (!g.aliases.includes(cand) && joined.includes(cand)) g.aliases.push(cand);
    }
  }

  return [...groups.values()];
}

/** 句中介词：拼字时「从」+「老黄」被误认成人名的元凶 */
const PREPOSITIONS = "从向对跟和与在到往给被把让叫同替为把随比冲朝";

/**
 * 误建卡名：介词 + 老/小/阿 + 字（「从老黄」「跟他」这类）。
 * 这是检索 bug 的产物（把句子里的介词当成姓），不是人——名录里不列，卡本身不删。
 */
export function isMalformedAddress(name: string): boolean {
  const n = (name || "").trim();
  return n.length === 3 && PREPOSITIONS.includes(n[0]) && /^[老小阿]/.test(n.slice(1));
}

/**
 * 名录去重：如果某张卡的卡名是另一张卡声明的别名，就不单独列出。
 * 例：老黄 被「黄老九」声明为别名 → 名录只显示黄老九。
 * 同时挡掉检索 bug 留下的误建卡（从老黄）。
 */
export function dedupeRoster<T extends { name: string; aliases?: string[] }>(cards: T[]): T[] {
  const claimed = new Set<string>();
  for (const c of cards) for (const a of c.aliases || []) claimed.add(a);
  return cards.filter((c) => !claimed.has(c.name) && !isMalformedAddress(c.name));
}
