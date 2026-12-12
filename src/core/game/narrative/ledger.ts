/**
 * 叙事账本 · 信封读写（零迁移的核心）
 *
 * 背景：`GameSaga.causality` 是 `Json?`，历史上存**裸数组**（因果种子）。
 * 引擎 `game-engine.ts` 每轮 `data:{ causality: settledSeeds }` 会整列覆盖。
 * 我们把它升级成「信封」对象，让同一列同时装因果种子与叙事账本：
 *
 *   裸数组                       → 老存档，读成 seeds，账本为空
 *   { causality, declaredFacts, goals } → session 三件套，读成 seeds，账本为空
 *   { causality, narrative, ... }       → 新信封
 *   null / 坏 JSON / 任意脏值     → 空账本，绝不抛错
 *
 * 为什么天然兼容：`parseExtensions()` 只读 `causality` 键、忽略未知键，
 * 所以 `causalityOnly(saga.causality)` 与 session 三件套路径一行都不用改。
 * 唯一要改的是引擎写入点——必须「读旧信封 → 合并 → 写回」，否则会冲掉账本。
 *
 * 纯函数，零 prisma / 零 LLM，可单测。
 */

import { ALL_WORLD_CATEGORIES, type WorldCategory } from "@/lib/world-category-classifier";
import type {
  NarrativeLedger,
  SagaChronicleEntry,
  SagaCommitment,
  SagaCommitmentStatus,
  SagaEventKind,
  SagaLineEvent,
  SagaLineOrigin,
  SagaLineStatus,
  SagaLineType,
  SagaLineVisibility,
  SagaNarrativeEnvelope,
  SagaNarrativeRole,
  SagaStatusHistoryEntry,
  SagaStoryline,
  SagaWorldCard,
} from "./types";
import { NARRATIVE_CAPS } from "./types";
import { normalizeFamily } from "../family-life";
import { normalizeHistory } from "../world-history";

export function emptyLedger(): NarrativeLedger {
  return { version: 1, storylines: [], commitments: [], worldCards: [], chronicle: [], updatedRound: 0 };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function bool(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

const LINE_TYPES: SagaLineType[] = ["main", "side"];
const LINE_STATUSES: SagaLineStatus[] = ["active", "completed", "abandoned"];
const LINE_VISIBILITIES: SagaLineVisibility[] = ["open", "hidden"];
const LINE_ORIGINS: SagaLineOrigin[] = ["auto", "player", "ai", "npc"];
const EVENT_KINDS: SagaEventKind[] = ["MILESTONE", "EVENT", "CLUE"];
const ROLES: SagaNarrativeRole[] = ["advance", "probe", "vote"];
const COMMIT_STATUSES: SagaCommitmentStatus[] = [
  "pending", "detected", "partially_fulfilled", "fulfilled", "voided",
];

// ─── 逐条归一化：脏数据丢弃，不让一条坏记录毁掉整局 ───────────────

export function normalizeEvent(raw: unknown): SagaLineEvent | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 80);
  const content = str(raw.content, 300);
  const title = str(raw.title, 120);
  if (!id || (!content && !title)) return null;
  return {
    id,
    kind: oneOf(raw.kind, EVENT_KINDS, "EVENT"),
    tag: str(raw.tag, 60),
    title,
    content,
    position: num(raw.position, 0),
    ...(oneOf(raw.role, ROLES, "advance") && typeof raw.role === "string" && ROLES.includes(raw.role as SagaNarrativeRole)
      ? { role: raw.role as SagaNarrativeRole }
      : {}),
    round: Math.trunc(num(raw.round, 0)),
    sourceRefs: arr(raw.sourceRefs)
      .filter(isObj)
      .map((r) => ({ type: str(r.type, 20) || "round", ref: str(r.ref, 80) }))
      .filter((r) => r.ref),
  };
}

