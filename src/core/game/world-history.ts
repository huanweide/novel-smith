/**
 * 世界编年史与剧情推进节奏（2026-12-06）
 *
 * 编年史是“重要事实的时间索引”，不是把所有章节正文再抄一遍：
 * - 古代史：agoYears > 0，可发生在开场之前；
 * - 现在：agoYears = 0，可用章号/游戏日定位；
 * - 未注明时间：agoYears = null，退回章号，不硬编年份。
 *
 * 纯函数、零数据库。API 负责持久化，提示词负责按相关性召回。
 */

import type {
  NarrativeLedger,
  SagaHistoryEvent,
  SagaStoryline,
  StoryDirectorAdvice,
} from "./narrative/types";
import { collectCausalItems, isOpenCausal } from "./narrative/causal-view";
import { computeStorylineProgress } from "./narrative/storyline";

export type HistoryCategory = SagaHistoryEvent["category"];

export const HISTORY_CATEGORY_LABEL: Record<HistoryCategory, string> = {
  main: "主线",
  world: "世情",
  character: "人物",
  family: "家事",
  other: "轶事",
};

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function int(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function normalizeHistoryEvent(raw: unknown): SagaHistoryEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = text(o.id, 100);
  const title = text(o.title, 120);
  const detail = text(o.detail, 1200);
  if (!id || !title) return null;
  const agoRaw = o.agoYears;
  const agoYears = agoRaw === null || agoRaw === "" || agoRaw === undefined || !Number.isFinite(Number(agoRaw))
    ? null
    : Math.max(0, Math.min(1_000_000, int(agoRaw, 0)));
  const category = ["main", "world", "character", "family", "other"].includes(String(o.category))
    ? o.category as HistoryCategory
    : "other";
  const source = ["player", "ai", "chapter", "family", "world"].includes(String(o.source))
    ? o.source as SagaHistoryEvent["source"]
    : "player";
  return {
    id,
    title,
    detail,
    agoYears,
    ...(text(o.era, 80) ? { era: text(o.era, 80) } : {}),
    category,
    importance: o.importance === "major" ? "major" : "normal",
    ...(o.chapterIndex !== undefined && Number.isFinite(Number(o.chapterIndex)) ? { chapterIndex: Math.max(0, int(o.chapterIndex, 0)) } : {}),
    ...(o.day !== undefined && Number.isFinite(Number(o.day)) ? { day: Math.max(1, int(o.day, 1)) } : {}),
    ...(text(o.lineId, 100) ? { lineId: text(o.lineId, 100) } : {}),
    ...(text(o.commitmentId, 100) ? { commitmentId: text(o.commitmentId, 100) } : {}),
    participants: Array.isArray(o.participants)
      ? Array.from(new Set(o.participants.map((p) => text(p, 60)).filter(Boolean))).slice(0, 12)
      : [],
    source,
    ...(text(o.sourceRef, 160) ? { sourceRef: text(o.sourceRef, 160) } : {}),
    ...(text(o.chapterSummary, 260) ? { chapterSummary: text(o.chapterSummary, 260) } : {}),
    ...(Array.isArray(o.chapterBeats) ? {
      chapterBeats: o.chapterBeats
        .filter((b): b is Record<string, unknown> => !!b && typeof b === "object" && !Array.isArray(b))
        .map((b) => ({ round: Math.max(0, int(b.round, 0)), text: text(b.text, 160) }))
        .filter((b) => b.text)
        .slice(-30),
    } : {}),
    createdAt: Math.max(0, int(o.createdAt, 0)),
    updatedAt: Math.max(0, int(o.updatedAt, 0)),
  };
}

