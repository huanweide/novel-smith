/**
 * 时间锚点（time anchor）—— 相对时间必须挂在具体事件上，不能光秃秃地飘着。
 *
 * 来源：mem0 v3（69,991★）`prompts.py:526-535`：
 * 「Observation Date 是唯一时间基准，相对时间必须落成绝对时间」。
 * 我们读它时判断「小说里没有观测日期，换算不成立」——这个判断只对了一半：
 * **换算**确实不成立（中文小说没有连续历法），但**锚定**成立且必要。
 *
 * 真机问题（世界卡 content）：
 *   「三年前灰江发大水，沈砚独自撑住半座桥」——读者能定位。
 *   「三年前的一场变故让他不再打铁」——三年的**起点**是什么？后面所有时序都悬空。
 * 这类句子进了世界卡，模型续写时会把它当成「当下的三年前」，每写一章往后漂一年。
 *
 * 所以这一层只做两件事，不做「自动换算成日期」（那是假的）：
 *   ① 检测：抓出相对时间表达，判它同句有没有参照事件；
 *   ② 提示：把「相对时间必须带参照事件」写进抽取提示词，从源头不产生漂浮句。
 *
 * 判据为什么按「同句」而不是「同段」：中文里相对时间的作用域就是句子
 * （「三日后，司吏带人走了」——锚是这一句的动作；隔两句的描写不算它的锚）。
 */

/** 相对时间表达。近指（次日/当夜/第二天）不在此列——它们的语境必然在当场，不会漂 */
const RELATIVE_TIME_RE =
  /(?:[一二三四五六七八九十百千数几两半\d]+|多|数)(?:年|个月|月|天|日|夜|载|旬|个月|个时辰|刻)(?:前|以前|之前|后|之后|以后|以内|之内)|多年(?:前|以后|之后)|许久(?:前|以后|之后)|半月(?:前|后)|半晌之后/g;

/**
 * 参照事件的两种形态：
 *   ① 事件词（「大水」「灭门」「封炉」）——相对时间最常挂在这类事上；
 *   ② 引号/书名号里的专名（「《灰江志》」「“黑铁令”」）——具名事件或物件。
 * 动作动词表借 `evidence.ts` 的口径：只收「能推动事情」的，不收「是/有/来/去」
 * （那些 8 字内几乎必中，等于放弃判据）。
 */
const EVENT_WORD_RE =
  /大水|灭门|封炉|登基|战死|身亡|收尸|成婚|拜师|决裂|离开|回到|醒来|降生|出生|迁|废|立|夺|烧|杀|救|嫁|娶|上任|破产|坍塌|崩溃|入学|毕业|开庭|判决|辞职|调职|失踪|归来|封印|开战|议和|和亲|背叛|揭露|突破|陨落|退隐|改嫁|分家|夺位|继位|落成|建成|倒闭|停办|改制/g;

const QUOTED_RE = /[《【「『][^》】」』]{1,20}[》】」』]|["“”][^"“”]{2,12}["“”]/;

const ACTION_RE =
  /说道|问|答|走|跑|来|去|站|坐|倒|按|递|拿|抬|转|看|望|盯|放|丢|烧|砸|砍|救|撑|抱|握|推开|关|开|封|贴|揭|翻|拆|点|熄|跪下|立誓|离开|回来|去世|死|生|娶|嫁|哭|笑|叹|喝|吃|睡|醒/g;

export interface TimeMention {
  /** 相对时间短语本身：「三年前」 */
  phrase: string;
  /** 它所在的句子（裁到 40 字，给人看） */
  sentence: string;
  /** 同句有没有参照事件 */
  anchored: boolean;
  /** 依据：命中了什么 / 为什么算漂浮 */
  why: string;
}

function sentencesOf(text: string): string[] {
  return String(text ?? "")
    .split(/(?<=[。！？…；\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 抓出全部相对时间表达并判锚定 */
export function findRelativeTimes(text: string): TimeMention[] {
  const out: TimeMention[] = [];
  for (const sent of sentencesOf(text)) {
    const re = new RegExp(RELATIVE_TIME_RE.source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sent)) !== null) {
      const phrase = m[0];
      // 锚定判据：同一句里，除了时间短语本身，还能找到事件词 / 引号专名 / 动作
      const rest = sent.replace(phrase, "");
      const ev = rest.match(EVENT_WORD_RE);
      const quoted = rest.match(QUOTED_RE);
      const action = rest.match(ACTION_RE);
      const anchored = Boolean(ev || quoted || action);
      const why = ev
        ? `挂在事件「${ev[0]}」上`
        : quoted
          ? `挂着具名专名${quoted[0]}`
          : action
            ? `同句有动作「${action[0]}」`
            : "同句只有时间，没说这几年/几天里发生了什么";
      out.push({ phrase, sentence: sent.length > 40 ? `${sent.slice(0, 40)}…` : sent, anchored, why });
    }
  }
  return out;
}

/** 只返回漂浮的（没锚的）——落库前统计用 */
export function unanchoredTimes(text: string): TimeMention[] {
  return findRelativeTimes(text).filter((t) => !t.anchored);
}

/**
 * 给抽取提示词的一行铁律。
 * 为什么不写「把相对时间换算成绝对时间」：中文小说根本没有连续历法可换算，
 * 强行折算只会造出「第 1349 年」这种原文没有的假日期。写参照事件才是真锚。
 */
export const TIME_ANCHOR_RULE =
  `【时间锚点】写相对时间（三年前 / 半月后 / 数日后）必须在同一句里交代参照事件：\n` +
  `「三年前灰江发大水，沈砚独自撑住半座桥」可以；「三年前的一场变故让他不再打铁」不行——\n` +
  `三年的起点是什么？换本书换个读者都定位不了。近指（当日 / 次日 / 当夜）不必交代。`;
