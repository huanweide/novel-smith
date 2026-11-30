/**
 * 故事线 · 树 / 时间轴 / 线索集 / 因果链
 *
 * 「能抄的直接抄」：进度、分组、因果链、事件去重采纳、完结回填，
 * 全部**直接 import 小说模式的纯函数**，不重写、不产生第二份真相：
 *   · computeStorylineProgress / groupStorylinesByMain / sortChildrenByStatusThenOrder / buildCausalChain
 *     ← src/lib/storyline-progress.ts
 *   · completeStorylineElements / MAIN_ELEMENT_KEYS / SIDE_ELEMENT_KEYS
 *     ← src/core/storyline/complete.ts
 *   · computePlotEventAdoptions ← src/core/pipeline/plot-event.ts
 *
 * 游戏本特有的只有一件事：**故事线由已发生的事自动长出来**。
 * 不预生成主线任务（那等于给玩家派活，违反「受限永远低于自由」），
 * 只在第一次真的发生事情时建一条「眼前这条路」作为主线，之后把里程碑挂上去。
 *
 * 纯函数，零 LLM。
 */

import { completeStorylineElements, MAIN_ELEMENT_KEYS, SIDE_ELEMENT_KEYS } from "@/core/storyline/complete";
import { computePlotEventAdoptions } from "@/core/pipeline/plot-event";
import {
  buildCausalChain,
  computeStorylineProgress,
  groupStorylinesByMain,
  sortChildrenByStatusThenOrder,
} from "@/lib/storyline-progress";
import type {
  SagaEventKind,
  SagaLineEvent,
  SagaLineOrigin,
  SagaLineType,
  SagaLineVisibility,
  SagaStoryline,
} from "./types";

export {
  computeStorylineProgress,
  groupStorylinesByMain,
  sortChildrenByStatusThenOrder,
  buildCausalChain,
  completeStorylineElements,
  MAIN_ELEMENT_KEYS,
  SIDE_ELEMENT_KEYS,
};

/** 自动主线的固定 id：一本游戏本最多一条自动主线，玩家可另建 */
export const AUTO_MAIN_ID = "sl_auto_main";

export function ensureAutoMain(storylines: SagaStoryline[], round: number): {
  storylines: SagaStoryline[];
  created: boolean;
} {
  const list = storylines || [];
  if (list.some((s) => s.id === AUTO_MAIN_ID)) return { storylines: list, created: false };
  const main: SagaStoryline = {
    id: AUTO_MAIN_ID,
    type: "main",
    parentId: null,
    title: "眼前这条路",
    description: "从你踏进这个世界开始，走过的事自会长成一条线。",
    status: "active",
    order: -1,
    // 主线三要素，结局不预填
    sevenElements: { origin: "", process: "", result: "" },
    events: [],
    createdRound: round,
    updatedRound: round,
    visibility: "open",
    origin: "auto",
  };
  return { storylines: [main, ...list], created: true };
}

/** 当前该往哪条线挂事件：活跃主线 > 任意主线 > 建自动主线 */
export function targetLine(storylines: SagaStoryline[], round: number): {
  storylines: SagaStoryline[];
  line: SagaStoryline;
} {
  const ensured = ensureAutoMain(storylines, round);
  const mains = ensured.storylines.filter((s) => s.type === "main");
  const line = mains.find((s) => s.status === "active") || mains[0] || ensured.storylines[0];
  return { storylines: ensured.storylines, line };
}

/** 时间轴下一位（浮点，便于插序；抄 StorylineEvent.position） */
export function nextPosition(events: SagaLineEvent[]): number {
  return (events || []).reduce((m, e) => Math.max(m, e.position || 0), 0) + 1;
}

/**
 * 一条线的"锚词"（2026-11-29）：把标题切成能被人读出来的词。
 *
 * 中文没有空格，这里不引分词库——只用二字滑窗 + 停用词表，够用且可解释：
 * 玩家开一条「盐铁改制」，之后事件里出现「盐铁」就能自己挂上去。
 * 停用词必须挡掉「眼前/这条/自己」这类：否则一句话能把所有事件拽进同一条线。
 */
