/**
 * 接地回核（grounding）—— 抽取之后，把每条设定对回原文，抓「编出来的东西」。
 *
 * 【分工，别做成两套】
 *   · 名字级二元硬闸：`core/babylore/fill.ts isNameGrounded` —— 填充落库前判
 *     「这个名字有没有逐字出现在本章原文/权威名录」，不做模糊匹配。
 *   · 内容级三档：本模块 —— 导入解析后判「这段描述在全文里有没有依据」。
 *   两者是同一条判据的两种粒度（名字能否出现 / 描述是否成立），不是重复实现；
 *   名字级那层在 core 里，core 不能反向依赖 lib，故不做代码复用。
 *
 * 来源：google/langextract `resolver.py:359-432`（39,454★）。
 * 它是我们读过的四个高星项目里唯一把「接地」做成硬约束的：
 *   ① 抽取结果必须对回原文的 token 区间，不是「看起来像」就算；
 *   ② 精确对齐失败走 LCS 容错，阈值 `fuzzy_alignment_threshold=0.75`
 *     （抽取里至少 75% 的 token 要在原文对上）；
 *   ③ 另有 `fuzzy_alignment_min_density` 限「匹配 token 数 / 源跨度」——
 *     防一句短话散落在一大段里被判命中。
 *
 * 我们原来的链路只有「**先**取证据再喂模型」一道闸；模型照样会在证据之外
 * 补一句「这个组织以铁砧巷为中心，与镇水司分庭抗礼」——证据里只有两个名字，
 * 关系是它自己编的。这道闸补的就是后半段。
 *
 * 为什么不用 LLM 核：一次导入已经花了十几次调用，核验再翻一倍不值；
 * 而「这条设定里的专名在不在原文」是纯字符串问题，本地 O(字数) 就够。
 *
 * 判据分三档（不是二元）：
 *   grounded   专名对得上、内容大段能在原文找到 → 落库
 *   weak       专名对得上，但内容是归纳/改写（原文没有这句）→ 落库但降权（作者窗可见）
 *   fabricated 标题或引号里的专名在原文根本不存在 → 不落库，报给人看
 *
 * 为什么不一刀切丢 weak：模型把「散落三段的描写」归并成一句是**该做的事**，
 * 全丢会把好条目一起丢掉（真机里世界卡本来就少）。fabricated 才是毒。
 */

/** 中文虚词二字组——它们在任何文本里都高频，算进覆盖率会把「编的话」抬成「有依据」 */
const STOP_BIGRAMS = new Set([
  "的了", "了的", "是一", "一个", "这个", "那个", "这些", "那些", "他们", "她们", "我们", "你们",
  "什么", "不是", "就是", "以及", "因为", "所以", "可以", "没有", "已经", "还是", "但是", "而且",
  "如果", "虽然", "然后", "这样", "那样", "自己", "之间", "之后", "之前", "一样", "一种", "一直",
  "的人", "的时候", "是一", "在这", "在于", "对于", "关于", "通过", "进行", "成为", "作为",
  "他的", "她的", "它的", "有着", "还有", "也是", "都是", "并不", "不能", "不会", "能够",
]);

