/**
 * 导入小说 · 前史资产提炼（M3 内核）
 *
 * ## 为什么需要它
 * 导入一本书最容易出现的状态是「正文进去了，但项目是空的」：
 * 角色卡空、世界书空、伏笔空。于是第一次续写时，AI 只看得见刚写的那一章，
 * 前面 900 章的人名、功法、地名、伏笔全靠正文里那几行提示词硬撑——
 * 写出来的人名飘、功法自相矛盾、上一章埋的钩子直接失踪。
 *
 * 这里的定位是**零 LLM 的规则提炼**：纯本地正则 + 统计，导入完秒级出结果，
 * 不烧 token、不看 API Key。产出全是**待审草稿**（reviewStatus=pending），
 * 作者扫一眼确认或丢弃，绝不静默污染生成上下文。
 *
 * ## 三类资产
 *  1. 角色卡（CharacterCard 草稿）—— 对话标签 + 称谓 + 姓氏频次三路投票
 *  2. 世界书（LorebookEntry 草稿）—— 复用 entity-detector 的法宝/功法/地点/材料模式
 *  3. 伏笔（PendingCommitment 草稿）—— 线索句式抽取（「日后」「总有一天」「发誓」…）
 *
 * 另外产出 timelineDigest / storylineDigest 两段聚合文本，直接喂给
 * 「全部读取」的长期记忆，让续写章一落地就知道「此前各章发生了什么」。
 *
 * ## 有意为之的取舍
 *  - **采样而非全量**：一本 900 章的书正文几百万字，全量扫既慢又会把
 *    早期路过的路人甲也当成角色。默认取前 30 章 + 每 N 章采一章。
 *  - **草稿而非直填**：规则提炼必然有误判，误判的角色卡一旦 approved
 *    就会持续污染每一次生成。宁可让作者多扫一眼。
 *  - **不猜性格不猜外貌**：规则填不了「矛盾」「驱动」这些字段，
 *    留空让后续 AI 填表补，比胡编一段假设定强。
 */

import { countWords, type ParsedChapter } from "./types";
import { detectEntities, isCompleteEntityName } from "@/lib/entity-detector";

// ─── 采样 ──────────────────────────────────────────────────

export interface SampleOptions {
  /** 开头连续采样的章数（角色与设定在前几章交代得最清楚） */
  head?: number;
  /** 之后每隔 N 章采一章 */
  stride?: number;
  /** 单章最多取多少字（超长章掐头去尾，取中段密度最高的部分） */
  perChapterWords?: number;
}

export interface SampledChapter {
  index: number;
  title: string;
  text: string;
}

function clip(text: string, maxChars: number): string {
  const t = text.trim();
  if (t.length <= maxChars) return t;
  // 取中段：开头常有环境铺垫、结尾常是作者抒发，中段信息密度最高
  const start = Math.floor((t.length - maxChars) * 0.3);
  return t.slice(start, start + maxChars);
}

/** 从章节列表里采样出适合规则扫描的文本集合。 */
export function sampleChapters(
  chapters: ParsedChapter[],
  opts: SampleOptions = {},
): SampledChapter[] {
  const head = opts.head ?? 30;
  const stride = Math.max(1, opts.stride ?? 5);
  const perChapterWords = opts.perChapterWords ?? 6000;
  const out: SampledChapter[] = [];
  const total = chapters.length;
  if (total === 0) return out;

  for (let i = 0; i < total; i++) {
    const c = chapters[i]!;
    const inHead = i < head;
    const strideHit = head > 0 && (i - head) % stride === 0;
    // 采样不足 head 时全采，避免短书只提炼了前几章
    const tooFew = total <= head * 2;
    if (!inHead && !strideHit && !tooFew) continue;
    if (!c.content.trim()) continue;
    out.push({
      index: c.index,
      title: c.title,
      text: clip(c.content, perChapterWords * 2),
    });
  }
  return out;
}

// ─── 角色识别 ──────────────────────────────────────────────

/** 复姓 */
const COMPOUND_SURNAMES = new Set([
  "欧阳", "太史", "端木", "上官", "司马", "东方", "独孤", "南宫", "万俟", "闻人",
  "夏侯", "诸葛", "尉迟", "公羊", "赫连", "澹台", "皇甫", "宗政", "濮阳", "公冶",
  "太叔", "申屠", "公孙", "慕容", "仲孙", "钟离", "长孙", "宇文", "司徒", "司空",
]);

/** 单姓（百家姓常用字，覆盖面足够长篇中文小说） */
const SURNAMES = new Set(
  ("赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴鬱胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍卻璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公"
  ).split(""),
);

/** 称谓后缀——命中即强证据（X道 / X长老 / X师兄…） */
const HONORIFIC_TAIL = [
  "道", "真人", "道友", "前辈", "长老", "掌门", "宗主", "门主", "教主", "魔王",
  "师兄", "师姐", "师弟", "师妹", "师尊", "师父", "老爷子", "先生", "女士",
  "医生", "教授", "老师", "院长", "队长", "警官", "经理", "总监", "博士", "院士",
];

/** 说话动词前缀标签：X说道 / X道：/ X冷笑 / X开口… */
const SPEECH_TAG = "(?:说道|说|道|问道|问|答道|答|喝道|喊|叫|笑道|笑道|冷笑|淡笑|开口|低语|喃喃|轻声|沉声|叹道|怒道)";

/** 明显不是人名的字（避免「他说」类噪声与常用词被当姓） */
const NAME_STOP_CHARS = new Set(["说", "道", "问", "答", "笑", "的", "了", "着"]);

/**
 * 首字碰巧是姓的常用词。
 *
 * 真机（383 章导入本）：「时间、明白、居然、东海」靠姓氏首字 + 高频命中被建成角色，
 * 还挤进前 8 个精修名额。通用姓氏判据无法区分「时间」和「时迁」，
 * 这些词在中文里几乎只作名词/副词，精确挡词比放宽动词表更安全。
 * 已建的旧卡不删，只是不再参与新的人物判定与精修候选。
 */
const NON_PERSON_WORDS = new Set([
  "时间", "时候", "时刻", "时代", "空间", "世间", "世界", "天下", "东海", "西海", "南海", "北海",
  "明白", "清楚", "居然", "竟然", "突然", "忽然", "果然", "当然", "虽然", "但是", "可是", "不过",
  "于是", "因此", "因为", "所以", "如果", "已经", "正在", "现在", "过去", "未来", "刚才", "马上",
  "左右", "前后", "上下", "内外", "中间", "其中", "其他", "其余", "自己", "这种", "那种", "什么",
]);

export interface CharacterCandidate {
  name: string;
  /** 0-1，投票得分归一 */
  confidence: number;
  /** 命中的证据类型 */
  evidence: Array<"speech" | "honorific" | "surname">;
  /** 采样文本中出现的总次数 */
  mentions: number;
  /** 首次出现的章序号 */
  firstChapter: number;
}

/** 统计一个候选名在采样集中的出现次数 */
function countMentions(name: string, samples: SampledChapter[]): number {
  let n = 0;
  for (const s of samples) {
    // 朴素计数：名字不含正则元字符（都是汉字），直接用 split
    n += s.text.split(name).length - 1;
  }
  return n;
}

/**
 * 收集「引号说话 + 说话动词」标签式人名：`「……。」他说道`。
 *
 * 名字一律由 takeNameBefore 以说话动词为**右锚点**往左回溯取，不用固定窗口正则。
 */
