/**
 * 家室、孕育与孩子成长（2026-12-06）
 *
 * 边界：
 * - 只允许成年、自愿、已是道侣的异性/女女组合；不处理未成年人的亲密内容。
 * - 这里只记家庭事实与时间，不写露骨内容，也不把一次互动等同于必孕。
 * - 所有推算都是确定性的：同一游戏日重复推进不会重复出生、重复长岁。
 * - 不使用现实月份或“十月怀胎”硬规则；孕期天数由世界观设置，默认 280 日，
 *   修仙/不同种族可由玩家在家庭面板调整。
 */

import type {
  FamilyAttempt,
  FamilyChild,
  FamilyEvent,
  FamilyLedger,
  FamilySettings,
  FamilyStage,
  FamilyTimeState,
  Pregnancy,
} from "./narrative/types";

export type { FamilySettings } from "./narrative/types";

export const ADULT_AGE = 18;
export const CHILD_STAGE_AGES = [1, 8, 18] as const;
export const DEFAULT_PREGNANCY_DAYS = 280;

export const DEFAULT_FAMILY_SETTINGS: FamilySettings = {
  pregnancyDays: DEFAULT_PREGNANCY_DAYS,
  conceptionChance: 0.18,
  conceptionCheckRounds: 2,
  autoAgeEnabled: true,
  autoBirthEnabled: true,
  autoAvatarEnabled: false,
};

export const CHAPTERS_WITHOUT_TIME_FOR_GROWTH = 3;
export const DAYS_PER_YEAR = 360;

export function initialFamilyTime(day = 1): FamilyTimeState {
  return {
    day: Math.max(1, Math.trunc(day)),
    elapsedYears: 0,
    lastChangeChapter: 0,
    lastFallbackChapter: 0,
    lastObservedChapter: 0,
    observedDay: Math.max(1, Math.trunc(day)),
    initialized: false,
    yearJumps: {},
  };
}

function normalizeTime(raw: unknown, day: number): FamilyTimeState {
  const base = initialFamilyTime(day);
  if (!isObj(raw)) return base;
  return {
    day: Math.max(base.day, Math.trunc(num(raw.day, base.day))),
    elapsedYears: Math.max(0, Math.trunc(num(raw.elapsedYears, 0))),
    lastChangeChapter: Math.max(0, Math.trunc(num(raw.lastChangeChapter, 0))),
    lastFallbackChapter: Math.max(0, Math.trunc(num(raw.lastFallbackChapter, 0))),
    lastObservedChapter: Math.max(0, Math.trunc(num(raw.lastObservedChapter, 0))),
    observedDay: Math.max(base.day, Math.trunc(num(raw.observedDay, base.observedDay))),
    initialized: raw.initialized === true,
    yearJumps: isObj(raw.yearJumps)
      ? Object.fromEntries(Object.entries(raw.yearJumps)
        .filter(([key, value]) => /^[a-z]+:\d+(?::\d+)?$/.test(key) && Number.isFinite(Number(value)))
        .slice(-200)
        .map(([key, value]) => [key, Math.max(0, Math.trunc(Number(value)))]))
      : {},
  };
}

export function emptyFamily(): FamilyLedger {
  return {
    version: 1,
    attempts: [], pregnancies: [], children: [], events: [],
    settings: { ...DEFAULT_FAMILY_SETTINGS },
    time: initialFamilyTime(),
  };
}

