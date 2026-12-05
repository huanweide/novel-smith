/**
 * 角色卡准入 —— 谁配拥有一张卡，谁不配
 *
 * 规则（用户原话，2026-11-14）：
 *   "当角色出现时，如果他是个重要角色，至少得有个名字，或者有一定重要的戏份，才能进入角色卡；
 *    如果连名字都没有（比如是个店小二），那就不能进角色卡。
 *    如果这个角色已经死了，可以把他放在后面，作为退场死亡角色，但依然可以打开他的角色卡。"
 *
 * 两条判据，全部确定性，不问模型：
 *   1. 准入门 = 有没有「名字」。「店小二」这种职业泛称不算名字——
 *      他连被称呼的资格都没有，自然没有卡。正文里他仍然存在、仍然可以互动，
 *      只是名录里不出现（受限永远低于自由：不建卡 ≠ 不许写他）。
 *   2. 死亡不是删除。退场角色排序垫后，卡永远打得开——死人留下的线索
 *      往往比活人还多（谁杀的他、他死前藏着什么）。
 *
 * 纯函数，零 LLM，可单测。
 */

/** CharacterSheet 的死亡相关字段（与 characters/route.ts 的接口解耦，这里只认需要的） */
export interface MortalSheet {
  dead?: boolean;
  /** 退场回合（kill 成功时由引擎写入；手动标记时也可填） */
  exitRound?: number;
}

/**
 * 职业与身份泛称——没有名字的人。
 *
 * 判据：这些词是「岗位」不是「称呼」。你可以说"那个店小二"，
 * 但你不能对着"店小二"三个字建立一段恩怨——它不指向任何一个人。
 * 精确匹配，不做子串：避免误杀「小二哥」这类绰号与「柳掌柜」这类姓名。
 */
const GENERIC_NAMES = new Set([
  // 店铺与市井
  "店小二", "小二", "伙计", "掌柜", "老板", "老板娘", "摊主", "贩夫", "商贩", "路人", "路人甲",
  "路人乙", "百姓", "平民", "众人", "人群", "围观者", "看客", "行人",
  // 宅院与杂役
  "侍女", "丫鬟", "婢女", "仆人", "仆役", "家丁", "门房", "管家", "杂役", "杂工", "厨子", "厨娘",
  "马夫", "车夫", "船夫", "挑夫", "脚夫", "更夫",
  // 行走江湖的岗位
  "护卫", "守卫", "卫士", "亲卫", "侍卫", "保镖", "镖师", "士兵", "士卒", "卒", "兵卒", "军士",
  "斥候", "哨探", "岗哨", "守门人", "门卫", "捕快", "衙役", "差役", "狱卒", "禁军", "巡兵",
  // 泛称的人
  "老者", "老人", "老翁", "老妇", "妇人", "妇女", "汉子", "壮汉", "汉子们", "少年", "少女",
  "孩子", "孩童", "小孩", "婴儿", "青年", "中年人", "男子", "女子", "男人", "女人", "老头",
  "老太婆", "胖子", "瘦子", "高个", "矮个", "独眼", "瘸子", "疤脸",
  // 修行界的无名者
  "修士", "散修", "弟子", "门人", "僧人", "和尚", "道士", "道人", "尼姑", "教众", "信徒",
  "香客", "客商", "酒客", "食客", "住持", "知客",
  // 其它
  "某人", "某人甲", "未知", "无名", "无名氏", "???", "？？？",
]);

import { isPersonLike } from "./semantic-names";

/**
 * 纯称号 / 职位 —— 不是名字，不进角色卡、不自动画头像（2026-12-05 用户令）。
 *
 * 用户原话：「一个什么将军，只是一个称号，那也是不能进去的，也谈不上绘制」。
 * 与职业泛称（店小二）分开：泛称在有作者简介时仍可放行，
 * 但「将军 / 公子 / 掌门」这种只是别人对他的称呼，写再多简介也还是同一个头衔。
 * 精确匹配，不挡「柳将军」「沈公子」这类带姓的真名。
 */
const TITLE_NAMES = new Set([
  "将军", "元帅", "丞相", "宰相", "皇帝", "太子", "王爷", "侯爷", "公主", "公子", "小姐",
  "夫人", "老爷", "大人", "长老", "掌门", "宗主", "教主", "帮主", "城主", "国主", "首领",
  "头目", "管事", "执事", "护法", "堂主", "坛主", "舵主", "寨主", "谷主", "岛主", "庄主",
  "家主", "族长", "师兄", "师姐", "师弟", "师妹", "师父", "师尊", "前辈", "道友", "施主",
  "陛下", "殿下", "阁下", "足下", "小丁",
]);

export function isTitleName(name: string): boolean {
  return TITLE_NAMES.has((name || "").trim());
}