export function normalizeStoryline(raw: unknown): SagaStoryline | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 80);
  const title = str(raw.title, 120);
  if (!id || !title) return null;
  const sevenElements: Record<string, string> = {};
  if (isObj(raw.sevenElements)) {
    for (const [k, v] of Object.entries(raw.sevenElements)) {
      const s = str(v, 300);
      if (s) sevenElements[k.slice(0, 30)] = s;
    }
  }
  const events = arr(raw.events)
    .map(normalizeEvent)
    .filter((e): e is SagaLineEvent => !!e)
    .sort((a, b) => a.position - b.position)
    .slice(-NARRATIVE_CAPS.eventsPerLine);
  /**
   * 涉及人物 / 发展脉络（2026-11-29）：老存档没有，归一化时缺省不写这两个键。
   * cast 去重截断；beats 只收有标题的，最多 6 条——它只是走向参考，不是大纲仓库。
   */
  const cast = Array.from(new Set(arr(raw.cast).map((n) => str(n, 20)).filter(Boolean))).slice(0, 8);
  const beats = arr(raw.beats)
    .filter(isObj)
    .map((b) => ({
      title: str(b.title, 80),
      ...(str(b.content, 200) ? { content: str(b.content, 200) } : {}),
    }))
    .filter((b) => b.title)
    .slice(0, 6);
  return {
    id,
    type: oneOf(raw.type, LINE_TYPES, "side"),
    ...(str(raw.parentId, 80) ? { parentId: str(raw.parentId, 80) } : {}),
    title,
    description: str(raw.description, 500),
    status: oneOf(raw.status, LINE_STATUSES, "active"),
    order: num(raw.order, 0),
    sevenElements,
    events,
    createdRound: Math.trunc(num(raw.createdRound, 0)),
    updatedRound: Math.trunc(num(raw.updatedRound, 0)),
    ...(raw.lastAdvancedChapter !== undefined && Number.isFinite(Number(raw.lastAdvancedChapter))
      ? { lastAdvancedChapter: Math.max(0, Math.trunc(num(raw.lastAdvancedChapter, 0))) }
      : {}),
    // 明暗与来源（2026-11-29）：老存档没有这两个字段，按"明线 / 引擎自己长"补
    visibility: oneOf(raw.visibility, LINE_VISIBILITIES, "open"),
    origin: oneOf(raw.origin, LINE_ORIGINS, "auto"),
    ...(cast.length ? { cast } : {}),
    ...(beats.length ? { beats } : {}),
  };
}

export function normalizeCommitment(raw: unknown): SagaCommitment | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 80);
  const description = str(raw.description, 300);
  if (!id || !description) return null;
  const status = oneOf(raw.status, COMMIT_STATUSES, "pending");
  const history: SagaStatusHistoryEntry[] = arr(raw.statusHistory)
    .filter(isObj)
    .map((h) => ({
      from: str(h.from, 30) as SagaStatusHistoryEntry["from"],
      to: oneOf(h.to, COMMIT_STATUSES, "pending"),
      trigger: str(h.trigger, 40) || "unknown",
      round: Math.trunc(num(h.round, 0)),
      details: str(h.details, 200),
    }));
  return {
    id,
    description,
    source: oneOf(raw.source, ["causality", "player", "ai", "import"] as const, "ai"),
    priority: oneOf(raw.priority, ["high", "medium", "low"] as const, "medium"),
    status,
    ratio: Math.max(0, Math.min(1, num(raw.ratio, status === "fulfilled" ? 1 : 0))),
    closureConditions: arr(raw.closureConditions).map((c) => str(c, 120)).filter(Boolean).slice(0, 12),
    entityIds: arr(raw.entityIds).map((e) => str(e, 80)).filter(Boolean).slice(0, 12),
    statusHistory: history,
    plantedRound: Math.trunc(num(raw.plantedRound, 0)),
    ...(typeof raw.detectedRound === "number" ? { detectedRound: Math.trunc(raw.detectedRound) } : {}),
    ...(typeof raw.fulfilledRound === "number" ? { fulfilledRound: Math.trunc(raw.fulfilledRound) } : {}),
    ...(typeof raw.voidedRound === "number" ? { voidedRound: Math.trunc(raw.voidedRound) } : {}),
    ...(str(raw.voidReason, 200) ? { voidReason: str(raw.voidReason, 200) } : {}),
    ...(str(raw.snippet, 200) ? { snippet: str(raw.snippet, 200) } : {}),
    ...(str(raw.developmentHint, 300) ? { developmentHint: str(raw.developmentHint, 300) } : {}),
    ...(str(raw.linkedSeedId, 80) ? { linkedSeedId: str(raw.linkedSeedId, 80) } : {}),
    // 归线（2026-11-29）：老存档没有这个键，归一化成"不挂线"，不是丢掉整条伏笔
    ...(str(raw.lineId, 80) ? { lineId: str(raw.lineId, 80) } : {}),
  };
}