function collectSpeechTagged(samples: SampledChapter[]): Map<string, number> {
  const tally = new Map<string, number>();
  const re = new RegExp(SPEECH_TAG, "g");
  for (const s of samples) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s.text)) !== null) {
      const cand = takeNameBefore(s.text, m.index);
      if (!cand) continue;
      tally.set(cand, (tally.get(cand) ?? 0) + 1);
    }
  }
  return tally;
}

/**
 * 剥掉候选名尾部与说话方式重叠的部分。
 *
 * 为什么不能只剥单字：中文里说话动词常带两字修饰（「低声说道」「沉声道」
 * 「冷笑道」），贪婪的 {2,4} 会把整个修饰语吃进候选，于是：
 *   「他低声说道」→「他低声」
 *   「苏长老沉声道」→「老沉声」
 *   「有人低声道」  →「人低声」
 * 这些长度都是 3，光靠剥「说/道」一个字剥不干净。
 *
 * 做法：反复剥尾部的两字修饰语（它们本身就是 SPEECH_TAG 的一部分），
 * 再剥单字停用字。
 */
function stripSpeechTail(cand: string): string {
  let s = cand;
  // 先剥两字说话修饰（低声 / 沉声 / 淡笑 / 冷笑 / 怒道 …）
  for (let i = 0; i < 3; i++) {
    if (s.length < 3) break;
    const tail2 = s.slice(-2);
    if (!SPEECH_MODIFIER_2.has(tail2)) break;
    s = s.slice(0, -2);
  }
  // 再剥单字停用字（说道 / 道 / 问 / 答 …）
  for (let i = 0; i < 3; i++) {
    if (s.length < 2) break;
    const last = s[s.length - 1]!;
    if (!NAME_STOP_CHARS.has(last)) break;
    s = s.slice(0, -1);
  }
  // 再剥尾部否定/副词修饰：「林川没有答话」→「林川没有」→「林川」
  for (let i = 0; i < 3; i++) {
    if (s.length < 2) break;
    const tail2 = s.slice(-2);
    if (!NEGATIVE_TAIL_2.has(tail2)) break;
    s = s.slice(0, -2);
  }
  // 最后剥**单字**说话修饰残留。
  // 为什么必须做这一段：SPEECH_MODIFIER_2 只能覆盖已枚举的两字组合，
  // 而中文里说话修饰可以自由叠加（「宗主冷冷道」「他缓缓开口」），
  // 枚举永远不全。按「尾字属于说话动词字集合」逐字剥，才是无需穷举的做法。
  // 保留至少 2 字，避免把「叶问」这类真名剥成单字。
  for (let i = 0; i < 3; i++) {
    if (s.length <= 2) break;
    if (!SPEECH_TAIL_CHARS.has(s[s.length - 1]!)) break;
    s = s.slice(0, -1);
  }
  return s;
}

/**
 * 说话动词 / 说话修饰里出现的单字（用于逐字剥尾）。
 * 只收「几乎不做人名末字」的字；「问」虽然在内，但下方剥尾有
 * 「剥完必须 ≥2 字」的保护，所以「叶问」不会被剥成「叶」。
 */
const SPEECH_TAIL_CHARS = new Set([
  "说", "道", "问", "答", "喝", "喊", "叫", "笑", "骂", "叹", "哼",
  "冷", "低", "沉", "轻", "淡", "怒", "急", "缓", "默", "微", "暗",
  "偷", "哑", "摇", "点", "应", "回", "接",
]);

/** 说话动词前的常见两字否定/副词修饰，作为候选名尾部时整体剥掉 */
const NEGATIVE_TAIL_2 = new Set([
  "没有", "不曾", "并未", "未曾", "只好", "只能", "却是", "只是", "也是", "又是",
  "便也", "仍旧", "依然", "始终", "终究", "连忙", "急忙", "赶紧", "不禁",
]);

/** SPEECH_TAG 里的两字修饰语，作为候选名尾部时整体剥掉 */
const SPEECH_MODIFIER_2 = new Set([
  "低声", "沉声", "轻声", "淡笑", "冷笑", "怒道", "叹道", "笑道", "喝道", "喊道",
  "喃喃", "低语", "怒喝", "冷笑", "失笑", "苦笑", "大笑", "笑问", "笑答", "开口",
]);

/**
 * 从 `text` 的 `endIdx`（动词/称谓的起始位置）**往左**取人名。
 *
 * ## 为什么不能用固定窗口的正则
 *
 * 固定 `{2,4}` 贪婪匹配会**从上一小句的尾巴开始切**：
 *   「旁边的苏长老沉声道」→ 候选「边的苏长老」→ 首字「边」被拒 → 苏长老整个漏掉
 * 收紧成 `{2}` 又会漏掉「青云宗主」这类 3 字名。
 * 改成非贪婪更糟：`{2,3}?` 会切到「的苏」。
 *
 * ## 正解
 *
 * 以动词/称谓为**右锚点**，往左逐个长度（4→3→2）尝试，
 * 每个长度都剥掉尾部修饰后交给 `isPlausibleName` 判定，
 * **取最长的那个合法结果**。
 *
 * 这样：
 *   「旁边的苏长老沉声道」→ 4字「边的苏长老」✗ → 3字「的苏长老」✗ → 2字「苏长老」✓
 *   「林川说道」          → 4字✗ → 3字「林川说」剥成「林川」✓
 *   「他低声说道」        → 4/3字首字是代词✗ → 2字「他低」✗ → 全拒（正确，本就不是名字）
 */
function takeNameBefore(text: string, endIdx: number): string | null {
  for (let len = 4; len >= 2; len--) {
    const start = endIdx - len;
    if (start < 0) continue;
    const raw = text.slice(start, endIdx);
    const cand = stripSpeechTail(raw);
    if (cand.length < 2 || cand.length > 4) continue;
    if (isPlausibleName(cand)) return cand;
  }
  return null;
}

/** 收集称谓型人名：`青云宗主`、`玄天老祖` 等（尾字是称谓，前面是名字） */
function collectHonorific(samples: SampledChapter[]): Map<string, number> {
  const tally = new Map<string, number>();
  for (const tail of HONORIFIC_TAIL) {
    for (const s of samples) {
      // 只定位称谓**起点**，名字由 takeNameBefore 往左回溯取
      const rx = new RegExp(tail, "g");
      rx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rx.exec(s.text)) !== null) {
        const cand = takeNameBefore(s.text, m.index);
        if (!cand) continue;
        tally.set(cand, (tally.get(cand) ?? 0) + 1);
      }
    }
  }
  return tally;
}

/** 是否像一个可入库的中文人名 */
/**
 * 这个候选到底该不该建卡（2026-12-12 用户令「哪怕把一些次要的人物略过去，也要把置信度提高」）。
 *
 * 三门，少一门都不建：
 *   ① 名字得像个名字（既有 isPlausibleName）；
 *   ② 至少有一条硬证据（对话标签 / 称谓）；或者它是主角补位（surname-only 但最高频）；
 *   ③ 置信度过线：0.5。旧版把「只出现过两三次的路人」也建了卡，
 *      卡片里没有一句人设，只有「出现约 2 次」——那种卡对写作毫无用处，只会稀释名册。
 *
 * 宁可少几个人，也不要一册没有内容的空卡：漏掉的人作者能手动补，
 * 一屏「证据=称谓」的空壳卡却要一条条删。
 */
