/**
 * 故事线草稿（2026-11-29）· 学了小说模式那一套，但只学一半
 *
 * 小说模式（`src/core/storyline/generate.ts` + `/api/storylines/generate`）：
 *   项目总纲 + 角色卡 + 世界书 + 已有线 → LLM 出 JSON → **先出草稿不落库**
 *   （shouldCommit=false）→ 前端中间态可改 → 玩家确认才写进 Storyline 表。
 *   已有活跃主线时只允许生成支线，小事件不许单独开线。
 *
 * 游戏本照抄的是：**草稿 → 确认 → 落库**这条链，以及"已有线就别重复"。
 * 不照抄的是两件事：
 *   ① 小说里每条线都服务主角主线；游戏本允许「与主角无关的暗线」——
 *      主角可能一辈子不知道，但它照样在推进、照样出结果（用户原话）。
 *   ② 小说拿"作品设定"当输入；游戏本拿**已经发生的事**当输入（编年 + 已有线 + 世界卡）。
 *
 * 2026-11-29 第二次扩（用户：「我给提示词，比如构建一条暗线，京城皇权争夺，
 * 然后 LLM 填充完整——不直接给结局，而是给出大致故事线、要素、涉及人物、发展脉络」）：
 * 草稿不再只有「标题 + 一句话」，而是多带 cast（涉及人物）、elements（要素）、
 * beats（发展脉络）。**结局仍然不写**：写了结局，后面的正文就只剩演一遍。
 *
 * 纯函数 + 一次 LLM 调用，不碰 prisma，便于单测 mock。
 */

import { completeText } from "@/core/llm/client";
import { parseAIJson } from "@/lib/json-parser";
import { MAIN_ELEMENT_KEYS, SIDE_ELEMENT_KEYS } from "@/core/storyline/complete";
import type { SagaChronicleEntry, SagaLineBeat, SagaStoryline } from "./types";

export type LineDraftType = "main" | "side";
export type LineDraftVisibility = "open" | "hidden";

export interface LineDraft {
  title: string;
  description: string;
  type: LineDraftType;
  visibility: LineDraftVisibility;
  /** 涉及人物（专名，3-6 个） */
  cast: string[];
  /** 要素：按 type 取对应那套，结局永不出现 */
  elements: Record<string, string>;
  /** 发展脉络：3-6 步走向，不是已发生事件 */
  beats: SagaLineBeat[];
}

export const MAX_DRAFTS = 4;
/** 要素中文名，只给提示词用（与工作台的 ELEMENT_LABELS 同义，但不 import 组件层） */
const ELEMENT_HINT: Record<string, string> = {
  origin: "起因",
  process: "经过",
  result: "结果",
  desire: "欲望",
  obstacle: "阻碍",
  action: "行动",
  twist: "意外",
  turn: "转折",
};

const SYSTEM = `你是开放世界叙事的记账人，不是编剧。你的任务是：根据这部游戏本已经发生的事，提出几条"可以记成故事线"的线索，供作者挑选。

【线是什么】
一条线 = 一件正在发生、会持续产生影响的事。它有自己的走向和结果，不是一串任务。
每条线要交四样东西：要素、涉及人物、发展脉络、一句话说清它在赌什么。

【六条铁律】
1. **线不是任务**。绝不写"主角应该去做什么"，只写"什么事正在发生 / 已经发生"。
2. **允许与主角无关**。皇朝太子选拔、盐铁改制、某家商号内斗——主角可以一辈子不知道，但它照样在推进。这类线标 visibility="hidden"（暗线）。
3. **暗线只出结果，不剧透**。description 写这条线在赌什么、眼下走到哪一步，不写"主角将来会发现"。
4. **不写结局**。结局由故事自己长出来：elements 里不许出现 ending 这个键；beats 写"还会怎么走"，不写"最后谁赢了"。
5. **人物只用专名**。cast 里写"萧照野""裴无咎"这种名字，不写"主角""皇帝""某人"。
6. **发展脉络是走向，不是已发生的事**。beats 每条一句话，3-6 条，按先后顺序；已经在正文里发生过的不要再当 beat 写。

【命名与去重】
- title 是四到八个字的名词短语（「盐铁改制」「东宫易储」「北门那把钥匙」），不是句子，不带标点。
- 已有线不许重复；同一件事不要拆成两条。
- 小事件（一次对话、一次赶路、一次发现）不要单独开线——那是时间轴上的节点。

【要素怎么写】
- 主线（type="main"）：origin 起因 / process 经过 / result 眼下结果。
- 旁线（type="side"）：desire 谁想要什么 / obstacle 挡着什么 / action 在做什么 / result 眼下结果 / twist 意外 / turn 转折。
- 只写已经站得住的，没把握的字段直接省略（宁可空着，不要编）。

【输出格式——纯 JSON】
{"lines":[{"title":"...","description":"一句话说清这条线在赌什么","type":"main"|"side","visibility":"open"|"hidden","cast":["专名"],"elements":{"desire":"...","obstacle":"..."},"beats":["第一步会怎么走","第二步会怎么走"]}]}`;