export function normalizeHistory(raw: unknown): SagaHistoryEvent[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.map(normalizeHistoryEvent).filter((e): e is SagaHistoryEvent => {
    if (!e || seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  }).slice(-1000);
}

/**
 * 时间轴从古到今：古代（距今越大越靠前）→ 当前 → 完全无时间。
 * 「时间未详但有章号」的事件仍属于当前故事线，按章号插入当前区，
 * 不能因为没写距今年数就被扔到所有现状之后。
 */
export function sortHistory(events: SagaHistoryEvent[]): SagaHistoryEvent[] {
  return [...events].sort((a, b) => {
    const group = (e: SagaHistoryEvent) =>
      e.agoYears !== null && e.agoYears > 0 ? 0 : (e.agoYears === 0 || e.chapterIndex !== undefined) ? 1 : 2;
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    if (ga === 0 && a.agoYears !== b.agoYears) return (b.agoYears || 0) - (a.agoYears || 0);
    const ac = a.chapterIndex ?? -1;
    const bc = b.chapterIndex ?? -1;
    if (ac !== bc) return ac - bc;
    return (a.day ?? 0) - (b.day ?? 0) || a.createdAt - b.createdAt;
  });
}

export function historyTimeLabel(e: SagaHistoryEvent): string {
  if (e.era) return e.era;
  if (e.agoYears !== null && e.agoYears > 0) return `约 ${e.agoYears} 年前`;
  if (e.agoYears === 0) return "现在";
  if (e.chapterIndex !== undefined) return `第 ${e.chapterIndex + 1} 章`;
  return "时间未详";
}

/** 手动新增/编辑；id 由 API 生成，纯函数只负责字段归一。 */
export function upsertHistoryEvent(
  events: SagaHistoryEvent[],
  input: Partial<SagaHistoryEvent>,
  now = Date.now(),
): SagaHistoryEvent[] {
  const normalized = normalizeHistoryEvent({
    ...input,
    id: input.id || `hist_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: input.createdAt || now,
    updatedAt: now,
    source: input.source || "player",
  });
  if (!normalized) return events;
  const idx = events.findIndex((e) => e.id === normalized.id);
  if (idx < 0) return [...events, normalized];
  return events.map((e) => e.id === normalized.id ? { ...normalized, createdAt: e.createdAt } : e);
}

function similarity(a: string, b: string): number {
  const norm = (s: string) => s.replace(/[\s“”"'「」『』，。；：！？、《》()（）·—…]/g, "");
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length >= 8 && y.length >= 8 && (x.includes(y) || y.includes(x))) return 0.86;
  const grams = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const gx = grams(x);
  const gy = grams(y);
  let common = 0;
  for (const g of gx) if (gy.has(g)) common += 1;
  return common / Math.max(1, Math.min(gx.size, gy.size));
}

/**
 * 自动汇入一章的编年摘要。以 sourceRef=chapter:<index> 找到同一来源并更新，
 * 不每轮新增一条；与已有玩家手记高度相似时保留玩家版本，不复制。
 */
export function ingestChapterHistory(
  events: SagaHistoryEvent[],
  entry: { chapterIndex: number; chapterTitle: string; summary: string; keyEvents?: string[]; day?: number; round?: number },
  now = Date.now(),
): { events: SagaHistoryEvent[]; changed: boolean } {
  // 编年史是大事索引，不是把整章章纲复制一遍。完整经过仍在章节正文/章纲里。
  const summary = text(entry.summary, 220);
  const keyEvents = Array.from(new Set((entry.keyEvents || []).map((x) => text(x, 140)).filter(Boolean))).slice(0, 4);
  // 「种下伏笔/伏笔回收」是账本状态变化，不是世界史，避免同一件事在三处重复。
  const meaningful = keyEvents.filter((x) => !/^(伏笔回收|种下伏笔|新线|世界卡|得号)/.test(x));
  const incomingBeat = text(entry.round !== undefined ? (entry.summary || meaningful[0] || "") : "", 160);
  const sourceRef = `chapter:${entry.chapterIndex}`;
  const existing = events.find((e) => e.sourceRef === sourceRef);
  const title = `第${entry.chapterIndex + 1}章 · ${text(entry.chapterTitle, 80) || "本章"}`;

  if (existing) {
    // 玩家改过标题/详情后，不覆盖其文字；但分轮 BEAT 仍可追加到独立字段。
    const manuallyEdited = existing.source === "player";
    // 分轮推进只追加 BEAT，不用最新一句覆盖章摘要；手动导入/核对才更新摘要。
    const chapterSummary = entry.round === undefined
      ? (summary || existing.chapterSummary || "")
      : (existing.chapterSummary || summary);
    const beats = [...(existing.chapterBeats || [])];
    if (entry.round !== undefined && incomingBeat) {
      const idx = beats.findIndex((b) => b.round === entry.round);
      if (idx >= 0) beats[idx] = { round: entry.round, text: incomingBeat };
      else beats.push({ round: entry.round, text: incomingBeat });
    }
    const beatLines = beats.slice(-6).map((b) => `· ${b.text}`);
    const autoDetail = [chapterSummary, ...beatLines, ...meaningful.map((x) => `· ${x}`)]
      .filter(Boolean).join("\n").slice(0, 700);
    const nextDetail = manuallyEdited ? existing.detail : (autoDetail || existing.detail);
    const nextTitle = manuallyEdited ? existing.title : title;
    const nextDay = entry.day ?? existing.day;
    const beatsChanged = JSON.stringify(beats) !== JSON.stringify(existing.chapterBeats || []);
    if (!beatsChanged && existing.title === nextTitle && existing.detail === nextDetail
      && nextDay === existing.day && (existing.chapterSummary || "") === chapterSummary) {
      return { events, changed: false };
    }
    return {
      events: events.map((e) => e.id === existing.id ? {
        ...e,
        title: nextTitle,
        detail: nextDetail,
        chapterSummary,
        ...(beats.length ? { chapterBeats: beats.slice(-30) } : {}),
        ...(nextDay !== undefined ? { day: nextDay } : {}),
        updatedAt: now,
      } : e),
      changed: true,
    };
  }
  const detail = [summary, ...meaningful.map((x) => `· ${x}`)].filter(Boolean).join("\n").slice(0, 700);
  if (!detail) return { events, changed: false };
  const duplicate = events.find((e) => e.source === "player" && similarity(`${e.title}${e.detail}`, `${title}${detail}`) >= 0.72);
  if (duplicate) return { events, changed: false };
  return {
    events: [...events, {
      id: `hist_ch_${entry.chapterIndex}`,
      title,
      detail,
      chapterSummary: summary,
      ...(entry.round !== undefined && incomingBeat ? { chapterBeats: [{ round: entry.round, text: incomingBeat }] } : {}),
      agoYears: 0,
      category: "main",
      importance: meaningful.length > 0 ? "major" : "normal",
      chapterIndex: entry.chapterIndex,
      ...(entry.day !== undefined ? { day: entry.day } : {}),
      participants: [],
      source: "chapter",
      sourceRef,
      createdAt: now,
      updatedAt: now,
    }],
    changed: true,
  };
}

/** 家庭大事只取出生/取名/阶段/跨年，不把双修尝试等过程流水灌进世界史。 */
export function ingestFamilyHistory(
  events: SagaHistoryEvent[],
  family: NarrativeLedger["family"],
  now = Date.now(),
): SagaHistoryEvent[] {
  if (!family) return events;
  let next = events;
  for (const e of family.events) {
    if (!["birth", "naming", "stage", "year"].includes(e.type)) continue;
    const sourceRef = `family:${e.id}`;
    if (next.some((x) => x.sourceRef === sourceRef)) continue;
    next.push({
      id: `hist_family_${e.id}`,
      title: e.title || (e.type === "birth" ? "家中添丁" : e.type === "naming" ? "孩子取名入谱" : "家中成长"),
      detail: e.text,
      agoYears: 0,
      category: "family",
      importance: e.type === "birth" || e.type === "naming" ? "major" : "normal",
      chapterIndex: Math.max(0, e.chapter - 1),
      day: e.day,
      participants: e.childId ? [] : [],
      source: "family",
      sourceRef,
      createdAt: now,
      updatedAt: now,
    });
  }
  return next;
}

/** 提示词召回：当前大事优先，古代史只在关键词/人物/主线相关时召回。 */
export function selectHistoryForPrompt(
  events: SagaHistoryEvent[],
  opts: {
    text?: string;
    line?: SagaStoryline | null;
    maxRecent?: number;
    maxAncient?: number;
    /**
     * 主正文提示词默认不注入自动章节摘要与家事：
     * 前者由章纲/最近正文负责，后者由家庭账负责，重复注入只会占预算。
     * 导演 Agent 研判时传 true，它需要看完整索引。
     */
    includeAutomated?: boolean;
  } = {},
): SagaHistoryEvent[] {
  const recentLimit = opts.maxRecent ?? 6;
  const ancientLimit = opts.maxAncient ?? 3;
  const sorted = sortHistory(events).filter((e) =>
    opts.includeAutomated || (e.source !== "chapter" && e.source !== "family"));
  const current = sorted.filter((e) => e.agoYears === 0 || e.agoYears === null);
  const ancient = sorted.filter((e) => (e.agoYears || 0) > 0);
  const haystack = `${opts.text || ""} ${opts.line?.title || ""} ${opts.line?.description || ""} ${(opts.line?.cast || []).join(" ")}`;
  const scored = ancient.map((e) => ({
    e,
    score: similarity(haystack, `${e.title}${e.detail}`)
      + e.participants.filter((p) => haystack.includes(p)).length * 0.25
      + (e.lineId && e.lineId === opts.line?.id ? 1.5 : 0)
      + (e.importance === "major" ? 0.1 : 0),
  })).sort((a, b) => b.score - a.score);
  return [...current.slice(-recentLimit).reverse(), ...scored.slice(0, ancientLimit).filter((x) => x.score > 0.08).map((x) => x.e)];
}

export function formatHistoryForPrompt(events: SagaHistoryEvent[]): string {
  if (!events.length) return "";
  const lines = events.map((e) => `- 【${historyTimeLabel(e)}】${e.title}：${e.detail.slice(0, 260)}`);
  return `## 世界编年史（重要事实索引；古代史仅在相关时召回，不要把它当成本轮已发生）\n${lines.join("\n")}`;
}

/**
 * 规则节奏判断：不替玩家做决定，只根据主线进度、停滞轮数和未收伏笔给下一拍建议。
 * 模型可以在此基础上补充更具体的导演判断，但不能改变伏笔状态。
 */
export function buildRuleDirectorAdvice(
  ledger: NarrativeLedger,
  opts: { chapterIndex?: number; round?: number } = {},
): StoryDirectorAdvice {
  const active = ledger.storylines.filter((s) => s.status === "active" && s.visibility !== "hidden");
  const mains = active.filter((s) => s.type === "main");
  const main = mains[0] || active[0] || null;
  const visibleLineIds = new Set(active.map((s) => s.id));
  const openCausal = collectCausalItems(ledger.commitments, undefined, ledger.storylines)
    .filter(isOpenCausal)
    // 普通规则研判不主动翻暗线；上帝视角的完整 AI 研判另行读取全部必要信息。
    .filter((c) => !c.lineId || visibleLineIds.has(c.lineId));
  const linked = main ? openCausal.filter((c) => c.lineId === main.id) : openCausal;
  const focus = (linked.length ? linked : openCausal)
    .filter((c) => c.commitmentId)
    .slice(0, 2);
  const chapterIndex = opts.chapterIndex ?? 0;
  // 优先最近由玩家行动/正文明确带出的伏笔，而不是机械取账里最早的一条。
  // 这里只调整导演建议顺序，不改伏笔状态，也不做“提到就算回收”。
  const recentTerms = [
    ...(main?.events.slice(-2).map((e) => `${e.title}${e.content}`) || []),
    ...(ledger.history || []).filter((e) => e.chapterIndex === chapterIndex).slice(-2)
      .map((e) => `${e.title}${e.detail}`),
  ].join(" ");
  if (recentTerms) {
    focus.sort((a, b) => {
      const score = (c: typeof a) => {
        const terms = c.description.match(/[\u4e00-\u9fa5]{2,}/g) || [];
        return terms.reduce((n, t) => n + (t.length >= 2 && recentTerms.includes(t.slice(0, 2)) ? 1 : 0), 0);
      };
      return score(b) - score(a);
    });
  }
  const lastRound = main?.updatedRound || 0;
  const round = opts.round || ledger.updatedRound || 0;
  // newRound 每章从 1 重新计数，不能直接和全局 updatedRound 相减。
  // 有 lastAdvancedChapter 时先看跨了几章，再看本章内停滞了几轮。
  const stagnantChapters = main?.lastAdvancedChapter !== undefined
    ? Math.max(0, chapterIndex - main.lastAdvancedChapter)
    : 0;
  // 旧线缺章位时不能拿本章从 1 开始的 round 与全局 updatedRound 相减；
  // 先不判停滞，等下一次 sync 建立章位基线。
  const stagnantRounds = main?.lastAdvancedChapter !== undefined && stagnantChapters === 0
    ? Math.max(0, round - lastRound)
    : 0;
  const stagnant = stagnantChapters * 4 + stagnantRounds;
  const progress = main ? computeStorylineProgress(main).overallPercent : 0;
  const pace: StoryDirectorAdvice["pace"] = stagnant >= 4 || stagnantChapters >= 1 || progress >= 70 ? "push" : "steady";
  const recentEvent = main?.events.slice(-1)[0]?.title
    || ledger.history?.filter((e) => e.chapterIndex !== undefined).slice(-1)[0]?.title
    || "";
  const nextMove = !main
    ? "先从玩家当前行动与已发生的大事中确认一条短期主线；不要凭空安排决战或结局。"
    : focus.length
      ? `接着「${recentEvent || main.title}」，围绕「${focus[0].description.slice(0, 56)}」给出一条可验证的新线索或一次有限回应；不要直接揭晓全部真相。`
      : stagnant >= 4
        ? `把镜头收回「${main.title}」：让最近的「${recentEvent || "异常"}」产生明确后果，推进一小步，不直接跳到结局。`
        : `接着最近的「${recentEvent || main.title}」往前走一小步：让在场人物作出符合动机的反应，或出现一个可继续追问的具体线索；保留探索和准备空间。`;
  return {
    summary: main
      ? `当前主线「${main.title}」进度约 ${progress}%，${stagnant >= 4 ? "已有数轮未直接推进" : "仍在自然推进"}；${focus.length ? `有 ${focus.length} 条可优先回应的伏笔。` : "暂无必须立即回收的伏笔。"}`
      : "尚无明确主线，先从真实行动里生长方向。",
    pace,
    ...(main ? { mainLineId: main.id } : {}),
    nextMove,
    focusCommitmentIds: focus.map((c) => c.commitmentId!),
    avoid: ["不要替玩家做重大决定", "不要直接揭晓全部伏笔或安排最终决战", "不要把建议写成已经发生的事实"],
    generatedAt: Date.now(),
    source: "rules",
  };
}

export function directorActionText(advice: StoryDirectorAdvice, ledger: NarrativeLedger): string {
  const line = ledger.storylines.find((s) => s.id === advice.mainLineId);
  const focuses = advice.focusCommitmentIds
    .map((id) => ledger.commitments.find((c) => c.id === id)?.description)
    .filter(Boolean);
  return [
    `请按当前主线节奏自然推进一小步${line ? `，主线是「${line.title}」` : ""}。`,
    advice.nextMove,
    ...(focuses.length ? [`可呼应的伏笔：${focuses.join("；")}。只推进或给线索，不强行完全揭晓。`] : []),
    "保留玩家选择空间，结果须由当前场景、人物动机与既有事实自然产生，不要直接跳到结局。",
  ].join("");
}