export function shouldKeepCharacter(c: {
  name: string;
  confidence: number;
  evidence: string[];
}): boolean {
  if (!isPlausibleName(c.name)) return false;
  const hard = c.evidence.includes("speech") || c.evidence.includes("honorific");
  // 主角补位是唯一的软证据通道：它已经过了「最高频 + 跨六成章节」两道闸
  const isHeroPick = !hard && c.evidence.length === 1 && c.evidence[0] === "surname";
  if (!hard && !isHeroPick) return false;
  return c.confidence >= 0.5 || isHeroPick;
}

export function isPlausibleName(cand: string): boolean {
  if (cand.length < 2 || cand.length > 4) return false;
  if (NON_PERSON_WORDS.has(cand)) return false;
  // 首字是代词/虚词 → 一定不是人名。
  // 这条挡掉了大量切分碎片（「他低声」「有人低」的「他/有」开头）。
  if (IMPOSSIBLE_HEAD.has(cand[0]!)) return false;
  // ⚠️ 必须**先**逐字检查再按长度分支。
  // 旧实现里 4 字分支 `return hasSurname(cand)` 提前返回，
  // 导致含标点的碎片「宗。」他」只要首字是姓就直接放行 —— 这就是跨标点碎片的来源。
  for (const ch of cand) {
    if (NAME_STOP_CHARS.has(ch)) return false;
    if (!/[一-龥]/.test(ch)) return false;
  }
  if (cand.length === 4) return hasSurname(cand);
  // 「他们」「我们」「自己」这类代词
  if (/^(他们|我们|你们|自己|对方|此人|众人|大家|别人|他人|别人)$/.test(cand)) return false;
  // 昵称式两字名：「阿箬」「阿炳」「老黄」「小满」——中文小说里最常见的旁人称谓。
  // 旧实现只认姓氏，等于把这一类全判成「不是人名」，真机里阿箬明明有对话和动作，
  // 却连不进精修（界面显示「角色 1/1」）。后缀挡掉「小的」「老的」这类自称。
  if (cand.length === 2 && NICK_HEAD.has(cand[0]!) && !/^[的了着过是在吗呢吧啊]$/.test(cand[1]!)) return true;
  // ⚠️ 3 字候选必须**有姓氏**才算数。
  // 旧实现「cand.length === 3」直接放行，等于所有三字垃圾串都能建卡，
  // 这就是「他低声」「林川没有」混进角色列表的原因。
  return hasSurname(cand);
}

/** 昵称首字：「阿箬」「老黄」「小满」（2026-12-02 真机：这类名字被判成非人名） */
const NICK_HEAD = new Set(["阿", "老", "小"]);

/** 首字为代词/虚词时不可能是人名（「他低声」「有人低」「老沉声」） */
const IMPOSSIBLE_HEAD = new Set([
  "他", "她", "它", "我", "你", "您", "咱", "谁", "众", "有", "无", "不", "没",
  "这", "那", "哪", "什", "怎", "但", "却", "又", "也", "就", "才", "都", "再",
  "很", "太", "更", "最", "还", "已", "将", "被", "把", "让", "使", "令",
  "一", "两", "几", "某", "另", "各", "每", "全", "半", "多", "少", "好", "请",
  // 真机：临终前说道→「终前」、从那封信说道→「从那封信」、 thereafter 类碎片。
  // 这些字做人名首字几乎只出现在切分碎片里，补进阻断表。
  "终", "从", "临", "随", "此", "彼", "当", "每", "先", "后", "便", "即",
]);

/** 是否以姓氏开头（复姓优先） */
function hasSurname(name: string): boolean {
  if (name.length < 2) return false;
  if (COMPOUND_SURNAMES.has(name.slice(0, 2))) return true;
  // 现代题材常见「老陈 / 小王 / 小李」式称呼（2026-12-02 真机：老陈被漏掉）。
  // 只在第二字确为姓氏时放行，避免「老师 / 老公 / 老街」被当人名。
  if (/^老[一-龥]$/.test(name) && SURNAMES.has(name[1]!)) return true;
  return SURNAMES.has(name[0]!);
}

/**
 * 现代小说的两种高频人物引入句式（仙侠模式库不覆盖）：
 *   ① 身份判断句：「林岫是市局刑侦支队的警官」「老陈是报社主编」
 *   ② 动作+说话：「老陈把茶杯往桌上一顿，说……」「林岫抬起头说……」
 * 名字后隔了一段动作才出现说话动词，旧取词器以动词为右锚点回溯会抓到
 * 「一顿」「抬头」这类碎片，因此这里单独用句式左锚点取名字。
 */
const MODERN_IDENTITY_RE =
  /(?<![一-龥])([一-龥]{2,4})(?:是|身为|作为)[^。！？\n]{0,26}(?:警官|警察|记者|主编|编辑|医生|大夫|老师|教师|教授|经理|总监|总裁|老板|律师|法官|侦探|护士|司机|主任|局长|队长|领导|上司|同事|专家|学者|商人|线人|嫌疑人|证人)/g;
const MODERN_ACTION_SPEECH_RE =
  /(?<![一-龥])([一-龥]{2,4})(?:把|拿|站|走|抬|拍|端|推|转|低|笑|皱|摇|点|扶|抓|拽|敲|放|收)[^。！？\n]{1,24}[，,](?:说|问|道|喊|叫|答)/g;

function collectModernSpeech(samples: SampledChapter[]): Map<string, number> {
  const tally = new Map<string, number>();
  for (const s of samples) {
    for (const re of [MODERN_IDENTITY_RE, MODERN_ACTION_SPEECH_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s.text)) !== null) {
        const cand = m[1]!;
        if (!isPlausibleName(cand)) continue;
        tally.set(cand, (tally.get(cand) ?? 0) + 1);
      }
    }
  }
  return tally;
}

/** 姓氏开头且长度 2~3 的汉字串候选（用于频次兜底投票） */
function collectBySurname(samples: SampledChapter[]): Map<string, number> {
  const tally = new Map<string, number>();
  for (const s of samples) {
    // 在正文里找 2~3 字的姓氏开头串
    const rx = /[一-龥]{2,3}/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(s.text)) !== null) {
      const seg = m[0];
      for (let len = 2; len <= 3; len++) {
        if (seg.length < len) continue;
        const cand = seg.slice(0, len);
        if (!hasSurname(cand)) continue;
        if (!isPlausibleName(cand)) continue;
        tally.set(cand, (tally.get(cand) ?? 0) + 1);
      }
    }
  }
  return tally;
}

/**
 * 三路投票产出角色候选。
 *
 * 权重：对话标签 > 称谓 > 纯姓氏频次。
 * 纯姓氏频次是最弱的一路——中文里「方才」「忽然」这种词也以姓氏开头，
 * 所以它的票必须低，且必须靠 mentions 门槛（见 filterCharacters）。
 */