/**
 * 概念词 / 应答词 —— 它们不是人，哪怕模型给它们写了「简介」。
 *
 * 2026-12-05 真机：人物名录里躺着「规矩（天道有常，但天道也管不住人心）」
 * 和「明白了（人物）」。前者是规则，后者是一句应答，都被建成了角色卡。
 * 这一类不能像「店小二」那样用 hasBrief 放行——简介写得再长，它也不是一个人。
 *
 * 只做精确匹配 + 明确的构词后缀，不做模糊猜测：宁可漏一个怪名字，
 * 也不把「沈规矩」这种真名误杀。
 */
const NON_PERSON_NAMES = new Set([
  "规矩", "规则", "法则", "天道", "大道", "道理", "因果", "命运", "天命", "气运", "灵气",
  "体系", "世界", "设定", "故事", "事件", "历史", "文化", "风俗", "地图", "势力", "阵营",
  "关系", "物品", "货币", "境界", "功法", "武学", "招式", "阵法", "丹药", "法宝", "朝廷",
  "江湖", "天下", "市场", "客栈", "酒楼", "药铺", "铁匠铺", "破庙", "城门", "山门", "后山",
  "城外", "城内", "街上", "路上", "屋里", "门外", "心中", "眼下", "此刻", "当天",
  "明白了", "明白了么", "知道了", "懂了", "好吧", "行了", "可以", "没错", "当然",
  "原来", "原来如此", "所以", "但是", "然后", "因为", "如果", "这里", "那里",
  "他们", "我们", "你们", "自己", "别人", "众人", "世人", "有人", "没人",
]);

/**
 * 这个名字是不是概念/规则/应答词（不是人，简介再长也不放行）。
 * 与「泛称」分开：泛称（店小二）在有作者简介时可以放行，概念词不行。
 */
export function isConceptName(name: string): boolean {
  const n = (name || "").trim();
  if (!n) return false;
  if (n.includes("的")) return true;
  if (/^[那这某啥谁]/.test(n)) return true;
  if (NON_PERSON_NAMES.has(n)) return true;
  // 状态短语不是人名：「死牢待斩」「许褚已认主」这类是当前处境/关系，不是称呼
  if (/已认主|待斩|待定|已死|未亡|待审|未定|已亡|已败|未成|已废/.test(n)) return true;
  // 4 字以上以「者」结尾：天命夺运者 / 逆天改命者——是概念，不是人（「使者」「行者」两字仍保留）
  if (n.length >= 4 && /者$/.test(n)) return true;
  // 概念/物品构词：XX规则 / XX法则 / XX体系 / XX之道 / XX论者 / XX阶梯 / XX符纸 …
  // 真机（2026-12-05）：天命论者、武力阶梯、生死符纸都被当成人物混进名录。
  if (/(?:规则|法则|体系|之道|大道|地图|势力|阵营|货币|境界|功法|武学|阵法|设定|历史|文化|风俗|传说|预言|禁忌|关系|论者|阶梯|符纸|丹药|秘籍|名录|榜单|图鉴|指南|手册|纪要|档案|法器|法宝)$/.test(n)) {
    return true;
  }
  // 应答/口头语构词
  return /^(?:明白了?|知道了?|懂了|好吧|行了|没错|当然|原来|所以|但是|然后|因为|如果)/.test(n);
}

/**
 * 这个名字像不像一个人。
 * 名录显示、建卡准入、建本入册三处共用同一判据——各写一份必然漂。
 */
export function looksLikePersonName(name: string): boolean {
  const n = (name || "").trim();
  if (!n || n.length > 12) return false;
  if (isTitleName(n)) return false;
  if (isConceptName(n)) return false;
  if (isGenericName(n)) return false;
  return true;
}

/** 名字合法性：空、太长、纯标点都不算名字 */
function hasValidName(name: string): boolean {
  const n = (name || "").trim();
  if (!n) return false;
  if (n.length > 20) return false;
  if (isTitleName(n)) return false; // 纯称号/职位不是名字（将军/公子/掌门）
  if (/^[^\p{Script=Han}\p{L}\p{N}]+$/u.test(n)) return false; // 纯标点/符号
  if (looksLikeDescription(n)) return false;
  // 概念词不放行；泛称（店小二）留给 shouldAdmitCard 按 hasBrief 决定
  if (isConceptName(n)) return false;
  return true;
}

/**
 * 「那个人」的描摹不算名字。
 *
 * 2026-11-28 真机（三垣江湖第 15 轮）右栏世界卡里躺着四张卡：
 * 「小字」「小的」「那小厮」「弹琵琶的姑娘」。前两个是补扫把「一行小字」「小的去办」
 * 当成了称呼，后两个是模型把它们当 NE| 名字报上来。
 * 判据不靠枚举，靠结构——名字里不会出现这些：
 *   ① 指示词开头（那/这/某/一个…）：那是在指人，不是在叫名；
 *   ② 含「的」：中文人名没有「的」，有「的」就是「什么样的谁」；
 *   ③ 纯方位+的人（门外的小子）已被 ② 覆盖。
 * 泛称（店小二/老汉）仍由 GENERIC_NAMES 管，两套分工不重叠。
 */