function normalizeSettings(raw: unknown): FamilySettings {
  if (!isObj(raw)) return { ...DEFAULT_FAMILY_SETTINGS };
  return {
    pregnancyDays: Math.max(30, Math.min(3600, Math.trunc(num(raw.pregnancyDays, DEFAULT_FAMILY_SETTINGS.pregnancyDays)))),
    conceptionChance: Math.max(0, Math.min(1, num(raw.conceptionChance, DEFAULT_FAMILY_SETTINGS.conceptionChance))),
    conceptionCheckRounds: Math.max(1, Math.min(20, Math.trunc(num(raw.conceptionCheckRounds, DEFAULT_FAMILY_SETTINGS.conceptionCheckRounds)))),
    autoAgeEnabled: typeof raw.autoAgeEnabled === "boolean" ? raw.autoAgeEnabled : DEFAULT_FAMILY_SETTINGS.autoAgeEnabled,
    autoBirthEnabled: typeof raw.autoBirthEnabled === "boolean" ? raw.autoBirthEnabled : DEFAULT_FAMILY_SETTINGS.autoBirthEnabled,
    autoAvatarEnabled: typeof raw.autoAvatarEnabled === "boolean" ? raw.autoAvatarEnabled : DEFAULT_FAMILY_SETTINGS.autoAvatarEnabled,
  };
}

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function pair(v: unknown): [string, string] | null {
  if (!Array.isArray(v)) return null;
  const a = str(v[0], 60);
  const b = str(v[1], 60);
  return a && b && a !== b ? [a, b] : null;
}
function event(raw: unknown): FamilyEvent | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 100);
  const text = str(raw.text, 300);
  const type = str(raw.type, 20);
  if (!id || !text || !["attempt", "pregnancy", "birth", "naming", "stage", "year", "companion"].includes(type)) return null;
  const year = num(raw.year, 0);
  return {
    id,
    type: type as FamilyEvent["type"],
    day: Math.max(1, Math.trunc(num(raw.day, 1))),
    chapter: Math.max(0, Math.trunc(num(raw.chapter, 0))),
    round: Math.max(0, Math.trunc(num(raw.round, 0))),
    text,
    ...(str(raw.childId, 100) ? { childId: str(raw.childId, 100) } : {}),
    ...(year > 0 ? { year: Math.trunc(year) } : {}),
    ...(str(raw.title, 80) ? { title: str(raw.title, 80) } : {}),
  };
}

/**
 * 合并回合开始时的家庭快照与写回前的最新账本。
 * 以 latest 为底，按 id 合并；姓名/入卡状态只承认为真，避免旧快照把已取名孩子退回待取名。
 */
export function mergeFamilyLedgers(latestRaw: unknown, turnRaw: unknown): FamilyLedger {
  const latest = normalizeFamily(latestRaw);
  const turn = normalizeFamily(turnRaw);
  const attempts = new Map<string, FamilyAttempt>();
  for (const a of [...latest.attempts, ...turn.attempts]) {
    const old = attempts.get(a.id);
    const terminal = (s: FamilyAttempt["status"]) => s === "pending" ? 0 : 1;
    attempts.set(a.id, !old || terminal(a.status) >= terminal(old.status) ? a : old);
  }
  const pregnancies = new Map<string, Pregnancy>();
  for (const p of [...latest.pregnancies, ...turn.pregnancies]) {
    const old = pregnancies.get(p.id);
    pregnancies.set(p.id, old?.status === "born" || p.status === "born" ? { ...p, status: "born" } : (p || old!));
  }
  const children = new Map<string, FamilyChild>();
  for (const c of [...latest.children, ...turn.children]) {
    const old = children.get(c.id);
    if (!old) { children.set(c.id, c); continue; }
    children.set(c.id, {
      ...old,
      ...c,
      name: c.name || old.name,
      named: old.named || c.named,
      cardCreated: old.cardCreated || c.cardCreated,
      age: Math.max(old.age, c.age),
      bonusYears: Math.max(old.bonusYears || 0, c.bonusYears || 0),
      stage: stageForAge(Math.max(old.age, c.age)),
      ...(c.omen || old.omen ? { omen: true } : {}),
    });
  }
  const events = new Map<string, FamilyEvent>();
  for (const e of [...latest.events, ...turn.events]) events.set(e.id, e);
  return normalizeFamily({
    version: 1,
    settings: latest.settings,
    attempts: [...attempts.values()],
    pregnancies: [...pregnancies.values()],
    children: [...children.values()],
    events: [...events.values()],
    time: latest.time,
  });
}

