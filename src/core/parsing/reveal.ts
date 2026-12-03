/**
 * 时序揭示判据（2026-12-03）——同人开局信息差的唯一来源。
 *
 * 问题：统一解析拿到的是**整本书**的角色/世界卡/故事线，但开局的角色只该知道
 * 当时已发生、已存在的事。「克莱恩开局就序列化为诡秘之主」「塔罗会还没成立
 * 却已经在场」「奥黛丽此时还在贝克兰德」都是把终局信息当开局常识。
 *
 * 设计：
 *  - 三字段 knownAtStart / firstChapter / isSpoiler 由 LLM 判定，规则层兜底复核；
 *  - 不新增数据库列——标记走 keys[] + content 前缀，写库链与作者窗都不用改 schema；
 *  - 正文注入分两道：开局那一轮严格只放「开局可知」，之后按**触到才放行**渐进解锁；
 *  - 标记只给作者窗看，注入提示词前必须 stripRevealTag 剥掉（否则模型会读到
 *    「开局不知」四个字，与它此刻正要写的场景自相矛盾）。
 *
 * 铁律：宁可把后期设定标成「不知」，也不要让开局角色提前知道。
 * 判定错了只是少一条信息，漏判一次就是剧情穿帮。
 */

export type RevealStage = "opening" | "later" | "endgame";

export interface RevealInfo {
  /** 开局是否已知（角色/读者视角） */
  knownAtStart: boolean;
  /** 首次出现章节，1 起；未知给 null */
  firstChapter: number | null;
  /** 终局形态 / 反转 / 结局才揭晓的设定 */
  isSpoiler: boolean;
  stage: RevealStage;
}

export const OPENING_MARK = "开局可知";
export const LATER_MARK = "后期揭示";
export const SPOILER_MARK = "原作剧透";

const LATER_TAG = "[后期揭示·开局不知]";
const SPOILER_TAG = "[原作剧透·终局形态]";
const OPENING_TAG = "[开局可知]";

/**
 * 终局词表：命中即不可能是对局开局已知的事实。
 * 注意「诡秘之主」是书名，单独出现不算；要带「成为/身份/容纳」这类动作才算。
 */
const ENDGAME_RE =
  /序列\s*0|真神|旧日|天使之王|唯一性|成神|容纳.*唯一性|成为.{0,6}诡秘之主|诡秘之主.*的身份|复活|陨落之后|完结|大结局|最终战|宿命之环|第二部|苏醒之后|结局时|第一部结局/;

/** 明确的「后面才登场」提示词——百科简介里常见 */
const LATER_HINT_RE = /后续|后来|之后才|后期|最终|结局|第二部|续作|开局时.*不在|尚未.*(?:相遇|出场|碰面|见面|登场|相识)|不在.{0,8}开场/;

/** 过去时间表达：只用来救「往事被误判成后期」这一种，判定见 normalizeReveal 里的兜底 */
const PAST_ONLY_RE = /(?:[一二三四五六七八九十百千数几两\d]+|多|数)(?:年|载|个月|月|天|日)(?:前|以前|之前)/;

/**
 * 隐藏往事：即使发生在过去，也不等于开局时的人都知道。
 * 「三年前的真相 / 真凶 / 隐情」往往正是后期才揭开的东西，不能被 PAST_ONLY_RE 救回。
 */
const HIDDEN_PAST_RE = /真相|真凶|内情|隐情|秘密|谜底|幕后|实情|后来才知道|多年后才|直到.{0,12}才/;

function toBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (/^(true|yes|1|是|对|已知|可以)$/.test(s)) return true;
    if (/^(false|no|0|否|不是|不知|后期)$/.test(s)) return false;
  }
  return fallback;
}

function toChapter(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim().replace(/[^\d]/g, "")) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

/** 首现章号落在全书前多少比例内，算开局；短样本放宽到前一半 */
function openingChapterLimit(total: number): number | null {
  if (total <= 0) return null;
  return Math.max(1, Math.ceil(total * (total <= 6 ? 0.5 : 0.2)));
}

/**
 * 归一 LLM 输出 + 规则复核。opts.text 是这条设定的正文（用于终局词兜底），
 * opts.totalChapters 用于「前 20% 算开局」的章号判据。
 */