export function extractCharacters(
  samples: SampledChapter[],
  opts: { minMentions?: number; max?: number } = {},
): CharacterCandidate[] {
  const minMentions = opts.minMentions ?? 5;
  const max = opts.max ?? 40;

  const speech = collectSpeechTagged(samples);
  const honor = collectHonorific(samples);
  const byName = collectBySurname(samples);
  // 现代题材：身份判断句 + 动作后才说话，归入「称谓」这一硬证据路。
  // 不新增证据类型，避免下游按 evidence 枚举分支的地方漏改。
  const modern = collectModernSpeech(samples);

  const score = new Map<string, { ev: Set<CharacterCandidate["evidence"][number]>; raw: number }>();
  const bump = (name: string, ev: CharacterCandidate["evidence"][number], w: number) => {
    const cur = score.get(name) ?? { ev: new Set(), raw: 0 };
    cur.ev.add(ev);
    cur.raw += w;
    score.set(name, cur);
  };

  for (const [n, c] of speech) bump(n, "speech", c * 1.0);
  for (const [n, c] of honor) bump(n, "honorific", c * 0.8);
  for (const [n, c] of modern) bump(n, "honorific", c * 0.8);
  for (const [n, c] of byName) bump(n, "surname", c * 0.12);

  const out: CharacterCandidate[] = [];
  for (const [name, { ev, raw }] of score) {
    const mentions = countMentions(name, samples);
    if (mentions < minMentions) continue;
    // 只有姓氏频次一路证据的候选：默认丢弃。
    // 实测：这类候选**绝大多数**是贪婪切分碎片（「林川握」「云宗」）——
    // 中文里以姓氏开头的词（方才/忽然/后来）天然命中姓氏模式，
    // 频次再高也只是证明这串字常出现，不证明它是一个人名。
    //
    // 一刀切会误杀「不说话的主角」（2026-12-12 真机：一段三章样章里
    // 沈砚有四个动作、跨三章出现，却一句台词都没有 → 直接被丢，角色只剩配角）。
    // 但放宽这一条**不安全**：实测会把「林川握」这类贪婪切分碎片放进来
    // （既有守卫当场抓到）。所以这里保持严格，另走 `pickHeroCandidate`
    // 只补「最高频 + 跨六成章节」的那一个人——宁可只补主角，也不放碎片。
    if (!ev.has("speech") && !ev.has("honorific")) continue;
    // 归一化：对话票和称谓票给上限，纯频次只作微调
    const signal = Math.min(1, (ev.has("speech") ? 0.5 : 0) + (ev.has("honorific") ? 0.35 : 0))
      + Math.min(0.3, mentions / 200);
    out.push({
      name,
      confidence: Math.round(Math.min(1, signal + (ev.size === 3 ? 0.1 : 0)) * 100) / 100,
      evidence: [...ev],
      mentions,
      firstChapter: findFirstChapter(samples, name),
    });
    void raw;
  }

  out.sort((a, b) => b.mentions - a.mentions || b.confidence - a.confidence);

  // 说话的人只占一部分，不说话的那个往往就是主角
  // 补位的人不能是「已经靠硬证据进来的那位」——否则并列时先到先得，
  // 真主角会被已经入表的人顶掉（真机：阿棠与沈砚同 4 次，沈砚因此消失）。
  const hero = pickHeroCandidate(samples, score, minMentions, new Set(out.map((c) => c.name)));
  if (hero) {
    // 补位后必须重排：下游（buildParsedBundle）用  判主角，
    // 直接 unshift 会把一个配角顶成主角。它该插在「按提及次数」该在的位置。
    out.push(hero);
    out.sort((a, b) => b.mentions - a.mentions || b.confidence - a.confidence);
  }

  return out.slice(0, max);
}

/**
 * 主角补位（2026-12-12 真机）。
 *
 * 三路投票全部靠「对话标签 / 称谓」这类硬证据，于是一个通篇以第三人称叙述、
 * 几乎不开口的主角会被整体漏掉：导入之后游戏本里只有配角，玩家第一眼就问
 * 「我的人呢」。
 *
 * 这里只补**一个人**，而且只认最低限度的三条：
 *   · 出现次数在候选里最高（主角必然如此）；
 *   · 跨了六成以上的章节（客串角色做不到）；
 *   · 名字里没有动词字（挡「林川握」「沈砚握」这类切分碎片）。
 */
const HERO_VERB_CHARS =
  /[发现了想起说出走来看听吃喝来到去过给做想会能要镇守护主领握持佩提拿拔攥拎擎抚按托捧砍刺斩挥劈踹踢跑站坐卧躺望闻问切]/;

/**
 * 末字是「门派/地点」后缀的字不可能是主角名。
 *
 * 真机：『站在青云宗的山门前』被姓氏路切出「云宗」，它在每章都出现（因为它在
 * 每一章的门派句里），于是「最高频 + 跨六成章节」两条全中，被选成了主角。
 * 中文人名几乎不会以 宗/门/派/城/山 收尾——这类字一出现，说明这个候选是
 * 某个专名的尾巴，不是一个人的名字。
 */
const ENTITY_TAIL_CHARS =
  /(门|派|宗|帮|教|盟|宫|殿|阁|堂|会|城|山|谷|湖|江|河|峰|洲|岛|府|关|观|寺|塔|楼|林|原|渡|港|剑|刀|枪|鼎|环|珠|玉|符|丹|甲|袍|杖|幡|镜|钟)$/;

function pickHeroCandidate(
  samples: SampledChapter[],
  score: Map<string, { ev: Set<CharacterCandidate["evidence"][number]>; raw: number }>,
  minMentions: number,
  taken: Set<string>,
): CharacterCandidate | null {
  const span = Math.max(1, samples.length);
  const needSpan = Math.ceil(span * 0.6);
  let best: { name: string; mentions: number } | null = null;
  for (const name of score.keys()) {
    if (taken.has(name)) continue;
    if (name.length < 2 || name.length > 3) continue;
    if (!isPlausibleName(name)) continue;
    if (HERO_VERB_CHARS.test(name)) continue;
    if (ENTITY_TAIL_CHARS.test(name)) continue;
    const mentions = countMentions(name, samples);
    if (mentions < minMentions) continue;
    if (countChaptersWith(samples, name) < needSpan) continue;
    if (!best || mentions > best.mentions) best = { name, mentions };
  }
  if (!best) return null;
  return {
    name: best.name,
    // 证据最弱的一路：置信度必须低于硬证据角色（否则会抢走「主角」这个位置）
    confidence: 0.4,
    evidence: ["surname"],
    mentions: best.mentions,
    firstChapter: findFirstChapter(samples, best.name),
  };
}

/** 这个名字出现在多少个不同章节里（碎片跨不了章，真人名能） */
function countChaptersWith(samples: SampledChapter[], name: string): number {
  let n = 0;
  for (const s of samples) if (s.text.includes(name)) n += 1;
  return n;
}

function findFirstChapter(samples: SampledChapter[], name: string): number {
  for (const s of samples) {
    if (s.text.includes(name)) return s.index;
  }
  return samples[0]?.index ?? 1;
}

// ─── 世界书词条 ────────────────────────────────────────────

export interface LoreCandidate {
  name: string;
  /** artifact/pill/technique/location/material */
  type: string;
  content: string;
  mentions: number;
  confidence: number;
}

/**
 * 清洗 detector 给出的实体名。
 *
 * detector 的模式是「1~3 个汉字 + 专名后缀」，天然会把动词/代词粘进前缀：
 * 「必须找到玄天鼎」→「到玄天鼎」、「手持青锋剑」→「持青锋剑」。
 * 上游不动（改了会影响既有蒸馏与自动建卡的召回），
 * 这里在 M3 入口处剥掉首尾功能字，剥完不是完整专名就整个丢掉。
 */