export function normalizeFamily(raw: unknown): FamilyLedger {
  if (!isObj(raw)) return emptyFamily();
  const attempts = Array.isArray(raw.attempts) ? raw.attempts.map((a) => {
    if (!isObj(a)) return null;
    const parents = pair(a.parents);
    const id = str(a.id, 100);
    const mother = str(a.mother, 60);
    if (!id || !parents || !mother) return null;
    return {
      id, parents, mother,
      round: Math.max(0, Math.trunc(num(a.round, 0))),
      day: Math.max(1, Math.trunc(num(a.day, 1))),
      checkAfterRound: Math.max(1, Math.trunc(num(a.checkAfterRound, 1))),
      status: (["pending", "conceived", "none"].includes(String(a.status)) ? a.status : "pending") as "pending" | "conceived" | "none",
    };
  }).filter(Boolean) as FamilyLedger["attempts"] : [];

  const pregnancies = Array.isArray(raw.pregnancies) ? raw.pregnancies.map((p) => {
    if (!isObj(p)) return null;
    const parents = pair(p.parents);
    const id = str(p.id, 100);
    const mother = str(p.mother, 60);
    if (!id || !parents || !mother) return null;
    return {
      id, parents, mother,
      conceivedDay: Math.max(1, Math.trunc(num(p.conceivedDay, 1))),
      dueDay: Math.max(1, Math.trunc(num(p.dueDay, 1))),
      status: p.status === "born" ? "born" as const : "active" as const,
    } satisfies Pregnancy;
  }).filter(Boolean) as Pregnancy[] : [];

  const children = Array.isArray(raw.children) ? raw.children.map((c) => {
    if (!isObj(c)) return null;
    const parents = pair(c.parents);
    const id = str(c.id, 100);
    const mother = str(c.mother, 60);
    const birthDay = Math.max(1, Math.trunc(num(c.birthDay, 1)));
    if (!id || !parents || !mother) return null;
    const age = Math.max(0, Math.trunc(num(c.age, 0)));
    return {
      id,
      name: c.name === null ? null : str(c.name, 60) || null,
      parents, mother,
      sex: c.sex === "男" ? "男" as const : "女" as const,
      birthDay,
      birthChapter: Math.max(0, Math.trunc(num(c.birthChapter, 0))),
      birthRound: Math.max(0, Math.trunc(num(c.birthRound, 0))),
      age,
      stage: stageForAge(age),
      named: !!c.named && !!str(c.name, 60),
      cardCreated: !!c.cardCreated,
      bonusYears: Math.max(0, Math.trunc(num(c.bonusYears, 0))),
      ...(c.omen === true ? { omen: true } : {}),
    } satisfies FamilyChild;
  }).filter(Boolean) as FamilyChild[] : [];

  const seen = new Set<string>();
  const events = (Array.isArray(raw.events) ? raw.events.map(event).filter((e): e is FamilyEvent => !!e) : [])
    .filter((e) => { if (seen.has(e.id)) return false; seen.add(e.id); return true; })
    .sort((a, b) => a.day - b.day || a.chapter - b.chapter || a.round - b.round)
    .slice(-300);

  // 上限只裁已结束的历史；活跃孕期与未成年/未取名孩子必须完整保留，
  // 否则一次普通的账本归一化就可能让孩子和待出生记录永久消失。
  const activePregnancies = pregnancies.filter((p) => p.status === "active");
  const bornPregnancies = pregnancies.filter((p) => p.status !== "active").slice(-30);
  const dependentChildren = children.filter((c) => !c.named || c.age < 18);
  const adultChildren = children.filter((c) => c.named && c.age >= 18).slice(-100);
  return {
    version: 1,
    attempts: attempts.slice(-100),
    pregnancies: [...activePregnancies, ...bornPregnancies],
    children: [...dependentChildren, ...adultChildren],
    events,
    settings: normalizeSettings(raw.settings),
    time: normalizeTime(raw.time, 1),
  };
}

/** 年龄按游戏日计算，而不是按现实时间或章节数。 */
export function ageOnDay(birthDay: number, day: number): number {
  return Math.max(0, Math.floor((Math.max(day, birthDay) - birthDay) / DAYS_PER_YEAR));
}

export function stageForAge(age: number): FamilyStage {
  if (age >= 18) return "adult";
  if (age >= 8) return "youth";
  return "child";
}

export const STAGE_LABEL: Record<FamilyStage, string> = {
  child: "幼年",
  youth: "少年",
  adult: "成年",
};

export const STAGE_AGE_LABEL: Record<FamilyStage, string> = {
  child: "1–7 岁",
  youth: "8–17 岁",
  adult: "18 岁起",
};

/**
 * 解析角色卡年龄。只接受明确的“X 岁”或纯数字。
 * “未满18岁 / 不足十八 / 18个月 / 外观18”都不能据此判定成年，一律返回 null。
 */