export function buildLineDraftPrompt(input: {
  sagaTitle: string;
  synopsis?: string;
  playerName?: string;
  chapterIndex: number;
  round: number;
  existing: SagaStoryline[];
  chronicle: SagaChronicleEntry[];
  worldTitles: string[];
  /** 玩家自己写的要求（"构建一条暗线，京城皇权争夺"） */
  brief?: string;
  /** 想要几条（1-4） */
  count?: number;
}): { system: string; prompt: string } {
  const count = Math.min(MAX_DRAFTS, Math.max(1, input.count ?? 3));
  const existing = (input.existing || []).filter((s) => s.id !== "sl_auto_main");
  const recent = (input.chronicle || []).slice(-6);

  const prompt = `【这部游戏本】
名称：${input.sagaTitle || "未命名"}
总纲：${(input.synopsis || "").slice(0, 600) || "（没写总纲）"}
主角：${input.playerName || "未定"}
进度：第 ${input.chapterIndex + 1} 章 · 第 ${input.round} 轮

【已经有的线——${existing.length} 条（不要重复，也不要换个说法重开）】
${existing.length
    ? existing.map((s) => {
        const bits = [
          `[${s.type === "main" ? "主线" : "旁线"}${s.visibility === "hidden" ? "·暗" : ""}] ${s.title}`,
          s.description || "",
          s.cast?.length ? `人物：${s.cast.join("、")}` : "",
          s.beats?.length ? `已规划：${s.beats.map((b) => b.title).join(" → ")}` : "",
        ].filter(Boolean);
        return `- ${bits.join("｜")}`;
      }).join("\n")
    : "（还没有）"}

【最近发生的事——按章序】
${recent.length
    ? recent.map((c) => `第${c.chapterIndex + 1}章《${c.chapterTitle}》：${c.summary}`).join("\n")
    : "（还没写下什么）"}

【世界里的东西（只作取材，不必全用）】
${(input.worldTitles || []).slice(0, 24).join("、") || "（空）"}

【作者的要求】
${(input.brief || "").trim() || "没有特别要求——按已经发生的事，提出最值得记成线的几件。"}

请提出 ${count} 条线。每条都要有：要素、涉及人物、3-6 步发展脉络。
${(input.brief || "").trim()
    ? "作者已经点明要什么，照他的要求写；他没说的部分再自己补。"
    : "其中至少一条要与主角无关（主角可能不知道），标 visibility=\"hidden\"。"}
只输出 JSON。`;

  return { system: SYSTEM, prompt };
}