export function normalizeReveal(
  raw: unknown,
  opts: { text?: string; totalChapters?: number; /** 角色卡用：终局词写的是他的后期形态，不代表人本身是剧透 */ ignoreEndgame?: boolean } = {},
): RevealInfo {
  const box = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const text = opts.text ?? "";
  const total = opts.totalChapters && opts.totalChapters > 0 ? opts.totalChapters : 0;
  const firstChapter = toChapter(
    box.firstChapter ?? box.firstAppearChapter ?? box["首次出现章节"] ?? box.chapter ?? box.appearAt,
  );
  const openingLimit = openingChapterLimit(total);
  let knownAtStart = toBool(
    box.knownAtStart ?? box.knownAtOpening ?? box["开局已知"] ?? box.isOpeningKnown,
    // 模型没说时：长篇前 20% 算开局；短样本（≤6 段）放宽到前一半，
    // 否则百科节选里「角色介绍」被切成第 2 段，廷根的初始队友全被误判后期。
    openingLimit === null || firstChapter === null ? true : firstChapter <= openingLimit,
  );
  let isSpoiler = toBool(box.isSpoiler ?? box.spoiler ?? box["剧透"] ?? box.isEndgame, false);

  // 规则层复核：终局词命中，模型说「开局已知」也不信。
  if (!opts.ignoreEndgame && ENDGAME_RE.test(text)) {
    isSpoiler = true;
    knownAtStart = false;
  }
  // 明显的「后续/后期才」提示，同样不许当开局常识。
  if (LATER_HINT_RE.test(text) && !/^(?:[A-Za-z]|\d)/.test(text.slice(0, 2))) knownAtStart = false;

  /**
   * 兜底（2026-12-03 真机）：模型把「三年前发过大水」这种**过去且众所周知**的往事
   * 误判成「后期才可知」。时间锚点提示词要求写参照事件之后，这类句子变多，
   * 结果主角脚下那条江被挡在开局之外（真机：灰江从「开局可知」掉成「后期揭示」）。
   *
   * 判据保守到只救这一种：自称不是剧透 + 正文没有「后来/结局」措辞 + 不是隐藏真相
   * + 没有明确的后段首现章号 + 正文含过去时间表达（X 年前/以前）。
   * 宁可多带一条真设定，也别把开局场景里的东西藏起来——藏了读者就看不见。
   */
  if (
    !knownAtStart &&
    !isSpoiler &&
    PAST_ONLY_RE.test(text) &&
    !LATER_HINT_RE.test(text) &&
    !HIDDEN_PAST_RE.test(text) &&
    // 明确的首现章号是更强证据：第 12 章才出现的东西，不能因句子里有「三年前」就拉回开局。
    !(firstChapter !== null && openingLimit !== null && firstChapter > openingLimit)
  ) {
    knownAtStart = true;
  }

  const stage: RevealStage = isSpoiler ? "endgame" : knownAtStart ? "opening" : "later";
  return { knownAtStart, firstChapter, isSpoiler, stage };
}

/** 开局场景的默认值：无标注一律当作开局可知，避免老数据全被挡掉 */
export const OPENING_REVEAL: RevealInfo = { knownAtStart: true, firstChapter: null, isSpoiler: false, stage: "opening" };

/** 给 AdoptedItem.keys 追加的标记；开局卡带正向标记，后期卡带负向标记 */
export function revealKeys(info: RevealInfo): string[] {
  if (info.stage === "endgame") return [SPOILER_MARK, LATER_MARK];
  if (info.stage === "later") return [LATER_MARK];
  return [OPENING_MARK];
}