const LEAD_JUNK = new Set([
  "到", "去", "来", "把", "被", "将", "已", "正", "在", "是", "有", "为", "与",
  "和", "及", "对", "从", "由", "用", "拿", "持", "带", "见", "看", "听", "说",
  "的", "了", "着", "过", "起", "得", "地", "又", "也", "都", "还", "就", "才",
  "一", "两", "三", "四", "五", "六", "七", "八", "九", "十", "这", "那", "其",
  // 量词：柄青锋剑 / 把玄天鼎 / 支长剑
  "柄", "把", "支", "条", "颗", "枚", "件", "张", "面", "枚", "缕", "丝",
  // 首字量词（detector 把量词切进了实体名里）：一座青铜 / 一口鼎
  // ⚠️ 不要放「道」——「玄天大道」这类正当设定名会被误伤
  "座", "口", "部", "尊", "位", "名", "双", "对", "群", "堆", "批",
]);
const TRAIL_JUNK = new Set([
  "的", "了", "着", "过", "们", "呢", "吧", "啊", "之", "所", "而",
  // 尾部量词：青铜古「座」/ 一「口」鼎 / 半「部」剑谱
  "座", "口", "部", "只", "把", "柄", "支", "条", "颗", "枚", "件", "张", "面",
  "缕", "丝", "尊", "位", "名", "双", "对", "群", "堆", "批",
  // detector 的贪婪切分把下一句的开头粘进来了：「章玄天鼎」「苏长老亲自引」
  "章", "节", "回", "卷", "篇", "段", "引", "亲", "自", "曰", "云",
]);

/**
 * 残留动词字：detector 的模式是「贪婪取 1~3 字 + 后缀」，
 * 所以「林川发现剑身」会切出「川发现剑」这种横跨人名与动词的碎片。
 * 含这些字的名字一律拒——宁可漏一条法宝，不可往世界书里灌垃圾。
 */
const VERB_IN_NAME = /[发现了想起说出走来看听吃喝来到去过给做想会能要镇守护主领]/;
// 「X 道」只在**带数字前缀**时才是切分碎片（「一道剑光」「三道伤口」），
// 「玄天大道」「天道法则」这类正当设定名必须放过——之前误伤过。
const VERB_TAIL_NUM = /[一二三四五六七八九十两]道/;

/**
 * 整词黑名单（2026-12-12）：detector 是「1~3 汉字 + 专名后缀」，
 * 于是「无法回头」「不敢出声」被切成了「无法」「不敢」并标成 technique。
 * 这类碎片在真书上占世界条目的可观比例（实测 60 条里至少 3 条是动词组合）。
 * 用**整词精确匹配**而不是删字：删「无」会误伤「无量」「无常」这类正当设定名。
 */
const ENTITY_PHRASE_STOP = new Set([
  "无法", "不敢", "不能", "不肯", "不见", "不觉", "不是", "不过", "不但", "不用",
  "不久", "不知", "不想", "不愿", "不用", "不由", "不曾", "不如", "不止", "不足",
  "果然", "忽然", "自然", "已然", "仍然", "竟已", "便已", "却已", "已是", "全都",
  "半晌", "良久", "片刻", "须臾", "此时", "那时", "此地", "那边", "这边", "何处",
  "终于", "方才", "刚刚", "已经", "曾经", "将要", "立刻", "马上", "随即", "忽然之间",
  "乃至", "于是", "只是", "因为", "所以", "虽然", "如此", "这般", "一直", "仍旧", "依然", "仿佛",
  /**
   * 题材泛称词（2026-12-12 真书实测后补）。
   *
   * 妖刀记 383 章跑出来 60 条世界条目，前十里「武功」「江湖」「武林」都在。
   * 这些词**每一章都出现**，但它们不是这本书的设定，是这一**类**书的设定；
   * 建卡之后它们会变成「人人都沾边」的锚点，把 40 个角色补成一模一样
   * 的「武功／刀法／妖刀／出身东海」——等于没补，而且全错。
   *
   * 判据照旧是整词精确匹配：「修罗刀法」不受影响，只挡裸的「刀法」。
   */
  "武功", "内力", "内功", "外功", "真气", "修为", "境界", "经脉", "丹田",
  "刀法", "剑法", "掌法", "拳法", "腿法", "身法", "步法", "心法", "招式",
  "轻功", "功法", "法宝", "兵器", "暗器", "法器", "符箓", "丹药",
  "江湖", "武林", "天下", "世间", "世人", "众人", "正道", "魔道", "邪道",
  "官府", "朝廷", "二掌",
  // 器物与身体的泛称：真书把它们当成了「法宝」
  "长剑", "短剑", "铁剑", "钢刀", "长刀", "弯刀", "短刀", "长枪", "刀剑", "兵刃",
  "鲜血", "尸首", "尸体", "手腕", "肩膀", "胸口", "帐中", "房中",
  // 称谓碎片：detector 把「代掌门」切成了专名
  "代掌门", "大派", "本门", "大门",
  // 第四轮实测残留：机构后缀被贪婪切出来的组合词
  "会不会", "决计不会", "不会", "所经", "练功", "心诀", "掌门", "法门", "教门", "衙门",
  "世界", "视界", "脑海", "本城", "上门", "巡城", "少城",
  // 身体+珠：detector 把「汗珠落在唇珠上」切成了两件法宝
  "汗珠", "唇珠", "血珠", "泪珠", "水珠", "露珠", "眼珠", "雨珠", "水滴", "血滴",
]);

function cleanEntityName(raw: string): null | string {
  const rawTrim = raw.trim();
  if (ENTITY_PHRASE_STOP.has(rawTrim)) return null;
  // 双字归属动词要整体剥：LEAD_JUNK 只有单字「入」，
  // 于是「拜入青云门」被原样留下，世界卡里多出一条不存在的门派。
  let s = raw.trim().replace(/^(?:拜入|拜在|投奔|投身|加入|归入|隶属|师从|运起|运转|催动|催起|施展|使出|使起|练成|修成|学成)/, "").trim();
  // 交替剥首尾 junk，最多 4 轮。
  // 「苏长老亲自引」要先剥「引」→「苏长老亲自」再剥「自」才干净，
  // 只剥固定 2 轮会漏（实测这正是碎片残留的主因）。
  for (let i = 0; i < 4; i++) {
    let changed = false;
    if (s.length >= 2 && LEAD_JUNK.has(s[0]!)) {
      s = s.slice(1);
      changed = true;
    }
    if (s.length >= 2 && TRAIL_JUNK.has(s[s.length - 1]!)) {
      s = s.slice(0, -1);
      changed = true;
    }
    if (!changed) break;
  }
  // 逐字剥完之后再剥一次双字动词：LEAD_JUNK 里有「又」，剥掉它才露出「催动」，
  // 若只在入口剥一次，「又催动碧火神功」会原样成为一条世界卡。
  s = s.replace(/^(?:拜入|拜在|投奔|投身|加入|归入|隶属|师从|运起|运转|催动|催起|施展|使出|使起|练成|修成|学成|已经|早已)/, "").trim();
  if (s.length < 2) return null;
  if (VERB_IN_NAME.test(s)) return null;
  if (VERB_TAIL_NUM.test(s)) return null;
  return isCompleteEntityName(s) ? s : null;
}

