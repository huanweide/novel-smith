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
 *  - 正文注入见 game-prompts 的时序闸门：带「后期揭示」的卡只作作者窗资料。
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
  let knownAtStart = toBool(
    box.knownAtStart ?? box.knownAtOpening ?? box["开局已知"] ?? box.isOpeningKnown,
    // 模型没说时：长篇前 20% 算开局；短样本（≤6 段）放宽到前一半，
    // 否则百科节选里「角色介绍」被切成第 2 段，廷根的初始队友全被误判后期。
    firstChapter !== null && total > 0
      ? firstChapter <= Math.max(1, Math.ceil(total * (total <= 6 ? 0.5 : 0.2)))
      : true,
  );
  let isSpoiler = toBool(box.isSpoiler ?? box.spoiler ?? box["剧透"] ?? box.isEndgame, false);

  // 规则层复核：终局词命中，模型说「开局已知」也不信。
  if (!opts.ignoreEndgame && ENDGAME_RE.test(text)) {
    isSpoiler = true;
    knownAtStart = false;
  }
  // 明显的「后续/后期才」提示，同样不许当开局常识。
  if (LATER_HINT_RE.test(text) && !/^(?:[A-Za-z]|\d)/.test(text.slice(0, 2))) knownAtStart = false;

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