/** 去掉标点与空白，只留可用于比对的字 */
function clean(s: string): string {
  return String(s ?? "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。！？；：、""''‘’“”（）《》〈〉【】〔〕…—－·,.!?;:"'()\[\]{}<>\/\\|~`@#$%^&*+=_\-]/g, "");
}

/**
 * 切比对单元：中文按相邻二字（bigram），ASCII 按整词。
 * 不用单字——单字在任何中文文本里都命中，等于放弃判据（同 `isNameAsSubject` 里
 * 刻意不放「是/有/来/去」的理由）。
 */
export function tokensOf(s: string): string[] {
  const out: string[] = [];
  const ascii = /[A-Za-z0-9]{2,}/g;
  let rest = clean(s);
  const words: string[] = [];
  rest = rest.replace(ascii, (w) => {
    words.push(w.toLowerCase());
    return "\u0000";
  });
  // 中文段：逐字滚 2 字窗口
  for (const seg of rest.split("\u0000")) {
    for (let i = 0; i + 2 <= seg.length; i += 1) out.push(seg.slice(i, i + 2));
  }
  return [...out, ...words];
}

export interface GroundIndex {
  /** 原文里出现过的全部二字组 / 英文词 */
  grams: Set<string>;
  /** 去标点后的原文，用于专名子串查询 */
  compact: string;
  /** 去标点后长度（给人看的规模信息） */
  size: number;
}

export function buildGroundIndex(source: string): GroundIndex {
  const compact = clean(source);
  return { grams: new Set(tokensOf(source)), compact, size: compact.length };
}

export interface GroundResult {
  /** 覆盖全部二字组的比例（含虚词，只作参考） */
  coverage: number;
  /** 去掉虚词二字组后的覆盖率——判定用这个 */
  informative: number;
  /** 最长连续命中链折算的原文连续字数（bigram 步进 1 → 链长 + 1） */
  longest: number;
  /** 没对上的高信息片段，最多 4 个，给人看「哪句是编的」 */
  missing: string[];
}

/** 抽取文本对回原文。阈值取 langextract 的 0.75 一档，密度下限另设。 */
export function groundClaim(claim: string, idx: GroundIndex): GroundResult {
  const toks = tokensOf(claim);
  if (toks.length === 0) return { coverage: 0, informative: 0, longest: 0, missing: [] };

  let hits = 0;
  let infHits = 0;
  let infTotal = 0;
  let run = 0;
  let bestRun = 0;
  const missed: string[] = [];

  for (const t of toks) {
    const hit = idx.grams.has(t);
    if (hit) hits += 1;
    const stop = t.length === 2 && STOP_BIGRAMS.has(t);
    if (!stop) {
      infTotal += 1;
      if (hit) infHits += 1;
    }
    if (hit) {
      run += 1;
      if (run > bestRun) bestRun = run;
    } else {
      // 只记长度 ≥3 的未命中片段里最有信息量的那几个（2 字组太碎，报给人看没意义）
      if (!stop && t.length >= 2 && missed.length < 4 && /[\u4e00-\u9fa5]/.test(t)) missed.push(t);
      run = 0;
    }
  }

  return {
    coverage: Math.round((hits / toks.length) * 100) / 100,
    informative: infTotal === 0 ? 0 : Math.round((infHits / infTotal) * 100) / 100,
    longest: bestRun === 0 ? 0 : bestRun + 1,
    missing: missed,
  };
}

/** 书名号 / 引号里的专名——模型编设定时最爱在这里塞一个原文没有的名字 */
export function quotedNames(text: string): string[] {
  const out: string[] = [];
  const re = /[《【「『]([^》】」』]{1,20})[》】」』]|["“”'']([^"“”'']{2,12})["“”'']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const v = (m[1] ?? m[2] ?? "").trim();
    if (v) out.push(v);
  }
  return out;
}

export type GroundVerdict = "grounded" | "weak" | "fabricated";

export interface GroundableEntry {
  title: string;
  keys?: string[];
  content: string;
}

export interface EntryGrounding {
  verdict: GroundVerdict;
  /** 标题是否在原文出现（专名硬闸） */
  titleHit: boolean;
  /** 有几个 keys 在原文出现 */
  keyHits: number;
  claim: GroundResult;
  /** 给人看的一句话理由 */
  why: string;
}

/** 判据阈值：与 langextract 的 0.75 同档，中文二字组下略放宽（改写是常态） */
export const GROUND_INFORMATIVE_FLOOR = 0.45;
/**
 * 弱依据下限。**误杀比漏放更贵**——导入即解析只有一次机会，判错一条用户就永久少一条；
 * 而模型「跨段归纳」是它该做的事（散在三段的描写并成一句），覆盖率天然低于照抄。
 * 真机探针（scripts/probe-grounding.ts）：真条目 48–89%，编造条目 11–13%，
 * 两群之间空隙很大，下限压在 0.2 足够挡住编造，又不碰归纳。
 */