/**
 * 现代题材实体路（2026-12-02 真机新增）。
 * entity-detector 的模式库是仙侠专用（丹药/法宝/功法/山脉/宗门），
 * 现代小说里的「临江市 / 望江传媒 / 市局刑侦支队 / 青栖会」一个都抓不到。
 * 这里补一组机构与地名后缀，仍走同一套 cleanEntityName 清洗，不碰仙侠模式库。
 */
// 必须非贪婪：贪婪模式会把「临江市分六个区」整句吞成一个实体（真机抓到），
// 清洗后整条丢弃，结果现代地名全军覆没。
const MODERN_ORG_RE =
  /(?<![一-龥])([一-龥]{2,8}?(?:集团|传媒|报社|公司|支队|检察院|法院|警局|事务所|工作室|俱乐部|商会|协会|银行|医院|大学|学院|学校|会))/g;
const MODERN_PLACE_RE =
  /(?<![一-龥])([一-龥]{2,6}?(?:市|区|县|街道|路|巷|大厦|广场|公寓|码头|仓库|酒店))/g;
const MODERN_ENTITY_STOP = new Set([
  "社会", "机会", "聚会", "会议", "约会", "工会", "学会", "教会", "晚会",
  "宴会", "班会", "入会", "入会要", "协会", "商会", "误会", "大会", "委员会",
  "黑社会", "这种会", "那次会", "一次会",
]);

/** 现代实体清洗：同样剥首尾垃圾，但不套仙侠的动词表与后缀表。 */
function cleanModernEntity(raw: string): string | null {
  let s = raw.trim();
  for (let i = 0; i < 4; i++) {
    let changed = false;
    if (s.length >= 2 && LEAD_JUNK.has(s[0]!)) {
      s = s.slice(1);
      changed = true;
    }
    if (s.length >= 2 && TRAIL_JUNK.has(s[s.length - 1]!)) {
      s = s.slice(0, -1);
      changed = true;
    }
    if (!changed) break;
  }
  if (s.length < 3 || s.length > 8) return null;
  if (!/^[一-龥]+$/.test(s)) return null;
  if (MODERN_ENTITY_STOP.has(s)) return null;
  return isCompleteEntityName(s, true) ? s : null;
}

/**
 * 功法句式（2026-12-12 真机）。
 *
 * 「他运起碧火神功」——detector 会把「他运起碧火神功」整串当成一个实体，
 * 清洗时「运」「起」是动词垃圾剥不干净，`isCompleteEntityName` 一票否决，
 * 于是**最典型的功法句反而什么都抽不到**。而「运起／催动」正是按世界观补人
 * 判断「这门功夫他会不会」所依赖的句式——识别不到就永远补不出来。
 *
 * 这里用**句式**精确切：动词后面紧跟的那个专名才是功法名，且必须以后缀收尾。
 */
const TECH_SENTENCE_RE =
  /(?:运起|运转|催动|催起|施展|使出|使起|练成|修成|学成|学会|祭起)([一-龥]{2,8}?(?:诀|经|功|大法|心法|真解|秘录|剑法|刀法|掌法|身法|拳法|腿法|神通|之术))/g;

function detectTechniquePhrases(text: string): Array<{ name: string; type: string }> {
  const out: Array<{ name: string; type: string }> = [];
  TECH_SENTENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TECH_SENTENCE_RE.exec(text)) !== null) {
    const name = (m[1] || "").trim();
    if (name.length >= 3) out.push({ name, type: "technique" });
  }
  return out;
}

function detectModernEntities(text: string): Array<{ name: string; type: string }> {
  const out: Array<{ name: string; type: string }> = [];
  for (const [re, type] of [
    [MODERN_ORG_RE, "faction"],
    [MODERN_PLACE_RE, "location"],
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const name = cleanModernEntity(m[1] ?? "");
      if (!name) continue;
      out.push({ name, type });
    }
  }
  return out;
}

/** 从采样集里抽世界书草稿。复用 entity-detector 的模式库，不重复造轮子。 */
export function extractLore(
  samples: SampledChapter[],
  opts: { minMentions?: number; max?: number } = {},
): LoreCandidate[] {
  const minMentions = opts.minMentions ?? 3;
  const max = opts.max ?? 60;

  const merged = new Map<string, { type: string; mentions: number }>();
  for (const s of samples) {
    const res = detectEntities(s.text, { enableOwnership: false });
    // 仙侠模式库 + 现代机构地名路，两路合并后走同一套清洗与去重。
    const all = [
      ...res.entities
        .filter((e) => e.type !== "character") // 角色由 extractCharacters 单独负责
        .map((e) => ({ name: e.name, type: e.type, precleaned: false })),
      // 现代路已经用 cleanModernEntity 洗过；再走一遍仙侠 cleanEntityName
      // 会被「会=动词」「长名须以剑鼎城结尾」两条规则误杀（真机：青栖会/市局刑侦支队全丢）。
      ...detectModernEntities(s.text).map((e) => ({ ...e, precleaned: true })),
      // 功法句式：动词后面紧跟的才是功法名，已经切准，不再过清洗
      ...detectTechniquePhrases(s.text).map((e) => ({ ...e, precleaned: true })),
    ];
    for (const e of all) {
      const name = e.precleaned ? e.name : cleanEntityName(e.name);
      if (!name) continue;
      /**
       * 整词黑名单要对**两条路都生效**（2026-12-12 实测）。
       * 现代路是 `precleaned: true`，它绕过了 cleanEntityName —— 于是「无法」「不敢」
       * 「终于」这些动词组合照样进了世界条目。在这里统一拦一次，别再分头加表。
       */
      if (ENTITY_PHRASE_STOP.has(name)) continue;
      const cur = merged.get(name);
      if (cur) {
        cur.mentions += 1;
        // 多类型命中时优先保留更具体的类型
        if (cur.type !== e.type && e.type !== "material") cur.type = e.type;
      } else {
        merged.set(name, { type: e.type, mentions: 1 });
      }
    }
  }

  const out: LoreCandidate[] = [];
  for (const [name, info] of merged) {
    const mentions = countMentions(name, samples);
    if (mentions < minMentions) continue;
    const type = correctEntityType(name, info.type);
    // 形状不对就不是这类东西（大腿不是功法、结果不是法宝）
    if (!passesAnchorShape(name, type)) continue;
    out.push({
      name,
      type,
      // 规则提炼不该编设定。content 只放「出现位置 + 频次」这类客观事实，
      // 具体设定留空让作者填或让后续 AI 填表补。
      /**
       * 挂上原句（2026-12-12）。
       *
       * 旧 content 是「原文自动识别：法宝（出现约 4 次）」——这种卡片注不进提示词、
       * 也帮不上补人，读起来什么都没有。那句话本身就是作者写的设定，
       * 同时是「按世界观补人」核对一致性的依据。查不到原句时才退回元数据式描述。
       */
      content: (() => {
        const ev = firstSentenceWith(samples, name);
        return ev
          ? `原文出处：「${ev}」`
          : `导入原文自动识别：${describeType(type)}（在采样范围内出现约 ${mentions} 次）。设定详情待补。`;
      })(),
      mentions,
      confidence: Math.min(1, Math.round((0.4 + mentions / 100) * 100) / 100),
    });
  }
  out.sort((a, b) => b.mentions - a.mentions);
  // 真机（2026-12-02）：「玄冥府」与「北境玄冥府」同时建卡——同一实体，
  // 短名是长名的子串且出现次数更多。包含关系去重，只留长名（信息更全）。
  const deduped: LoreCandidate[] = [];
  for (const c of out) {
    const coveredByLonger = deduped.some(
      (d) => d.name !== c.name && d.name.includes(c.name) && d.mentions >= c.mentions * 0.5,
    );
    if (coveredByLonger) continue;
    const shorterOnes = deduped.filter((d) => c.name.includes(d.name) && c.mentions >= d.mentions * 0.5);
    for (const s of shorterOnes) deduped.splice(deduped.indexOf(s), 1);
    deduped.push(c);
  }
  return deduped.slice(0, max);
}