export function parseAge(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.trunc(raw));
  const text = str(raw, 30).replace(/\s/g, "");
  if (!text) return null;
  if (/未|未满|不足|不到|年仅|约|大约|外观|看起来|貌似|月|天|小时/.test(text)) return null;
  if (/^\d{1,4}$/.test(text)) return Math.max(0, Number(text));
  const arabic = text.match(/^(\d{1,4})(?:周)?岁$/);
  if (arabic) return Math.max(0, Number(arabic[1]));
  const cn: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (/^[一二两三四五六七八九]$/.test(text)) return cn[text];
  if (/^十[一二三四五六七八九]?$/.test(text)) {
    return text === "十" ? 10 : 10 + (cn[text.slice(1)] || 0);
  }
  if (/^二十$/.test(text)) return 20;
  if (/^三十$/.test(text)) return 30;
  if (/^十八$/.test(text)) return 18;
  return null;
}

export type Gender = "男" | "女" | "其他" | "未知";

export function normalizeGender(raw: unknown): Gender {
  const text = str(raw, 20);
  if (/男|male/i.test(text) && !/女/.test(text)) return "男";
  if (/女|female/i.test(text)) return "女";
  if (/其他|other|非二元/.test(text)) return "其他";
  return "未知";
}

export interface AdultCheckInput {
  name: string;
  age?: unknown;
  gender?: unknown;
}

/** 双修限制：双方明确成年、性别已知且不是男男；道侣与在场由社交门另行校验。 */
export function gateDualCultivation(a: AdultCheckInput, b: AdultCheckInput): { ok: boolean; reason: string; mother?: string } {
  for (const p of [a, b]) {
    const age = parseAge(p.age);
    if (age === null) return { ok: false, reason: `请先在「${p.name}」的角色卡填写明确年龄；不能凭外观判断是否成年` };
    if (age < ADULT_AGE) return { ok: false, reason: "未成年角色不能进行亲密互动" };
  }
  const ga = normalizeGender(a.gender);
  const gb = normalizeGender(b.gender);
  if (ga === "未知" || gb === "未知") {
    return { ok: false, reason: "请先在双方角色卡填写性别（男 / 女 / 其他），否则无法判断孕育与互动限制" };
  }
  if (ga === "男" && gb === "男") return { ok: false, reason: "这段关系不符合当前设定的双修组合限制" };
  const mother = ga === "女" ? a.name : gb === "女" ? b.name : "";
  if (!mother) return { ok: false, reason: "当前组合没有可孕育的一方；只允许男女或女女" };
  return { ok: true, reason: "", mother };
}

export interface AdvanceFamilyInput {
  ledger?: FamilyLedger | null;
  day: number;
  chapter: number;
  round: number;
  /** 正文明确跨过的整年；只在新正文首次结算时传入。 */
  elapsedYears?: number;
  /** 正文明确写了“数年后”等无法量化的推进：重置停滞计数，但不直接加岁数。 */
  timeAdvanced?: boolean;
  /** 幂等键（turn:章:轮 / opening:章:1 / ending:章:0）；同点重放不重复加年。 */
  timeKey?: string;
  /** 本章收束时调用：允许“连续三章无时间变化”的 1 岁保底。 */
  chapterClosed?: boolean;
  /** 玩家手动补记出生时绕过自动出生开关；不改变自动结算行为。 */
  allowBirth?: boolean;
  settings?: Partial<FamilySettings>;
  /** 出生性别只在没有记录时由调用方提供，避免每次刷新随机变化。 */
  sexForChild?: (parents: [string, string], mother: string) => "男" | "女";
  /** 出生时是否有异象/意外等特殊事件，由剧情层决定。 */
  omenForBirth?: (parents: [string, string], mother: string) => boolean;
}

/** 记录一次已被正文确认的双修；round+父母决定幂等键，重复解析同一轮不会重复抽签。 */
export function recordDualAttempt(
  family: FamilyLedger,
  input: { parents: [string, string]; mother: string; round: number; day: number; chance?: number },
): { family: FamilyLedger; attempt: FamilyAttempt | null; created: boolean } {
  const next = normalizeFamily(family);
  const id = `fa_${input.round}_${input.parents.slice().sort().join("_")}`.slice(0, 100);
  const existing = next.attempts.find((a) => a.id === id);
  if (existing) return { family: next, attempt: existing, created: false };
  const attempt: FamilyAttempt = {
    id,
    parents: input.parents,
    mother: input.mother,
    round: Math.max(0, input.round),
    day: Math.max(1, input.day),
    checkAfterRound: Math.max(1, input.round + next.settings.conceptionCheckRounds),
    status: "pending",
  };
  next.attempts.push(attempt);
  appendEvent(next.events, {
    id: `attempt_${id}`, type: "attempt", day: input.day, chapter: 0, round: input.round,
    text: `${input.parents.join(" 与 ")}的双修已被正文确认，是否有孕将在后续剧情中确认`,
  }, id);
  return { family: next, attempt, created: true };
}