export function normalizeWorldCard(raw: unknown): SagaWorldCard | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 80);
  const title = str(raw.title, 120);
  if (!id || !title) return null;
  const category = oneOf<WorldCategory>(raw.category, ALL_WORLD_CATEGORIES, "custom");

  /**
   * 物品词的附加字段（2026-11-30）。
   *
   * 这个函数是**白名单**式的：没写进来的字段，落库后读回就没了。
   * 所以新增字段必须在这里登记，否则「写进去了、界面读不到」——
   * 静默失效的经典形态（本项目在 semanticOverflow 上踩过同一个坑）。
   */
  const itemId = str(raw.itemId, 80);
  const aliases = arr(raw.aliases)
    .map((k) => str(k, 60))
    .filter(Boolean)
    .slice(-6);
  const apRaw = isObj(raw.appearance) ? (raw.appearance as Record<string, unknown>) : null;
  const appearance = apRaw
    ? (() => {
        const out: NonNullable<SagaWorldCard["appearance"]> = {};
        for (const k of ["form", "material", "look", "marks", "state"] as const) {
          const v = str(apRaw[k], 40).trim();
          if (v) out[k] = v;
        }
        return Object.keys(out).length ? out : undefined;
      })()
    : undefined;
  const vital = typeof raw.vital === "boolean" ? raw.vital : undefined;
  const avatarVersion = Math.max(0, Math.trunc(num(raw.avatarVersion, 0)));
  const avatarPrompt = str(raw.avatarPrompt, 300).trim();

  return {
    id,
    title,
    category,
    keys: arr(raw.keys).map((k) => str(k, 60)).filter(Boolean).slice(0, 10),
    content: str(raw.content, 500),
    depth: Math.max(0, Math.min(4, Math.trunc(num(raw.depth, 3)))),
    enabled: bool(raw.enabled, true),
    reviewStatus: oneOf(raw.reviewStatus, ["pending", "approved"] as const, "pending"),
    createdRound: Math.trunc(num(raw.createdRound, 0)),
    source: oneOf(raw.source, ["entity", "item", "title", "player", "import"] as const, "entity"),
    ...(itemId ? { itemId } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(appearance ? { appearance } : {}),
    ...(vital !== undefined ? { vital } : {}),
    ...(avatarVersion > 0 ? { avatarVersion } : {}),
    ...(avatarPrompt ? { avatarPrompt } : {}),
  };
}

export function normalizeChronicle(raw: unknown): SagaChronicleEntry | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 80);
  if (!id) return null;
  return {
    id,
    chapterIndex: Math.trunc(num(raw.chapterIndex, 0)),
    chapterTitle: str(raw.chapterTitle, 120),
    ...(str(raw.worldTime, 80) ? { worldTime: str(raw.worldTime, 80) } : {}),
    summary: str(raw.summary, 300),
    keyEvents: arr(raw.keyEvents).map((e) => str(e, 200)).filter(Boolean).slice(0, 12),
    createdRound: Math.trunc(num(raw.createdRound, 0)),
  };
}

function dedupe<T>(items: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    const k = key(it);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}

/** 与 storyline.AUTO_MAIN_ID 同一个值；底层归一化不反向依赖业务层，这里单独写一次 */
const AUTO_MAIN = "sl_auto_main";

/**
 * 超过上限时砍谁（2026-11-29）。
 *
 * 旧的 `slice(-cap)` 按 order 砍——自动主线 order=-1，永远是第一个被砍掉的。
 * 线开始自己长之后这不是理论问题：几轮就冲到上限，然后「眼前这条路」消失，
 * 玩家手写的线也可能被引擎线挤掉。
 *
 * 现在的优先级：自动主线 > 玩家/AI 开的线 > 引擎自己长的线；
 * 同档里活跃优先、最近更新的优先。砍完再按 order 排回去。
 */
function trimStorylines(lines: SagaStoryline[]): SagaStoryline[] {
  const cap = NARRATIVE_CAPS.storylines;
  if (lines.length <= cap) return lines.sort((a, b) => a.order - b.order);
  const sorted = lines.slice().sort((a, b) => {
    const mainA = a.id === AUTO_MAIN ? 0 : 1;
    const mainB = b.id === AUTO_MAIN ? 0 : 1;
    if (mainA !== mainB) return mainA - mainB;
    const playerA = a.origin === "auto" ? 1 : 0;
    const playerB = b.origin === "auto" ? 1 : 0;
    if (playerA !== playerB) return playerA - playerB;
    const activeA = a.status === "active" ? 0 : 1;
    const activeB = b.status === "active" ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    return b.updatedRound - a.updatedRound;
  });
  const keep = new Set(sorted.slice(0, cap).map((s) => s.id));
  return lines.filter((s) => keep.has(s.id)).sort((a, b) => a.order - b.order);
}

