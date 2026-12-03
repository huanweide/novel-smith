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
 *   weak       专名对得上，但内容是归纳/改写（原文没有这句）→ 交给 AI 带着诊断做减法
 *   fabricated 标题或引号里的专名在原文根本不存在 → 不落库，报给人看
 *
 * 为什么不一刀切丢 weak：模型把「散落三段的描写」归并成一句是**该做的事**，
 * 全丢会把好条目一起丢掉（真机里世界卡本来就少）。但 weak 也不能只标记：
 * 没有人工审稿人，标了没人看，落库就会进读者眼前。所以 weak 的终态是
 * 「AI 自审收窄 → 仍无依据才剔除」，不是「留给作者处理」。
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

/* ───────────────────── 弱依据的自审收窄（AI 改 AI，不交给人） ───────────────────── */

/**
 * 产品前提（2026-12-03 用户明确）：**没有人工审核，用户只当读者，不当审稿人**。
 * 所以「弱依据标记出来给作者窗看」这条路是死的——读者不会去作者窗，标了等于没标，
 * weak 落库就是直接进读者眼前。
 *
 * 唯一站得住的做法：**让 AI 自己把这条改窄**。
 * 判据已经知道它哪儿站不住（覆盖率、最长连续命中、缺哪段），把这份诊断连同原文
 * 证据一起给它，要求只写原文能撑住的部分：删掉原文没有的关系/数字/因果/评价，
 * 保留原文确实写了的名字/动作/状态。
 *
 * 这不是「重试」，重试是同一个问题再问一遍；这是**带着诊断做减法**，方向相反。
 * 成本：一次调用处理全部弱条目（批量），与书大小无关。
 */
export function buildShrinkPrompt(opts: {
  weak: { title: string; content: string; why: string }[];
  evidence: string;
  /** 该书的类别白名单等业务补充 */
  extra?: string;
}): string {
  const list = opts.weak
    .map((w, i) => `${i + 1}. 标题「${w.title}」\n   现内容：${w.content}\n   问题：${w.why}`)
    .join("\n");
  return (
    `以下 ${opts.weak.length} 条设定在原文里只有部分依据（每条后面写了它哪里站不住）。\n` +
    `请把每条改写成**原文能支撑的版本**，做减法：\n` +
    `1) 删掉原文没有的：人物关系、具体数字、因果推断、评价性形容；\n` +
    `2) 保留原文确实写了的：名字、动作、状态、地点、物件；\n` +
    `3) 每条 40–120 字，宁可短；\n` +
    `4) 标题一个字都不许改（它是触发键），不要新增条目，不要删条目，不要合并条目；\n` +
    `5) 实在改不动就原样返回，**不要为了写得好看而补原文没有的内容**；\n` +
    `6) content 里不要写「原文没有提到…」「没有其他关于…的记载」这类交代——\n` +
    `   你只写写出来的东西，缺的部分直接不提。这套话会跟着内容进正文，读者会看到。\n` +
    (opts.extra ? `\n${opts.extra}\n` : "") +
    `\n【待收窄】\n${list}\n\n【原文证据】\n${opts.evidence}\n\n` +
    `输出 {"entries":[{"title":"原样的标题","content":"收窄后的内容"}]}`
  );
}

/**
 * 元话语清洗 —— 把模型写在 content 里的「说明书」剥掉。
 *
 * 真机（2026-12-03 probe-shrink）：收窄之后它交回来的是
 * 「镇水司的人每月初一在铁砧巷口设卡收税。**没有其他关于衙门规模、掌印官或水勇的记载。**」
 * 前半句是对的，后半句是汇报——这种句子会跟着 content 进提示词、进读者眼前。
 *
 * 靠提示词说「别写元话语」不可靠（它已经知道不要编，还是会交代自己没编）。
 * 这里做确定性剥离：按句切，丢掉「交代缺什么」的句子，剩下的才是正文。
 *
 * 判据必须精确到「元话语」这一形态，不能见「没有」就删——
 * 「赵屠没有接话」「沈砚没有抬头」是正文，删了就是毁内容。
 */
const META_TALK_PATTERNS = [
  // 句首的无主汇报：「没有其他关于…的记载」。必须带「其他/更多/任何」或「关于」，
  // 否则会把「县志没有记载这场大水」「沈砚没有交代」误判成元话语删掉。
  /^(?:除此之外|另外|此外)?\s*(?:没有|未见|无)(?:其他|更多|任何)(?:关于|有关)?[^。！？]{0,40}(?:记载|记录|描述|说明|交代)/,
  /^(?:除此之外|另外|此外)?\s*(?:没有|未见|无)(?:关于|有关)[^。！？]{0,40}(?:记载|记录|描述|说明|交代)/,
  /^(?:原文|片段|上述文本|所给文本|文中)(?:里|中)?(?:并|也)?(?:未|没有|只)[^。！？]{0,24}/,
  // 「无从得知 / 不得而知」只有独立成句（或接在「其余」后）才是模型汇报；
  // 「沈砚无从得知真相」是正文，不能删。
  /^(?:其余|其他|除此之外|另外)?\s*(?:无从|无法)(?:得知|考证|确认)/,
  /^(?:其余|其他|除此之外|另外)?\s*不得而知/,
  /^(?:此处|本条|这条|本轮)(?:没有|无)更多/,
];

export function stripMetaTalk(content: string): string {
  const sentences = String(content ?? "")
    .split(/(?<=[。！？…；])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences
    .filter((s) => !META_TALK_PATTERNS.some((re) => re.test(s)))
    .join("")
    .trim();
}

/**
 * 把收窄结果并回去。三条硬规矩（都是防模型借「重写」之名扩写）：
 *   ① 只认已有标题，**不许新增条目**——这是收窄，不是又一轮抽取；
 *   ② 新内容不得超过原长 1.2 倍——超了说明它在补原文没有的东西，拒收；
 *   ③ 短于 20 字不收——收窄不是删空，删空等于把这条取消，那该走剔除。
 * 另外先过一遍元话语清洗，剥完与原句相同的算「没改」（unchanged），不计入改过。
 */
export function mergeShrunk<T extends { title: string; content: string }>(
  base: T[],
  patches: { title: string; content: string }[],
): { merged: T[]; rewritten: number; shrunk: number; rejected: number; unchanged: number } {
  const byTitle = new Map<string, number>();
  base.forEach((e, i) => byTitle.set(clean(e.title), i));

  const merged = [...base];
  let rewritten = 0;
  let shrunk = 0;
  let rejected = 0;
  let unchanged = 0;

  for (const p of patches) {
    const idx = byTitle.get(clean(p.title));
    if (idx === undefined) {
      rejected += 1; // 新增条目：不是这一轮该做的事
      continue;
    }
    const content = stripMetaTalk(String(p.content ?? "").trim());
    const cur = merged[idx]!;
    if (content.length < 20) {
      rejected += 1;
      continue;
    }
    if (content.length > cur.content.length * 1.2) {
      rejected += 1;
      continue;
    }
    if (content === cur.content.trim()) {
      unchanged += 1; // 原样返回：模型说改不动，不算改过
      continue;
    }
    merged[idx] = { ...cur, content };
    rewritten += 1;
    if (content.length < cur.content.length) shrunk += 1;
  }

  return { merged, rewritten, shrunk, rejected, unchanged };
}