/** 到期结算。random 由调用方注入确定性随机数（0~1），便于回放与测试。 */
export function resolveConceptions(
  family: FamilyLedger,
  input: { round: number; day: number; chapter: number; random: (id: string) => number },
): { family: FamilyLedger; conceived: Pregnancy[]; missed: FamilyAttempt[] } {
  const next = normalizeFamily(family);
  const conceived: Pregnancy[] = [];
  const missed: FamilyAttempt[] = [];
  for (const attempt of next.attempts) {
    if (attempt.status !== "pending" || input.round < attempt.checkAfterRound) continue;
    const busy = next.pregnancies.some((p) => p.status === "active" && p.mother === attempt.mother);
    const lucky = input.random(attempt.id) < next.settings.conceptionChance;
    if (!busy && lucky) {
      const id = `p_${attempt.id}`;
      if (!next.pregnancies.some((p) => p.id === id)) {
        const pregnancy: Pregnancy = {
          id,
          mother: attempt.mother,
          parents: attempt.parents,
          // 孕期从双修当天算起；后续回合只是“确认有孕”，不是那天才受孕。
          conceivedDay: attempt.day,
          dueDay: attempt.day + next.settings.pregnancyDays,
          status: "active",
        };
        next.pregnancies.push(pregnancy);
        conceived.push(pregnancy);
        appendEvent(next.events, {
          id: `preg_${id}`, type: "pregnancy", day: input.day, chapter: input.chapter, round: input.round,
          text: `${attempt.mother} 有孕，预计第 ${input.day + next.settings.pregnancyDays} 日生产`,
        }, id);
      }
      attempt.status = "conceived";
    } else {
      attempt.status = "none";
      missed.push(attempt);
    }
  }
  return { family: next, conceived, missed };
}

export interface AdvanceFamilyResult {
  family: FamilyLedger;
  births: FamilyChild[];
  stageChanges: FamilyChild[];
  discoveries: string[];
  /** 本次因明确跨年或停滞保底增加的年龄；用于同步角色卡。 */
  agedChildren: FamilyChild[];
  /** 本次是否触发了三章保底。 */
  fallbackGrowth: boolean;
}

function appendEvent(list: FamilyEvent[], e: Omit<FamilyEvent, "id"> & { id?: string }, seed: string) {
  const id = e.id || `fe_${e.day}_${e.chapter}_${e.round}_${list.length}_${seed}`;
  if (list.some((x) => x.id === id)) return;
  list.push({ ...e, id });
}

/**
 * 时间推进：到预产期出生；孩子每满一周岁长一岁，到 1/8/18 岁标记新阶段。
 * 出生与阶段事件用 childId + day/age 生成稳定 id，重复调用幂等。
 */