/** 内容前缀——幂等，重复调用不会叠出两层标记 */
export function decorateContent(content: string, info: RevealInfo): string {
  const body = String(content ?? "").trim();
  const tag = info.stage === "endgame" ? SPOILER_TAG : info.stage === "later" ? LATER_TAG : OPENING_TAG;
  const otherTags = [LATER_TAG, SPOILER_TAG, OPENING_TAG].filter((t) => t !== tag);
  let clean = body;
  for (const t of otherTags) clean = clean.replace(new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`), "");
  if (clean.startsWith(tag)) return clean;
  return `${tag}${clean}`;
}

/** keys / content / 结构字段三处任一处带标记，都算「后期才知道」 */
export function isOpeningKnown(
  source: { keys?: unknown; content?: unknown; reveal?: RevealInfo } | string[] | string,
  explicit?: RevealInfo,
): boolean {
  if (explicit) return explicit.knownAtStart;
  if (typeof source === "string") return !source.includes(LATER_TAG) && !source.includes(SPOILER_TAG);
  const keys = Array.isArray(source) ? source : Array.isArray(source.keys) ? (source.keys as string[]) : [];
  if (keys.includes(SPOILER_MARK) || keys.includes(LATER_MARK)) return false;
  const box = typeof source === "string" || Array.isArray(source) ? null : source;
  const content = box && typeof box.content === "string" ? box.content : "";
  if (content.includes(LATER_TAG) || content.includes(SPOILER_TAG)) return false;
  if (box?.reveal) return box.reveal.knownAtStart;
  return true;
}

/**
 * 渐进解锁（2026-12-03，借 SillyTavern 的 delayed effects 改写）。
 *
 * 上一版是二值闸门：后期卡永远不进正文。真跑起来才发现这是「封存」不是「渐进」——
 * 玩家第一章走进塔罗会据点，卡还是被挡着，于是模型只能编。
 *
 * SillyTavern 用「消息数」当时间（delay/sticky/cooldown）。我们不能照搬：
 * L1 已定「时间由叙事决定，一跳五百年是常态」。所以把「第 N 条消息」换成
 * 「玩家在正文/处境里触到了它」——地名、人名、势力名真的出现了，才算这一刻他站在它面前。
 *
 * 终局卡（序列0/成神/结局）另加一道回合下限制动：触到书名不等于知道结局。
 */
export const SPOILER_UNLOCK_ROUND = 12;

/** 后期卡的兜底回合：触不到（标题是整句、keys 全是通用词）也不能永久封存 */
export const LATER_UNLOCK_ROUND = 6;

/**
 * 触发词黑名单：这些词进不了「玩家已触及」的判据。
 * 它们要么是系统标记，要么是任何一本书都会反复出现的通用词；
 * 用它们解锁等于没有闸门（真机：card.keys 里有「时间线」，一贴故事线就全放行）。
 */
const GENERIC_TOUCH = new Set([
  "开局可知", "后期揭示", "原作剧透", "时间线", "剧情走向", "设定", "世界", "组织",
  "人物", "角色", "力量体系", "货币", "语言", "历史", "规则", "体系", "背景", "势力",
]);

function touchKeysOf(source: { title?: unknown; keys?: unknown }): string[] {
  const out: string[] = [];
  const title = typeof source.title === "string" ? source.title.trim() : "";
  if (title) out.push(title);
  if (Array.isArray(source.keys)) {
    for (const k of source.keys) if (typeof k === "string") out.push(k.trim());
  }
  // 超过 16 字或带句读的「标题」其实是整句话（故事线卡常这样，keys 还会截前 12 字），
  // 正文永远不会原样出现，当触发词用等于把卡永久封死——交给回合兜底。
  return [...new Set(out)].filter(
    (k) => k.length >= 2 && k.length <= 16 && !GENERIC_TOUCH.has(k) && !/[，。；：！？、,.;:!?]/.test(k),
  );
}

/**
 * 这条设定此刻能不能进正文。
 *
 * - 开局可知 → 永远可以；
 * - 后期揭示 → 玩家在 recentText（当前处境 + 最近两轮正文）里触到卡名/触发词才放行；
 * - 原作剧透 → 触到之外，还要 round ≥ SPOILER_UNLOCK_ROUND（防第一轮点破结局）。
 *
 * 只接受对象形态：字符串没有 title，无法判定「触到」，一律按封存处理。
 */
export function isRevealUnlocked(
  source: { title?: unknown; keys?: unknown; content?: unknown; reveal?: RevealInfo } | string,
  ctx: { round?: number; recentText?: string } = {},
): boolean {
  if (typeof source === "string") return !source.includes(LATER_TAG) && !source.includes(SPOILER_TAG);
  if (isOpeningKnown(source)) return true;
  const keys = Array.isArray(source.keys) ? (source.keys as unknown[]).filter((k): k is string => typeof k === "string") : [];
  const endgame =
    source.reveal?.stage === "endgame" ||
    keys.includes(SPOILER_MARK) ||
    String(source.content ?? "").includes(SPOILER_TAG);
  const round = ctx.round ?? 0;
  /**
   * 触不到就没有「触到才放行」可言——典型是故事线/时间线卡：
   * 标题是整句话（「塔罗会由克莱恩创立，最终成为序列0…」），正文永远不会原样出现。
   * 这类卡按回合兜底放行，否则等于永久封存（真机：12 轮提到「诡秘之主」仍全封存）。
   */
  const touches = touchKeysOf(source);
  if (touches.length === 0) return round >= (endgame ? SPOILER_UNLOCK_ROUND : LATER_UNLOCK_ROUND);
  /**
   * 二级兜底：不是「触不到」而是「就是没人提」。
   * 后期卡不能因为玩家没去那个地方就永久封死——故事走了十几轮，世界该动的地方得动。
   * 终局卡不享受这条：它必须真的被触到，否则结局设定会随着轮次自己泄漏。
   */
  if (!endgame && round >= SPOILER_UNLOCK_ROUND) return true;
  const hay = ctx.recentText ?? "";
  if (!hay) return false;
  if (!touches.some((k) => hay.includes(k))) return false;
  if (!endgame) return true;
  return round >= SPOILER_UNLOCK_ROUND;
}

/**
 * 剥掉注入标记。标记是给作者窗看的元数据，不是正文——
 * 直接拼进提示词会变成「- **塔罗会**：[后期揭示·开局不知]…」，模型读到就会
 * 把已经解锁的东西当成不该知道的事，或者把这行当正文风格模仿。
 */
export function stripRevealTag(content: string): string {
  let s = String(content ?? "");
  for (const tag of [LATER_TAG, SPOILER_TAG, OPENING_TAG]) {
    const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^\\s*${esc}\\s*`), "");
  }
  return s;
}

/**
 * 把卡面正文拆成「开局可知」与「后期揭示」两段。
 * 预设卡常把全书结局写进同一段（克莱恩的开场卡就写了序列0），
 * 开局注入只取前者，后者单独做成后期卡留在作者窗。
 */
export function splitRevealText(content: string): { opening: string; later: string } {
  const sentences = String(content ?? "")
    .split(/(?<=[。！？\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const opening: string[] = [];
  const later: string[] = [];
  for (const s of sentences) {
    (ENDGAME_RE.test(s) || LATER_HINT_RE.test(s) ? later : opening).push(s);
  }
  // 全被判成后期时保留第一句当开局形态，避免空壳
  if (opening.length === 0 && sentences.length) opening.push(sentences[0]!);
  return { opening: opening.join(""), later: later.join("") };
}