/** 采样正文里第一句包含这个名字的句子（世界卡的「出处」） */
function firstSentenceWith(samples: SampledChapter[], name: string, maxChars = 100): string {
  for (const s of samples) {
    for (const sent of s.text.split(/[。！？!?；;…]+|\n+/)) {
      const t = sent.trim();
      if (!t.includes(name)) continue;
      return t.length > maxChars ? `${t.slice(0, maxChars)}…` : t;
    }
  }
  return "";
}

function describeType(t: string): string {
  switch (t) {
    case "pill": return "丹药";
    case "artifact": return "法宝";
    case "technique": return "功法";
    case "location": return "地点";
    case "material": return "材料";
    case "faction": return "势力/组织";
    default: return "设定条目";
  }
}

/**
 * 按名字后缀纠正类别（2026-12-12 真机）。
 *
 * entity-detector 把「青云门」判成 `location` —— 于是**所有门派都进了地理桶**，
 * 世界锚点里没有「势力」，按世界观补人永远补不出门派归属，只会补出一堆
 * 莫名其妙的兵器。这是「解析全是错的」里可复现的一条。
 *
 * 只纠正末字有唯一解释的几个字，且只往 faction / technique 两个方向纠正：
 * 反过来把地点改成势力会误伤「藏书阁」「大雄宝殿」「聚义堂」这类真地点。
 */
/**
 * 门派判据：末字是组织词，**且总长至少 3 个字**。
 *
 * 真书实测：只判末字时，「大门」「本门」「法门」「教门」「衙门」「雷门」全成了势力，
 * 势力锚点里一半是这些词，补出来的门派归属自然也是错的。
 * 宁可漏掉两字的真门派（雷门），也不要让「大门」当上势力。
 */
const SECT_SUFFIX_RE = /^[一-龥]{2,}(门|派|宗|帮|教|盟)$/;
const TECH_SUFFIX_RE = /(诀|经|功|心法|真解|秘录|剑谱|刀谱)$/;

/**
 * 锚点形状校验（2026-12-12 真书第三轮）。
 *
 * detector 的后缀模式很宽（「1~3 汉字 + 后缀」），于是『大腿』『希望』『抱拳』
 * 『结果』都被切成了功法或法宝。清理首尾垃圾挡不住它们——它们的形状本身就不对。
 *
 * 所以再加一道：**名字的末字必须与它声称的类别相符**。
 *   · 功法以 诀/经/功/心法/真解/秘录/大法/剑法/刀法/掌法/身法/拳法 结尾；
 *   · 法宝兵器以 剑/刀/枪/鼎/环/珠/玉/符/镜/钟/塔/印/幡/杖/琴/箫/笛/甲/袍/丹 结尾。
 * 裸的「法」不算（阵法、论法、却无法都不是一门功夫），「拳」「掌」「腿」也不算
 * （抱拳、左掌、指掌、大腿都是动作或身体）。
 *
 * 地名与势力不校验：城/山/谷/湖 这些字太常见，校验只会误杀真地名。
 */
const TECH_TAIL = /(诀|经|功|心法|真解|秘录|大法|神通|之术|剑法|刀法|掌法|身法|拳法|谱)$/;
const ITEM_TAIL = /(剑|刀|枪|鞭|弓|鼎|环|珠|玉|符|镜|钟|塔|印|幡|杖|琴|箫|笛|甲|袍|丹|散|膏|锤|斧|钩)$/;

/** 地名末字：城/山/谷/湖/江/河/海 … 「界」不算（世界、视界都不是地名） */
const GEO_TAIL = /(城|山|谷|湖|江|河|海|关|岭|峰|岛|州|府|郡|县|市|区|镇|村|寨|寺|观|洞|林|原|渡|港|街|巷|路|楼|阁|殿|宫|院|堂|台|桥|泉|川|洲|域)$/;

function passesAnchorShape(name: string, type: string): boolean {
  if (type === "technique") return TECH_TAIL.test(name);
  if (type === "item") return ITEM_TAIL.test(name);
  if (type === "location") return GEO_TAIL.test(name);
  return true;
}

function correctEntityType(name: string, type: string): string {
  if (type === "location" && SECT_SUFFIX_RE.test(name)) return "faction";
  if (type === "location" && TECH_SUFFIX_RE.test(name)) return "technique";
  return type;
}

// ─── 伏笔 ──────────────────────────────────────────────────

export interface CommitmentCandidate {
  description: string;
  /** 出现在哪一章 */
  chapter: number;
  priority: "high" | "medium" | "low";
  confidence: number;
}

/**
 * 线索句式——命中即说明作者在这儿留了钩子。
 * 这些是中文网文里最常见的「未兑现承诺」标记。
 */
const HOOK_PATTERNS: Array<{ re: RegExp; priority: CommitmentCandidate["priority"]; weight: number }> = [
  { re: /(日后|将来|未来)[^。！？]{0,24}(一定|必然|会|将)[^。！？]{0,24}[。！？]/g, priority: "high", weight: 1 },
  { re: /(总有一天|迟早)[^。！？]{0,24}[。！？]/g, priority: "high", weight: 1 },
  { re: /(发誓|发誓要|立誓|起誓|发誓道)[^。！？]{0,24}[。！？]/g, priority: "high", weight: 1 },
  { re: /(承诺|答应|许诺|约定)[^。！？]{0,24}[。！？]/g, priority: "high", weight: 1 },
  { re: /(欠[^。！？]{0,12}(?:一个|一次|一笔)?[^。！？]{0,12})[。！？]/g, priority: "medium", weight: 1 },
  { re: /(必须[^。！？]{0,20}(?:找到|回来|完成|复仇|救回|带回))[^。！？]{0,12}[。！？]/g, priority: "medium", weight: 1 },
  { re: /(只有[^。！？]{0,20}(?:才能|才能)[^。！？]{0,20})[。！？]/g, priority: "medium", weight: 1 },
  { re: /(疑点|蹊跷|奇怪的是|不对劲)/g, priority: "medium", weight: 1 },
  { re: /(似乎[^。！？]{0,20}(?:有什么|藏着|隐瞒))/g, priority: "low", weight: 1 },
  { re: /(未完待续|敬请期待)/g, priority: "low", weight: 1 },
];