export function advanceFamilyTime(input: AdvanceFamilyInput): AdvanceFamilyResult {
  const family = normalizeFamily(input.ledger);
  const settings = { ...DEFAULT_FAMILY_SETTINGS, ...family.settings, ...input.settings };
  const day = Math.max(1, Math.trunc(input.day || 1));
  const chapter = Math.max(0, Math.trunc(input.chapter || 0));
  const births: FamilyChild[] = [];
  const stageChanges: FamilyChild[] = [];
  const agedChildren: FamilyChild[] = [];
  const discoveries: string[] = [];
  let fallbackGrowth = false;
  const time = family.time;
  const firstObservation = !time.initialized;
  // 只向前观察章节；回看/重放较旧章节不能把停滞基线拉回过去。
  const chapterChanged = chapter > time.lastObservedChapter;
  const requestedYears = Math.max(0, Math.trunc(input.elapsedYears || 0));
  const timeKey = /^[a-z]+:\d+(?::\d+)?$/.test(input.timeKey || "") ? input.timeKey! : `turn:${chapter}:${input.round}`;
  const alreadyBookedYears = Math.max(0, time.yearJumps[timeKey] || 0);
  const bookedYears = Math.max(alreadyBookedYears, requestedYears);
  const newYears = Math.max(0, bookedYears - alreadyBookedYears);
  if (requestedYears > 0) time.yearJumps[timeKey] = bookedYears;
  // day 是调用方校准后的最终世界时钟；elapsedYears 只记证据，不在此重复加日。
  const effectiveDay = day;
  // 时辰在同一天内变化不算“时间线有进展”；只有翻日、明确跨年才重置停滞章数。
  const timeChanged = Math.floor(effectiveDay) > Math.floor(time.observedDay) || newYears > 0 || input.timeAdvanced === true;

  // 旧档第一次接入从当前章开始观察，不追溯前三章；同一章重放不重复计数。
  if (firstObservation) {
    time.initialized = true;
    time.observedDay = day;
    time.day = Math.max(time.day, day);
    time.lastObservedChapter = chapter;
    // 第一章从 0 起数；旧档从当前章起观察，不追溯补发更早章节。
    // 若首章就明确跨年，则变化章本身排除在停滞计数外。
    time.lastChangeChapter = newYears > 0 ? chapter : (chapter > 1 ? chapter - 1 : 0);
  } else if (chapterChanged) {
    // 变化章占锚点、不占停滞名额；下一章才是连续无变化的第一章。
    if (timeChanged) time.lastChangeChapter = chapter;
    time.lastObservedChapter = chapter;
  } else if (timeChanged) {
    time.lastChangeChapter = Math.max(time.lastChangeChapter, chapter);
  }
  if (newYears > 0) {
    time.elapsedYears += newYears;
    appendEvent(family.events, {
      id: `year_jump_${timeKey}`,
      type: "year", day: effectiveDay, chapter, round: input.round,
      title: `光阴又过 ${newYears} 年`,
      text: `故事时间明确跨过 ${newYears} 年，家中子女随岁月成长`,
    }, `jump_${timeKey}`);
  }

  if (input.chapterClosed && chapter > 0 && settings.autoAgeEnabled && !firstObservation) {
    const anchor = Math.max(time.lastChangeChapter, time.lastFallbackChapter);
    // 锚点是“最后一个已计数的章前位置”，所以第 1→3 章正好数出 3 章。
    const stagnantChapters = Math.max(0, chapter - anchor);
    if (stagnantChapters >= CHAPTERS_WITHOUT_TIME_FOR_GROWTH && time.lastFallbackChapter !== chapter) {
      time.lastFallbackChapter = chapter;
      fallbackGrowth = true;
      appendEvent(family.events, {
        id: `fallback_year_${chapter}`,
        type: "year", day, chapter, round: input.round,
        title: "岁月悄然一年",
        text: `连续 ${CHAPTERS_WITHOUT_TIME_FOR_GROWTH} 章没有明确的时间变化，家中孩子按成长保底增加 1 岁`,
      }, `fallback_${chapter}`);
    }
  }

  if (settings.autoBirthEnabled || input.allowBirth) {
    for (const pregnancy of family.pregnancies) {
      if (pregnancy.status !== "active" || effectiveDay < pregnancy.dueDay) continue;
      const sex = input.sexForChild?.(pregnancy.parents, pregnancy.mother) || "女";
      const id = `fc_${pregnancy.id}`;
      if (!family.children.some((c) => c.id === id)) {
        const child: FamilyChild = {
          id,
          name: null,
          parents: pregnancy.parents,
          mother: pregnancy.mother,
          sex,
          birthDay: pregnancy.dueDay,
          birthChapter: input.chapter,
          birthRound: input.round,
          age: 0,
          stage: "child",
          named: false,
          cardCreated: false,
          ...(input.omenForBirth ? { omen: !!input.omenForBirth(pregnancy.parents, pregnancy.mother) } : {}),
        };
        family.children.push(child);
        births.push(child);
        appendEvent(family.events, {
          id: `birth_${id}`,
          type: "birth",
          day: pregnancy.dueDay,
          chapter: input.chapter,
          round: input.round,
          childId: id,
          text: `${pregnancy.mother}生下一个${sex === "男" ? "男孩" : "女孩"}，尚未取名`,
        }, id);
        discoveries.push(`家中添丁：${pregnancy.mother}生下一个${sex === "男" ? "男孩" : "女孩"}，该取名了`);
      }
      pregnancy.status = "born";
    }
  }

  if (settings.autoAgeEnabled) {
    for (const child of family.children) {
      // 保底只作用于本章结束前已经出生的孩子；同一章重复结算不重复加。
      // 本章刚出生的孩子不参与本章保底，避免“出生即一岁”。
      const bornThisChapter = child.birthChapter === chapter && input.chapterClosed;
      const fallbackForChild = fallbackGrowth && child.birthDay <= effectiveDay && !bornThisChapter ? 1 : 0;
      const bonusYears = Math.max(child.bonusYears || 0, (child.bonusYears || 0) + fallbackForChild);
      const age = Math.max(child.age, ageOnDay(child.birthDay, effectiveDay) + bonusYears);
      const previousAge = child.age;
      const nextStage = stageForAge(age);
      // 时间一次跳过多个台阶（如闭关三年）也要把 1/8/18 岁的事件补上。
      for (const threshold of CHILD_STAGE_AGES) {
        if (threshold <= previousAge || threshold > age) continue;
        const stage = stageForAge(threshold);
        stageChanges.push(child);
        appendEvent(family.events, {
          id: `stage_${child.id}_${threshold}`,
          type: "stage",
          day,
          chapter: input.chapter,
          round: input.round,
          childId: child.id,
          text: `${child.name || "孩子"}已满 ${threshold} 岁，进入${STAGE_LABEL[stage]}阶段`,
        }, child.id);
        discoveries.push(`${child.name || "孩子"}满 ${threshold} 岁，进入${STAGE_LABEL[stage]}阶段，可更换对应年龄立绘`);
      }
      if (age > previousAge) {
        appendEvent(family.events, {
          id: `age_${child.id}_${age}`,
          type: "stage",
          day,
          chapter: input.chapter,
          round: input.round,
          childId: child.id,
          text: `${child.name || "孩子"} ${age} 岁`,
        }, child.id);
      }
      if (age > previousAge) agedChildren.push(child);
      child.age = age;
      child.bonusYears = bonusYears;
      child.stage = nextStage;
    }
  }

  // 章节摘要归「章纲/世界编年史」，家庭账只保存出生、取名、年龄、跨年等家内事实。
  // 以前这里把整章摘要复制成一条 type=year 的“家事”，导致同一件事在三处出现。
  time.day = Math.max(time.day, effectiveDay);
  time.observedDay = Math.max(time.observedDay, effectiveDay);
  family.events = family.events.slice(-300);
  return { family, births, stageChanges, agedChildren, discoveries, fallbackGrowth };
}