const ANCHOR_STOP = new Set([
  "眼前", "这条", "那条", "一条", "这条", "他们", "我们", "你们", "自己",
  "什么", "这个", "那个", "一个", "事情", "故事", "路上", "的路", "之后", "之前",
]);

export function lineAnchors(title: string): string[] {
  const t = (title || "").replace(/[·・、，,。:：;；（）()\[\]【】「」『』"'《》\s]/g, "");
  if (t.length < 2) return [];
  const out = new Set<string>();
  // 完整标题（三字以上）当然要留；两字标题本身就是锚词
  if (t.length >= 2) out.add(t);
  // 只取首二字与末二字：中文名词的中心词基本在这两头。
  // 不做全滑窗——「自己的事」会切出「己的」「的事」这种虚词对，一句话能把事件全拽走。
  if (t.length > 2) {
    const head = t.slice(0, 2);
    const tail = t.slice(-2);
    if (!ANCHOR_STOP.has(head)) out.add(head);
    if (!ANCHOR_STOP.has(tail)) out.add(tail);
  }
  return Array.from(out);
}

/**
 * 这一件事该挂到哪条线（零模型）。
 *
 * 判据：命中某条线的锚词最多者胜，且至少 2 分（完整标题命中算 4 分，二字词 2 分）。
 * 一条都不沾 → 挂自动主线「眼前这条路」。
 *
 * 为什么二字词也算满分：玩家开一条「盐铁改制」，事件里通常只出现「盐铁使」——
 * 要求完整标题命中，等于这条线永远吃不到事。锚词只取首/末二字，噪声已经掐在源头。
 *
 * 为什么不派给 LLM：这是**归档**动作，每轮都发生；一次错挂比不挂更坏，
 * 而锚词命中这件事玩家看得懂、也能通过改标题纠正。
 */
export function pickLineFor(
  storylines: SagaStoryline[],
  round: number,
  text: string,
): { storylines: SagaStoryline[]; line: SagaStoryline } {
  const body = (text || "").trim();
  if (!body) return targetLine(storylines, round);
  const ensured = ensureAutoMain(storylines, round);
  const candidates = ensured.storylines.filter((s) => s.status === "active" && s.id !== AUTO_MAIN_ID);
  let best: SagaStoryline | null = null;
  let bestScore = 0;
  for (const line of candidates) {
    let score = 0;
    for (const a of lineAnchors(line.title)) {
      if (!body.includes(a)) continue;
      score += a.length >= 3 ? 4 : 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  if (best && bestScore >= 2) return { storylines: ensured.storylines, line: best };
  return targetLine(ensured.storylines, round);
}

/**
 * 把本轮真实发生的大事采纳进时间轴。
 * 去重靠 `computePlotEventAdoptions`（同 round 同标题不重复、跳过项不占位）。
 * 返回新增事件，供浮体与因果链使用。
 *
 * 2026-11-29 改：不再"全挂一条主线"，逐条按锚词选线。
 */
export function adoptMilestones(
  storylines: SagaStoryline[],
  round: number,
  milestones: Array<{ title: string; kind?: SagaEventKind; tag?: string; content?: string }>,
): { storylines: SagaStoryline[]; added: SagaLineEvent[] } {
  if (!milestones || milestones.length === 0) return { storylines, added: [] };
  const ref = `round_${round}`;
  let next = storylines;
  const added: SagaLineEvent[] = [];

  for (const m of milestones) {
    const picked = pickLineFor(next, round, `${m.title} ${m.content || ""} ${m.tag || ""}`);
    next = picked.storylines;
    const line = picked.line;
    const adoption = computePlotEventAdoptions({
      plotEvents: [m.title],
      existingEvents: line.events.map((e) => ({ title: e.title, sourceRefs: e.sourceRefs })),
      nodeId: ref,
      startPosition: nextPosition(line.events) - 1,
    });
    if (adoption.adoptedCount === 0) continue;
    for (const e of adoption.toCreate) {
      added.push({
        id: `ev_${round}_${added.length}_${e.position}`,
        kind: m.kind === "CLUE" ? "CLUE" : "MILESTONE",
        tag: m.tag || "",
        title: e.title,
        content: m.content || e.content,
        position: e.position,
        role: "advance" as const,
        round,
        sourceRefs: e.sourceRefs,
      });
    }
    const fresh = adoption.toCreate.length ? added.slice(-adoption.toCreate.length) : [];
    next = next.map((s) =>
      s.id === line.id ? { ...s, events: [...s.events, ...fresh], updatedRound: round } : s,
    );
  }

  return { storylines: next, added };
}

/** 追加一条线索（CLUE 不进因果链、不参与要素提炼，抄 StorylineWorkbench 的线索集语义） */
export function addClue(
  storylines: SagaStoryline[],
  lineId: string,
  round: number,
  clue: { tag?: string; content: string },
): { storylines: SagaStoryline[]; added: SagaLineEvent | null } {
  const content = (clue.content || "").trim().slice(0, 300);
  if (!content) return { storylines, added: null };
  const line = (storylines || []).find((s) => s.id === lineId);
  if (!line) return { storylines, added: null };
  if (line.events.some((e) => e.kind === "CLUE" && e.content === content)) {
    return { storylines, added: null };
  }
  const ev: SagaLineEvent = {
    id: `clue_${round}_${line.events.length}`,
    kind: "CLUE",
    tag: (clue.tag || "").trim().slice(0, 60),
    title: "",
    content,
    position: nextPosition(line.events),
    round,
    sourceRefs: [{ type: "player", ref: `round_${round}` }],
  };
  return {
    storylines: storylines.map((s) => (s.id === lineId ? { ...s, events: [...s.events, ev], updatedRound: round } : s)),
    added: ev,
  };
}

/** 主线汇聚自身 + 所有子支线的 CLUE（抄 useStorylineWorkbench 的 aggregatedClues） */
export function aggregatedClues(storylines: SagaStoryline[], lineId: string): Array<SagaLineEvent & { from: string }> {
  const line = (storylines || []).find((s) => s.id === lineId);
  if (!line) return [];
  const lines = line.type === "main"
    ? [line, ...storylines.filter((s) => s.parentId === line.id)]
    : [line];
  return lines
    .flatMap((s) => s.events.filter((e) => e.kind === "CLUE").map((e) => ({ ...e, from: s.title })))
    .sort((a, b) => a.position - b.position);
}

/** 时间轴视图：排除 CLUE，按 position 升序（先发生 → 后导致） */
export function timelineOf(line: SagaStoryline): SagaLineEvent[] {
  return (line?.events || []).filter((e) => e.kind !== "CLUE").sort((a, b) => a.position - b.position);
}

/** 完结一条线：按类型回填三/七要素，结局不预填，已填不覆盖 */
export function completeLine(
  storylines: SagaStoryline[],
  lineId: string,
  round: number,
): SagaStoryline[] {
  return (storylines || []).map((s) => {
    if (s.id !== lineId) return s;
    const children = s.type === "main"
      ? storylines.filter((c) => c.parentId === s.id).flatMap((c) => c.events)
      : [];
    const sevenElements = completeStorylineElements(
      s.type as SagaLineType,
      s.sevenElements,
      s.events,
      children,
    );
    return { ...s, status: "completed", sevenElements, updatedRound: round };
  });
}

/** 切换主线/支线时清理另一套要素残留（抄 stripElements，防要素串味） */
export function switchLineType(storylines: SagaStoryline[], lineId: string, type: SagaLineType): SagaStoryline[] {
  const allowed = type === "main" ? MAIN_ELEMENT_KEYS : SIDE_ELEMENT_KEYS;
  return (storylines || []).map((s) => {
    if (s.id !== lineId) return s;
    const cleaned: Record<string, string> = {};
    for (const k of allowed) cleaned[k] = s.sevenElements?.[k] || "";
    return { ...s, type, sevenElements: cleaned, parentId: type === "main" ? null : s.parentId ?? null };
  });
}

/** 新建一条故事线（玩家自己开，或 AI 草稿确认后落库；不写死内容，不派任务） */
export function createLine(
  storylines: SagaStoryline[],
  input: {
    title: string;
    type: SagaLineType;
    description?: string;
    parentId?: string;
    /** 明线（默认）/ 暗线：暗线只有上帝视角看得见 */
    visibility?: SagaLineVisibility;
    origin?: SagaLineOrigin;
    /** AI 草稿带来的要素（只收该类型允许的键；结局永远不预填） */
    elements?: Record<string, string>;
    /** 涉及人物（专名） */
    cast?: string[];
    /** 发展脉络：还没发生的规划节拍 */
    beats?: Array<{ title: string; content?: string }>;
  },
  round: number,
): { storylines: SagaStoryline[]; line: SagaStoryline | null } {
  const title = (input.title || "").trim().slice(0, 120);
  if (!title) return { storylines, line: null };
  /**
   * 建线前先把自动主线补齐（2026-11-29）。
   * 不补的话，玩家在"还没跑过任何一轮"的新本上开第一条线，会得到一条
   * `parentId` 指向不存在主线的孤儿旁线——界面显示「明线 0 主线 · 1 旁线」，
   * 读起来像哪里坏了。
   */
  const ensured = ensureAutoMain(storylines, round).storylines;
  // 同轮连开两条时，用已有条数做后缀，避免 id 撞车（撞了会被 dedupe 丢掉一条）
  const id = `sl_${round}_${ensured.length}`;
  const type: SagaLineType = input.type === "main" ? "main" : "side";
  /**
   * 要素：只收这套类型允许的键，**结局（ending）永远留空**。
   * 用户在第一条路里要的是「大致故事线、要素、发展脉络」，不是把结局先写好——
   * 结局被写死，后面的正文就只剩演一遍。
   */
  const allowedKeys = type === "main" ? MAIN_ELEMENT_KEYS : SIDE_ELEMENT_KEYS;
  const sevenElements: Record<string, string> = {};
  for (const k of allowedKeys) {
    sevenElements[k] = String(input.elements?.[k] || "").trim().slice(0, 300);
  }
  if (type === "side") sevenElements.ending = "";
  const cast = Array.from(
    new Set((input.cast || []).map((n) => String(n || "").trim().slice(0, 20)).filter(Boolean)),
  ).slice(0, 8);
  const beats = (input.beats || [])
    .map((b) => ({
      title: String(b?.title || "").trim().slice(0, 80),
      ...(String(b?.content || "").trim() ? { content: String(b.content).trim().slice(0, 200) } : {}),
    }))
    .filter((b) => b.title)
    .slice(0, 6);
  const line: SagaStoryline = {
    id,
    type,
    parentId: type === "main" ? null : input.parentId || AUTO_MAIN_ID,
    title,
    description: (input.description || "").trim().slice(0, 500),
    status: "active",
    order: ensured.length,
    sevenElements,
    events: [],
    createdRound: round,
    updatedRound: round,
    visibility: input.visibility === "hidden" ? "hidden" : "open",
    origin: input.origin || "player",
    ...(cast.length ? { cast } : {}),
    ...(beats.length ? { beats } : {}),
  };
  return { storylines: [...ensured, line], line };
}

/**
 * 把「AI 填清楚」的结果并进一条已有的线（2026-11-29）。
 *
 * 用户原话：「故事线 有ai填充的ui 能够把故事填充清楚 而不是单独建立个标题」。
 *
 * 语义是**补空白**，不是覆盖：
 *   · 描述、要素：已有的一个字都不动（玩家可能自己改过）；
 *   · 人物：合并去重；
 *   · 发展脉络：已经有就不动（那是玩家看过的规划，不能每点一次就换一套）；
 *   · 结局永远不写。
 * 返回 fill 了哪些字段，界面才能说清「到底补了什么」，而不是点了没反应。
 */
export function mergeLineDetail(
  storylines: SagaStoryline[],
  lineId: string,
  detail: {
    description?: string;
    elements?: Record<string, string>;
    cast?: string[];
    beats?: Array<{ title: string; content?: string }>;
  },
  round: number,
): { storylines: SagaStoryline[]; filled: string[] } {
  const filled: string[] = [];
  const next = (storylines || []).map((s) => {
    if (s.id !== lineId) return s;
    const before = s;
    let description = s.description;
    if (!description.trim() && detail.description?.trim()) {
      description = detail.description.trim().slice(0, 500);
      filled.push("描述");
    }
    const allowed = (s.type === "main" ? MAIN_ELEMENT_KEYS : SIDE_ELEMENT_KEYS) as readonly string[];
    const sevenElements: Record<string, string> = { ...(s.sevenElements || {}) };
    for (const k of allowed) {
      if (k === "ending") continue;
      const cur = (sevenElements[k] || "").trim();
      const add = (detail.elements?.[k] || "").trim();
      if (!cur && add) {
        sevenElements[k] = add.slice(0, 300);
        filled.push(k);
      }
    }
    const cast = Array.from(
      new Set([...(s.cast || []), ...(detail.cast || [])].map((n) => String(n || "").trim()).filter(Boolean)),
    ).slice(0, 8);
    if (cast.length > (s.cast || []).length) filled.push("人物");
    const beats = (s.beats || []).length
      ? (s.beats || [])
      : (detail.beats || [])
          .map((b) => ({
            title: String(b?.title || "").trim().slice(0, 80),
            ...(String(b?.content || "").trim() ? { content: String(b.content).trim().slice(0, 200) } : {}),
          }))
          .filter((b) => b.title)
          .slice(0, 6);
    if (!(s.beats || []).length && beats.length) filled.push("脉络");
    return {
      ...s,
      description,
      sevenElements,
      cast,
      beats,
      // 真补了东西才抬 updatedRound；否则会打乱「最近更新」的排序
      updatedRound: filled.length ? round : before.updatedRound,
    };
  });
  return { storylines: next, filled };
}

/**
 * 他过日子长出来的暗线（2026-11-29）。
 *
 * 用户原话：「支线不一定与主角有关……可能是暗线，只会默默出结果，
 * 可能主角一直不知道，已经结束皇子已经夺权成功了」。
 *
 * 每个在自己过日子的人一条线：`type=side`、`visibility=hidden`、`origin=npc`。
 * 他的章进这条线的时间轴——不是"给玩家派任务"，是**让世界有账可查**。
 * 玩家（非上帝视角）看不到；上帝视角打开「故事」页能看见这些线各自走到哪了。
 */
export function noteNpcChapter(
  storylines: SagaStoryline[],
  input: { name: string; title: string; text: string; round: number },
  round: number,
): { storylines: SagaStoryline[]; added: boolean } {
  const name = (input.name || "").trim().slice(0, 20);
  const text = (input.text || "").trim();
  if (!name || !text) return { storylines, added: false };
  const ensured = ensureAutoMain(storylines, round).storylines;
  const id = `sl_npc_${name}`;
  const existing = ensured.find((s) => s.id === id);
  const title = (input.title || "").trim().slice(0, 60) || `第${round}轮`;

  if (existing) {
    // 同一章重复写回不叠事件
    if (existing.events.some((e) => e.round === round && e.title === title)) {
      return { storylines: ensured, added: false };
    }
    const ev: SagaLineEvent = {
      id: `ev_npc_${round}_${existing.events.length}`,
      kind: "EVENT",
      tag: name,
      title,
      content: text.slice(0, 200),
      position: nextPosition(existing.events),
      role: "advance",
      round,
      sourceRefs: [{ type: "npc", ref: name }],
    };
    return {
      storylines: ensured.map((s) =>
        s.id === id ? { ...s, events: [...s.events, ev], updatedRound: round } : s,
      ),
      added: true,
    };
  }

  const line: SagaStoryline = {
    id,
    type: "side",
    parentId: AUTO_MAIN_ID,
    title: `${name}那条路`,
    description: "他自己在过的那条线——主角未必知道。",
    status: "active",
    order: ensured.length,
    sevenElements: {},
    events: [
      {
        id: `ev_npc_${round}_0`,
        kind: "EVENT",
        tag: name,
        title,
        content: text.slice(0, 200),
        position: 1,
        role: "advance",
        round,
        sourceRefs: [{ type: "npc", ref: name }],
      },
    ],
    createdRound: round,
    updatedRound: round,
    visibility: "hidden",
    origin: "npc",
  };
  return { storylines: [...ensured, line], added: true };
}