/** 任意值 → 合法账本。绝不抛错、绝不返回 undefined */
export function normalizeLedger(raw: unknown): NarrativeLedger {
  if (!isObj(raw)) return emptyLedger();
  const storylines = trimStorylines(
    dedupe(
      arr(raw.storylines).map(normalizeStoryline).filter((x): x is SagaStoryline => !!x),
      (x) => x.id,
    ),
  );
  const commitments = dedupe(
    arr(raw.commitments).map(normalizeCommitment).filter((x): x is SagaCommitment => !!x),
    (x) => x.id,
  )
    // 超上限时优先留未收束的（它们还要兑现），其次留较新的
    .sort((a, b) =>
      Number(a.status === "fulfilled" || a.status === "voided") -
      Number(b.status === "fulfilled" || b.status === "voided") ||
      a.plantedRound - b.plantedRound,
    )
    .slice(-NARRATIVE_CAPS.commitments)
    .sort((a, b) => a.plantedRound - b.plantedRound);
  const worldCards = dedupe(
    arr(raw.worldCards).map(normalizeWorldCard).filter((x): x is SagaWorldCard => !!x),
    (x) => x.id,
  ).slice(-NARRATIVE_CAPS.worldCards);
  const chronicle = dedupe(
    arr(raw.chronicle).map(normalizeChronicle).filter((x): x is SagaChronicleEntry => !!x),
    (x) => x.id,
  )
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
    .slice(-NARRATIVE_CAPS.chronicle);
  return {
    version: 1,
    storylines,
    commitments,
    worldCards,
    chronicle,
    ...(Array.isArray(raw.history) ? { history: normalizeHistory(raw.history) } : {}),
    ...(isObj(raw.director) ? {
      director: {
        summary: str(raw.director.summary, 500),
        pace: oneOf(raw.director.pace, ["slow", "steady", "push"] as const, "steady"),
        ...(str(raw.director.mainLineId, 100) ? { mainLineId: str(raw.director.mainLineId, 100) } : {}),
        nextMove: str(raw.director.nextMove, 800),
        focusCommitmentIds: arr(raw.director.focusCommitmentIds).map((id) => str(id, 100)).filter(Boolean).slice(0, 6),
        avoid: arr(raw.director.avoid).map((x) => str(x, 200)).filter(Boolean).slice(0, 6),
        generatedAt: Math.max(0, num(raw.director.generatedAt, 0)),
        source: raw.director.source === "ai" ? "ai" as const : "rules" as const,
      },
    } : {}),
    updatedRound: Math.trunc(num(raw.updatedRound, 0)),
    ...(str(raw.stageKey, 30) ? { stageKey: str(raw.stageKey, 30) } : {}),
    // 家庭账独立归一化；没有该键的旧账本仍保持 undefined，不额外占空间。
    ...(isObj(raw.family) ? { family: normalizeFamily(raw.family) } : {}),
  };
}

/** 把数据库列里任意值解析成对象形态（用于读信封） */
function toObject(raw: unknown): Record<string, unknown> | null {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return isObj(v) ? v : null;
}

/**
 * 从 `saga.causality` 任意形态读出因果种子。
 * 与 `causalityOnly()` 口径一致：裸数组直接返回，对象取 `causality` 键。
 */
export function envelopeSeeds(raw: unknown): unknown[] {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return []; }
  }
  if (Array.isArray(v)) return v;
  if (isObj(v)) return arr(v.causality);
  return [];
}

/** 从 `saga.causality` 任意形态读出叙事账本（老存档 → 空账本） */
export function readNarrative(raw: unknown): NarrativeLedger {
  const obj = toObject(raw);
  if (!obj) return emptyLedger();
  return normalizeLedger(obj.narrative);
}

/**
 * 生成要写回 `saga.causality` 的信封。
 * 保留旧信封里的其它键（declaredFacts / goals 等），只替换 causality 与 narrative。
 *  NOTE：调用方必须先 `findUnique` 读回旧值再传进来，否则会冲掉上一次的账本。
 */
export function writeEnvelope(
  previousRaw: unknown,
  seeds: unknown[],
  ledger: NarrativeLedger,
): SagaNarrativeEnvelope {
  const prev = toObject(previousRaw) || {};
  return {
    ...prev,
    causality: Array.isArray(seeds) ? seeds : [],
    narrative: normalizeLedger(ledger),
  };
}

/**
 * 建本那一刻的世界卡池：把作者已经写好的整本设定搬进账本。
 *
 * 原来这段只存在于 `/api/game/saga` 的 POST 里（私有函数 seedLedger），
 * 于是任何**新出口**（拆书直转游戏本）都得抄一遍——抄出来的第二份迟早不一样。
 * 现在收在这，所有"建本"都调它。
 */
export function seedLedgerFromCards(cards: SagaWorldCard[]): SagaNarrativeEnvelope {
  return writeEnvelope(null, [], { ...emptyLedger(), worldCards: cards });
}

/** 信封是否含有效账本（给 API / 测试做断言用） */
export function hasNarrative(raw: unknown): boolean {  const obj = toObject(raw);
  return !!obj && isObj(obj.narrative);
}