/** 单句去重（同一句在多章重复出现只留一条，取最早出现的那章） */
export function extractCommitments(
  samples: SampledChapter[],
  opts: { max?: number } = {},
): CommitmentCandidate[] {
  const max = opts.max ?? 40;
  const seen = new Map<string, CommitmentCandidate>();

  for (const s of samples) {
    for (const { re, priority, weight } of HOOK_PATTERNS) {
      const rx = new RegExp(re.source, re.flags);
      let m: RegExpExecArray | null;
      while ((m = rx.exec(s.text)) !== null) {
        const raw = m[0].trim();
        if (raw.length < 6) continue;
        const key = raw.replace(/\s+/g, "").slice(0, 24);
        const prev = seen.get(key);
        if (prev) continue; // 同一句在多章重复出现 → 只留最早那章
        seen.set(key, {
          description: raw,
          chapter: s.index,
          priority,
          confidence: Math.min(1, 0.4 + weight * 0.2),
        });
      }
    }
  }

  const out = [...seen.values()].sort((a, b) => {
    const rank = { high: 0, medium: 1, low: 2 } as const;
    return rank[a.priority] - rank[b.priority] || a.chapter - b.chapter;
  });
  return out.slice(0, max);
}

// ─── 聚合摘要（timelineDigest / storylineDigest）────────────

/**
 * 按章取「信息密度最高的一句」当摘要。
 *
 * 不做真正的摘要压缩——规则压缩出来的句子必然丢信息，
 * 反而误导 AI。这里只做一件事：把每章最能代表发生了什么的那一句挑出来，
 * 按章序拼成可读的骨架。真正的压缩交给 LLM 的 ChapterSummary 流程。
 */
export function pickRepresentativeSentence(text: string): string {
  const sentences = text
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8 && s.length <= 60);
  if (sentences.length === 0) {
    return text.trim().slice(0, 50);
  }
  // 含「因为/所以/于是/却/但/竟然/忽然」等转折连接的句子信息量更大
  let best = sentences[0]!;
  let bestScore = -1;
  for (const s of sentences) {
    let sc = 0;
    if (/[一-龥]/.test(s)) sc += 1;
    sc += Math.min(3, (s.match(/[，。！？、；：]/g)?.length ?? 0)) * 0.2;
    if (/(因为|所以|于是|却|但是|竟然|忽然|终于|发现|意识到|决定|出手)/.test(s)) sc += 2;
    if (/(说道|问道|笑道|喝道)/.test(s)) sc -= 1; // 纯对白句信息量低
    if (sc > bestScore) {
      bestScore = sc;
      best = s;
    }
  }
  return best;
}

/** 生成 timelineDigest：按章序的骨架摘要 */
export function buildTimelineDigest(
  samples: SampledChapter[],
  opts: { maxChars?: number } = {},
): string {
  const maxChars = opts.maxChars ?? 4000;
  const lines: string[] = [];
  for (const s of samples) {
    const line = `第${s.index}章《${s.title}》：${pickRepresentativeSentence(s.text)}`;
    lines.push(line);
    if (lines.join("\n").length > maxChars) break;
  }
  return lines.join("\n");
}

/** 生成 storylineDigest：只保留带转折/决策的大事件（比 timeline 更短更粗） */
export function buildStorylineDigest(
  samples: SampledChapter[],
  opts: { maxLines?: number } = {},
): string {
  const maxLines = opts.maxLines ?? 30;
  const lines: string[] = [];
  for (const s of samples) {
    const sent = pickRepresentativeSentence(s.text);
    if (!/(发现|意识到|决定|出手|背叛|死亡|突破|斩杀|逃|救|夺|毁|灭|成|败|胜|败|加入|离开|归来|现身)/.test(sent)) {
      continue;
    }
    lines.push(`第${s.index}章：${sent}`);
    if (lines.length >= maxLines) break;
  }
  return lines.join("\n");
}

// ─── 统一入口 ──────────────────────────────────────────────

export interface ExtractedAssets {
  characters: CharacterCandidate[];
  lore: LoreCandidate[];
  commitments: CommitmentCandidate[];
  timelineDigest: string;
  storylineDigest: string;
  /** 实际采样了多少章 / 采样总字数，写进日志便于事后判断提炼质量 */
  sampledChapters: number;
  sampledWords: number;
}

export interface ExtractOptions extends SampleOptions {
  maxCharacters?: number;
  maxLore?: number;
  maxCommitments?: number;
  minCharacterMentions?: number;
  /** 世界条目最少提及几次才收（不传则按篇幅：短篇 1、长书 3） */
  minLoreMentions?: number;
}

export function extractAssets(
  chapters: ParsedChapter[],
  opts: ExtractOptions = {},
): ExtractedAssets {
  const samples = sampleChapters(chapters, opts);
  const sampledWords = samples.reduce((s, c) => s + countWords(c.text), 0);
  return {
    characters: extractCharacters(samples, {
      minMentions: opts.minCharacterMentions ?? 5,
      max: opts.maxCharacters ?? 24,
    }),
    // 短篇的世界门槛要降（2026-12-12 真机）：三章样章里「青云门」只出现 2 次、
    // 「碧火神功」1 次，默认门槛 3 会连门派和功法一起滤掉——世界立不起来，
    // 后面「按世界观补人」就一个人也补不到。长书仍保持 3，避免碎片灌进卡池。
    lore: extractLore(samples, {
      max: opts.maxLore ?? 60,
      minMentions: opts.minLoreMentions ?? (samples.length < 20 ? 1 : 3),
    }),
    commitments: extractCommitments(samples, { max: opts.maxCommitments ?? 40 }),
    timelineDigest: buildTimelineDigest(samples),
    storylineDigest: buildStorylineDigest(samples),
    sampledChapters: samples.length,
    sampledWords,
  };
}

/**
 * 提炼结果的紧凑摘要——给 UI 展示用。
 * 不返回全部候选（可能几十条），只给每类前 N 条 + 总数，让作者快速判断
 * 「这套草稿值不值得逐个审」，而不是被一屏列表淹没。
 */
export interface AssetsPreview {
  sampledChapters: number;
  sampledWords: number;
  characters: { total: number; top: Array<{ name: string; confidence: number; evidence: string[]; mentions: number }> };
  lore: { total: number; top: Array<{ name: string; type: string; mentions: number }> };
  commitments: { total: number; byPriority: Record<string, number>; top: Array<{ description: string; chapter: number; priority: string }> };
  digests: { timelineChars: number; storylineChars: number };
}

export function summarizeAssets(assets: ExtractedAssets, topN = 8): AssetsPreview {
  const byPriority: Record<string, number> = {};
  for (const c of assets.commitments) {
    byPriority[c.priority] = (byPriority[c.priority] ?? 0) + 1;
  }
  return {
    sampledChapters: assets.sampledChapters,
    sampledWords: assets.sampledWords,
    characters: {
      total: assets.characters.length,
      top: assets.characters.slice(0, topN).map((c) => ({
        name: c.name,
        confidence: c.confidence,
        evidence: c.evidence,
        mentions: c.mentions,
      })),
    },
    lore: {
      total: assets.lore.length,
      top: assets.lore.slice(0, topN).map((l) => ({ name: l.name, type: l.type, mentions: l.mentions })),
    },
    commitments: {
      total: assets.commitments.length,
      byPriority,
      top: assets.commitments.slice(0, topN).map((c) => ({
        description: c.description.slice(0, 60),
        chapter: c.chapter,
        priority: c.priority,
      })),
    },
    digests: {
      timelineChars: assets.timelineDigest.length,
      storylineChars: assets.storylineDigest.length,
    },
  };
}