function looksLikeDescription(n: string): boolean {
  if (/^[那这某啥谁]\S/.test(n)) return true;
  if (n.includes("的")) return true;
  if (/^(一个|几个|两个|三个|两个半|半个)/.test(n)) return true;
  return false;
}

/**
 * 是不是职业/身份泛称（店小二这一类无名者）。
 * UI 用它决定点开名字热点时给不给完整人物卡——不立卡 ≠ 不许互动，
 * 泛称占位卡上仍然可以自由输入对他做什么。
 */
export function isGenericName(name: string): boolean {
  return GENERIC_NAMES.has((name || "").trim());
}

/**
 * 该不该给这个人建卡。
 *
 * @param name 出现的名字（实体名/候选名）
 * @param opts.isPlayer      主角永远有卡（这是玩家自己）
 * @param opts.alreadySaved  已建档的永远保留（准入只挡新的，不倒删旧的——
 *                           昨天还是路人、今天被剧情给了名字，已建的卡不是错误）
 * @param opts.hasBrief      有正经简介（项目角色卡/前传快照带来的）——
 *                           作者认真写过的东西不算路人，哪怕名字起得随意
 */
export function shouldAdmitCard(
  name: string,
  opts?: { isPlayer?: boolean; alreadySaved?: boolean; hasBrief?: boolean }
): boolean {
  const o = opts || {};
  if (o.isPlayer) return true;
  if (o.alreadySaved) return true;
  if (!hasValidName(name)) return false;
  const n = name.trim();
  /**
   * 「老/小/阿 + 一个字」：第二字得像个人名（姓氏或小名用字）才认。
   *
   * 2026-11-28 真机：这张表以外的路（`ensureSagaCards` 的自动补卡）把
   * 「小字」「小的」「那小厮」又建回来了三次——清一次长一次。
   * 所以判据收进准入，一条规则管所有入口（补扫 / 模型 NE| / 引擎兜底）。
   * 与 `semantic-names` 共用同一张字表（`isPersonLike`），不各写一份。
   *
   * 和 GENERIC_NAMES 同级、同样允许 `hasBrief` 放行：作者真给「老者」写过简介，
   * 那就不是随手一个泛称，是人。
   */
  if (/^[老小阿].$/.test(n) && !isPersonLike(n[1])) return !!o.hasBrief;
  if (GENERIC_NAMES.has(n)) return !!o.hasBrief; // 泛称但有作者简介 → 作者钦定的重要角色，放行
  return true;
}
/** 一次准入判定的人话解释（名录里「为什么没有他」的悬浮提示） */
export function admissionReason(
  name: string,
  opts?: { isPlayer?: boolean; alreadySaved?: boolean; hasBrief?: boolean }
): string {
  const o = opts || {};
  if (o.isPlayer) return "这是你自己";
  if (o.alreadySaved) return "已有档案";
  if (!hasValidName(name)) {
    return "连个正经名字都没有";
  }
  const nm = (name || "").trim();
  if (/^[老小阿].$/.test(nm) && !isPersonLike(nm[1])) {
    return o.hasBrief ? "作者写过简介的角色" : "「老/小/阿 + 一个字」不是称呼（小字 / 小数这一类）";
  }
  if (GENERIC_NAMES.has(name.trim())) {
    return o.hasBrief ? "作者钦定的角色" : "无名之辈（店小二这一类），不立卡";
  }
  return "有名字的人";
}

/**
 * 名录排序：在场（活着）在前，退场死亡垫后。
 *
 * 为什么死亡垫后但不删（用户口径）：死人也可以打开角色卡——
 * 排序表达的是「你眼下该关心谁」，不是「谁还存在」。
 * 同组内保持原有顺序（不按拼音/笔画重排——名录的稳定性本身就是信息，
 * 上一眼在第三位的人这一眼还在第三位，找人才不会累）。
 */
export function sortRoster<T extends { name: string } & Partial<MortalSheet>>(
  entries: T[]
): T[] {
  const alive: T[] = [];
  const dead: T[] = [];
  for (const e of entries || []) {
    if (e?.dead) dead.push(e);
    else alive.push(e);
  }
  return [...alive, ...dead];
}

/**
 * 标记死亡。幂等：已标记的不覆盖原回合（第一次死在第几回合就永远是第几回合）。
 */
export function markDead<T extends MortalSheet>(sheet: T | undefined, round: number): T & MortalSheet {
  const prev = sheet || ({} as T);
  if (prev.dead) return { ...prev, dead: true, exitRound: prev.exitRound ?? round };
  return { ...prev, dead: true, exitRound: round };
}

/** 卡面上的退场印章文案 */
export function deadSeal(sheet: MortalSheet | undefined | null): string | null {
  if (!sheet?.dead) return null;
  return typeof sheet.exitRound === "number" ? `殁 · 第${sheet.exitRound}回合` : "殁";
}