/** 确认名字：只改家庭记录，人物卡与亲属关系由 API 在同一轮写入。 */
export function markChildNamed(family: FamilyLedger, childId: string, name: string, cardCreated: boolean): FamilyLedger {
  const next = normalizeFamily(family);
  const child = next.children.find((c) => c.id === childId);
  const clean = str(name, 60);
  if (!child || !clean) return next;
  child.name = clean;
  child.named = true;
  child.cardCreated = cardCreated;
  appendEvent(next.events, {
    id: `naming_${child.id}`,
    type: "naming",
    day: child.birthDay,
    chapter: child.birthChapter,
    round: child.birthRound,
    childId: child.id,
    text: `孩子取名「${clean}」，已写入人物卡与亲属关系`,
  }, child.id);
  return next;
}

export function parentRelationFor(child: FamilyChild, parentName: string, parentGender?: unknown): string {
  const mother = parentName === child.mother;
  const female = mother || normalizeGender(parentGender) === "女";
  if (female) return child.sex === "男" ? "母子" : "母女";
  return child.sex === "男" ? "父子" : "父女";
}

export function childRelationFor(parentName: string, child: FamilyChild): string {
  if (parentName === child.mother) return child.sex === "男" ? "儿子" : "女儿";
  return child.sex === "男" ? "儿子" : "女儿";
}

export function pregnancyProgress(p: Pregnancy, day: number, totalDays: number): { elapsed: number; total: number; percent: number; remaining: number } {
  const total = Math.max(1, totalDays);
  const elapsed = Math.max(0, Math.min(total, day - p.conceivedDay));
  return { elapsed, total, percent: Math.round((elapsed / total) * 100), remaining: Math.max(0, p.dueDay - day) };
}