/** 解析 LLM 输出：坏一条丢一条，不让整批失败 */
export function parseLineDrafts(raw: string, limit = MAX_DRAFTS): LineDraft[] {
  let parsed: any;
  try {
    parsed = parseAIJson(raw);
  } catch {
    return [];
  }
  const lines = Array.isArray(parsed?.lines) ? parsed.lines : [];
  const out: LineDraft[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const title = String(l?.title || "").trim().replace(/[。，、；;,.]/g, "").slice(0, 16);
    if (title.length < 2 || seen.has(title)) continue;
    seen.add(title);
    const type: LineDraftType = l?.type === "main" ? "main" : "side";
    /**
     * 要素只收这套类型允许的键，**ending 直接丢**：
     * 模型很爱补一句"最终谁赢了"——那不是要素，是把结局提前写死。
     */
    const allowed = type === "main" ? MAIN_ELEMENT_KEYS : SIDE_ELEMENT_KEYS;
    const elements: Record<string, string> = {};
    if (l?.elements && typeof l.elements === "object") {
      for (const k of allowed) {
        if (k === "ending") continue;
        const v = String((l.elements as any)[k] || "").trim().slice(0, 300);
        if (v) elements[k] = v;
      }
    }
    const castRaw: string[] = (Array.isArray(l?.cast) ? l.cast : [])
      .map((n: unknown) => String(n || "").trim().slice(0, 20))
      .filter(Boolean);
    const cast = Array.from(new Set(castRaw)).slice(0, 8);
    const beats: SagaLineBeat[] = (Array.isArray(l?.beats) ? l.beats : [])
      .map((b: any) => {
        if (typeof b === "string") return { title: b.trim().slice(0, 80) };
        return {
          title: String(b?.title || "").trim().slice(0, 80),
          ...(String(b?.content || "").trim() ? { content: String(b.content).trim().slice(0, 200) } : {}),
        };
      })
      .filter((b: SagaLineBeat) => b.title)
      .slice(0, 6);
    out.push({
      title,
      description: String(l?.description || "").trim().slice(0, 200),
      type,
      visibility: l?.visibility === "hidden" ? "hidden" : "open",
      cast,
      elements,
      beats,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 给草稿卡显示一句要素摘要（空要素不占位） */
export function elementSummary(d: Pick<LineDraft, "elements">): string {
  const parts = Object.entries(d.elements || {})
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${ELEMENT_HINT[k] || k}：${v}`);
  return parts.join(" · ");
}

/** 一次调用出草稿；失败返回空数组（界面照实说"没想出来"，不编） */
export async function draftStorylines(input: Parameters<typeof buildLineDraftPrompt>[0]): Promise<LineDraft[]> {
  const { system, prompt } = buildLineDraftPrompt(input);
  try {
    // 要素 + 人物 + 脉络比原来只出标题长得多，1600 不够会被截断成坏 JSON
    const raw = await completeText(system, prompt, { maxTokens: 2200, temperature: 0.7 });
    return parseLineDrafts(raw);
  } catch {
    return [];
  }
}

// ─── 第二条：把「只有标题的线」填清楚（2026-11-29 用户）──────────
//
// 用户原话：「故事线 有ai填充的ui 能够把故事填充清楚 而不是单独建立个标题」。
//
// 判据：一条线可能来自玩家顺手打的一个名字、引擎自己长出来的统计线、NPC 的暗线——
// 它们只有一个标题，工作台点开是七个「待长出来」。这里让 AI 基于**已经发生的事**
// 把它补成一条完整的线；补的是空白，不是另起一条。

export interface LineDetailDraft {
  description: string;
  cast: string[];
  elements: Record<string, string>;
  beats: SagaLineBeat[];
}

const DETAIL_SYSTEM = `你是开放世界叙事的记账人。账本里已经有了这条线，但它现在只有名字（也许还有一句话、几条已经发生的事）。请把它补成一条读得懂的线。

【补什么】
1. 一句话说清这条线在赌什么（description）。
2. 要素：按线型给（主线 origin/process/result；旁线 desire/obstacle/action/result/twist/turn）。
3. 涉及人物：cast 里写专名（这条线牵扯到的具体人）。
4. 发展脉络：3-6 步，**接在已经发生的事之后**，写"还会怎么走"。

【四条铁律】
- **不写结局**：不允许出现 ending 键，也不要在 beats 里写"最后谁赢了"。
- **不改已经发生的事**：时间轴里写过的事就是事实，element 要建立在它上面。
- **没把握的字段就省略**：宁可空着，不要编。
- **不派任务**：写"什么事在发生"，不写"主角应该去做什么"。

【输出格式——纯 JSON】
{"description":"...","cast":["专名"],"elements":{"desire":"..."},"beats":["第一步会怎么走","第二步会怎么走"]}`;

export function buildLineDetailPrompt(input: {
  sagaTitle: string;
  synopsis?: string;
  playerName?: string;
  round: number;
  line: SagaStoryline;
  chronicle: SagaChronicleEntry[];
  worldTitles: string[];
  /** 玩家额外要求（可空）："往皇权争夺上写" */
  brief?: string;
}): { system: string; prompt: string } {
  const line = input.line;
  const recent = (input.chronicle || []).slice(-4);
  const events = (line.events || []).filter((e) => e.kind !== "CLUE").slice(-8);
  const existingElements = Object.entries(line.sevenElements || {})
    .filter(([, v]) => !!v)
    .map(([k, v]) => `  ${ELEMENT_HINT[k] || k}：${v}`)
    .join("\n") || "  （还是空的）";

  const prompt = `【这部游戏本】
名称：${input.sagaTitle || "未命名"}
总纲：${(input.synopsis || "").slice(0, 500) || "（没写总纲）"}
主角：${input.playerName || "未定"}
进度：第 ${input.round} 轮

【要补的这条线】
标题：${line.title}
线型：${line.type === "main" ? "主线" : "旁线"}${line.visibility === "hidden" ? "（暗线：主角不知道，别写成他该知道）" : ""}
现在的一句话：${line.description || "（没有）"}
已有要素：
${existingElements}
已经发生的事（按先后）：
${events.length ? events.map((e) => `  · ${e.title || e.content}`).join("\n") : "  （还没有事件，只有名字）"}
${line.cast?.length ? `已知涉及人物：${line.cast.join("、")}` : ""}

【最近几章】
${recent.length ? recent.map((c) => `第${c.chapterIndex + 1}章《${c.chapterTitle}》：${c.summary}`).join("\n") : "（还没写下什么）"}

【世界里的东西（只作取材）】
${(input.worldTitles || []).slice(0, 20).join("、") || "（空）"}

${(input.brief || "").trim() ? `【作者额外要求】\n${(input.brief || "").trim()}\n` : ""}
请把这条线补清楚。已有要素只补空白，不要改已经写下的事实。只输出 JSON。`;

  return { system: DETAIL_SYSTEM, prompt };
}

/** 解析「填充一条线」的结果：坏字段丢，不让整条失败；ending 永不出现 */
export function parseLineDetail(raw: string, type: "main" | "side"): LineDetailDraft | null {
  let parsed: any;
  try {
    parsed = parseAIJson(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const allowed = type === "main" ? MAIN_ELEMENT_KEYS : SIDE_ELEMENT_KEYS;
  const elements: Record<string, string> = {};
  if (parsed.elements && typeof parsed.elements === "object") {
    for (const k of allowed) {
      if (k === "ending") continue;
      const v = String((parsed.elements as any)[k] || "").trim().slice(0, 300);
      if (v) elements[k] = v;
    }
  }
  const castRaw: string[] = (Array.isArray(parsed.cast) ? parsed.cast : [])
    .map((n: unknown) => String(n || "").trim().slice(0, 20))
    .filter(Boolean);
  const beats: SagaLineBeat[] = (Array.isArray(parsed.beats) ? parsed.beats : [])
    .map((b: any) => {
      if (typeof b === "string") return { title: b.trim().slice(0, 80) };
      return {
        title: String(b?.title || "").trim().slice(0, 80),
        ...(String(b?.content || "").trim() ? { content: String(b.content).trim().slice(0, 200) } : {}),
      };
    })
    .filter((b: SagaLineBeat) => b.title)
    .slice(0, 6);
  const description = String(parsed.description || "").trim().slice(0, 300);
  if (!description && !Object.keys(elements).length && !castRaw.length && !beats.length) return null;
  return { description, cast: Array.from(new Set(castRaw)).slice(0, 8), elements, beats };
}

export async function draftLineDetail(
  input: Parameters<typeof buildLineDetailPrompt>[0],
): Promise<LineDetailDraft | null> {
  const { system, prompt } = buildLineDetailPrompt(input);
  try {
    const raw = await completeText(system, prompt, { maxTokens: 1400, temperature: 0.6 });
    return parseLineDetail(raw, input.line.type);
  } catch {
    return null;
  }
}