export const WEAK_INFORMATIVE_FLOOR = 0.2;
export const GROUND_MIN_RUN = 6;

/**
 * 单条判定。
 * 标题是硬闸：设定名在原文里根本不出现，说明模型把它读错了或者编了——
 * 而设定名是后续注入的触发键，编的名字等于埋一个永远不触发的死条目。
 * 例外：标题含分隔符时取主名再试（「铁砧巷·漕运码头」这类写法）。
 */
export function judgeEntry(entry: GroundableEntry, idx: GroundIndex): EntryGrounding {
  const titleRaw = clean(entry.title);
  const loose = titleRaw.split(/[·、·—\-－]/)[0] ?? titleRaw;
  const titleHit = Boolean(titleRaw) && (idx.compact.includes(titleRaw) || (loose.length >= 2 && idx.compact.includes(loose)));

  const keys = (entry.keys ?? []).map(clean).filter((k) => k.length >= 2);
  const keyHits = keys.filter((k) => idx.compact.includes(k)).length;

  // 引号里的专名逐个回核：一个都不在，直接判编造（比覆盖率更快更硬）
  const quotes = quotedNames(entry.content).map(clean).filter((q) => q.length >= 2);
  const badQuotes = quotes.filter((q) => !idx.compact.includes(q));

  const claim = groundClaim(entry.content, idx);

  if (!titleHit) {
    return { verdict: "fabricated", titleHit, keyHits, claim, why: `设定名「${entry.title}」在原文里找不到` };
  }
  if (badQuotes.length >= 2) {
    return { verdict: "fabricated", titleHit, keyHits, claim, why: `内容里的专名「${badQuotes.slice(0, 2).join("」「")}」原文没有` };
  }
  if (claim.informative >= GROUND_INFORMATIVE_FLOOR && claim.longest >= GROUND_MIN_RUN) {
    return { verdict: "grounded", titleHit, keyHits, claim, why: "内容能在原文对上" };
  }
  if (claim.informative >= WEAK_INFORMATIVE_FLOOR) {
    return { verdict: "weak", titleHit, keyHits, claim, why: `内容是归纳改写（原文覆盖 ${Math.round(claim.informative * 100)}%）` };
  }
  return { verdict: "fabricated", titleHit, keyHits, claim, why: `内容在原文里几乎没有依据（覆盖 ${Math.round(claim.informative * 100)}%）` };
}

export interface GroundReport<T> {
  kept: T[];
  weak: T[];
  dropped: { entry: T; why: string }[];
  /** keys 全不在原文的条目：不是丢掉，是把 key 换成标题（否则注入永不触发） */
  keyFixed: number;
}

/**
 * 批量核。返回 kept（grounded）/ weak / dropped（fabricated）三堆，
 * 顺手修「keys 全是编的」——这类条目内容可能没问题，但触发词编了等于死条目。
 */
export function groundEntries<T extends GroundableEntry>(entries: T[], idx: GroundIndex): GroundReport<T> {
  const kept: T[] = [];
  const weak: T[] = [];
  const dropped: { entry: T; why: string }[] = [];
  let keyFixed = 0;

  for (const entry of entries) {
    const g = judgeEntry(entry, idx);
    if (g.verdict === "fabricated") {
      dropped.push({ entry, why: g.why });
      continue;
    }
    let fixed = entry;
    const keys = (entry.keys ?? []).map(clean).filter((k) => k.length >= 2);
    if (keys.length > 0 && g.keyHits === 0) {
      fixed = { ...entry, keys: [entry.title] };
      keyFixed += 1;
    }
    if (g.verdict === "weak") weak.push(fixed);
    else kept.push(fixed);
  }
  return { kept, weak, dropped, keyFixed };
}
