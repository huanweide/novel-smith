/**
 * 文风注入（唯一组装入口）——小说模式与游戏模式共用。
 *
 * ## 2026-12-12 合并背景（用户令「完全同步让二者」）
 *
 * 此前有两份顺序不同的组装：
 *   · 小说侧 `buildStyleBlocks`：模板 → 禁用词 → 笔记 → 节奏 → 对白（**不读 StyleCard、
 *     不读自定义条目**）；
 *   · 游戏侧 `narrative-style.renderNarrativeStyleText`：模板 → 量化规格 → 描述 →
 *     禁用 → 笔记 → 节奏 → 对白（最全的一份）。
 *
 * 结果是同一个项目，游戏里文风「全套生效」，写小说只吃模板那一段散文——用户原话
 * 「自定义风格没有同步游戏模式的改动」。两份实现必然漂移，所以这里只留一份：
 * 组合顺序以更全的那份为准，游戏侧改为调本函数。
 *
 * ## 层级（酒馆 depth 语义，两模式同一套）
 *   system → 系统提示词末尾（长期基调，离本轮指令最远）
 *   depth2 → 系统提示词前段（系统上下文，放在世界观之前）
 *   depth1 → 撰写指令上方
 *   depth0 → 正文前强效（离生成最近，影响最大）
 *
 * 小说侧 depth 0/1/2 通过 `forcedLore` 里的伪词条进入 `assemblePrompt` 既有分块，
 * 不新增 Prisma 列、不改 engine.ts。游戏侧由 `injectNarrativeStyle` 落到两条消息。
 */

import { getTemplate } from "@/core/templates";
import type { PromptContext } from "@/core/types";
import {
  formatStyleDescription,
  formatStyleSpec,
  normalizeCustomStyleEntries,
  renderCustomStyleEntry,
  type CustomStyleEntry,
  type EntryLayer,
  type StyleCardLike,
} from "@/core/style-spec";

export const STYLE_LAYERS = ["system", "depth2", "depth1", "depth0"] as const;
export type StyleLayer = (typeof STYLE_LAYERS)[number];

export interface StyleSource {
  templateId?: string;
  customForbidden?: string[];
  customStyleNotes?: string;
  temperature?: number;
  /** 缺省＝system（保持老项目行为不变） */
  layer?: string;
  /** 项目文风卡：十二项量化规格的载体。套用工坊后不读它，用户只看到一段散文 */
  card?: StyleCardLike | null;
  /** 自定义提示词条目：JSON 或纯文本都收，每条自带标题与层级 */
  entries?: CustomStyleEntry[];
  /**
   * 战斗笔法（2026-12-12）：游戏侧四通道（攻/守/对话/正文）。
   * 小说模式没有「回合」，所以它按条件注入——写成「打斗/交锋场面专用」，
   * 非打斗段落明确忽略，不污染日常叙述。
   */
  battle?: Record<string, string> | null;
}

export interface StyleBlock {
  label: string;
  text: string;
}

export interface StyleInjectionResult {
  injectedSections: string[];
  effectiveTemp: number;
  effectiveTopP: number;
  targetWords?: number;
  /** 模板自带的禁用词——生产路由的禁用词检查器也要用，保持与提示词同一份 */
  forbiddenPatterns: string[];
  layer: StyleLayer;
  textLength: number;
  /** 主文风块数（不含自定义条目） */
  blocks: number;
  /** 自定义条目条数（按层分散注入） */
  entries: number;
  /** 战斗笔法是否进了提示词（界面据此显示「本场打斗有笔法」） */
  battleInjected: boolean;
}

/** 归一化层级：非法值一律回落 system，不让旧数据把注入弄丢 */
export function normalizeLayer(v: unknown): StyleLayer {
  return STYLE_LAYERS.includes(v as StyleLayer) ? (v as StyleLayer) : "system";
}

/**
 * 主文风块（模板 → 量化规格 → 描述 → 禁用词 → 笔记 → 节奏 → 对白）。
 *
 * 顺序为什么是这样：规格是硬约束（句长、配比、语气），描述是定性说明。
 * 顺序反了，模型会把描述当主调、把数字当注释。
 *
 * 去重：工坊套用时会把 styleDescription 拼进笔记（小说模式既有做法），
 * 若笔记已含该描述的开头，就不再单独出一块——同一段话念两遍，模型会加倍用力。
 */
export function buildStyleBlocks(src: StyleSource): StyleBlock[] {
  const template = src.templateId ? getTemplate(src.templateId) : undefined;
  const blocks: StyleBlock[] = [];

  if (template?.stylePrompt) {
    blocks.push({ label: `文风模板——${template.name}——最高优先级`, text: template.stylePrompt });
  }

  const spec = formatStyleSpec(src.card);
  if (spec) blocks.push({ label: "文风规格（量化）", text: spec });

  const desc = formatStyleDescription(src.card);
  const notes = (src.customStyleNotes || "").trim();
  if (desc && !(notes.length > 0 && notes.includes(desc.slice(0, 24)))) {
    blocks.push({ label: "文风描述", text: desc });
  }

  const forbidden = [...(template?.forbiddenPatterns || []), ...(src.customForbidden || [])];
  if (forbidden.length > 0) {
    blocks.push({
      label: "🚫 绝对禁用词/句式——以下表达不得出现在正文中",
      text: forbidden.map((p) => `- 禁止：${p}`).join("\n"),
    });
  }

  if (notes) blocks.push({ label: "作者风格笔记", text: notes });
  if (template?.pacingGuide) blocks.push({ label: "节奏指引", text: template.pacingGuide });
  if (template?.dialogueGuide) blocks.push({ label: "对话指引", text: template.dialogueGuide });

  return blocks;
}

/**
 * 战斗笔法块（四通道取两样）。
 *
 * 小说模式只收「正文」通道——它写的是打斗那几段怎么落笔；
 * 「攻/守」是回合制战斗的判定提示词，小说里没有回合，塞进去只会让模型以为在玩。
 */
export function buildBattleStyleBlocks(battle: Record<string, string> | null | undefined): StyleBlock[] {
  if (!battle || typeof battle !== "object") return [];
  const blocks: StyleBlock[] = [];
  const narrative = String(battle.narrative || "").trim();
  if (narrative) {
    blocks.push({
      label: "⚔️ 战斗场面笔法——只在写打斗/交锋时生效，非打斗段落忽略此条",
      text: narrative,
    });
  }
  const dialogue = String(battle.dialogue || "").trim();
  if (dialogue) {
    blocks.push({
      label: "⚔️ 交锋时的对白笔法——只在人物动手那一刻生效",
      text: dialogue,
    });
  }
  return blocks;
}

/** 把块拼成注入文本；同一格式用于 systemPrompt 与伪词条，确保两处读起来一样 */
export function renderStyleBlocks(blocks: StyleBlock[]): string {
  return blocks.map((b) => `【${b.label}】\n${b.text}`).join("\n\n");
}

/**
 * 自定义条目按层分桶（两模式共用）。
 * 同层里「主文风在后」——它是最新调过的那份，放得离生成更近。
 */
export function buildCustomEntryBuckets(entries: CustomStyleEntry[] | undefined): Record<EntryLayer, string[]> {
  const buckets: Record<EntryLayer, string[]> = { system: [], depth2: [], depth1: [], depth0: [] };
  for (const e of entries || []) {
    const t = renderCustomStyleEntry(e);
    if (t.trim()) buckets[e.layer].push(t);
  }
  return buckets;
}

/** 伪词条的固定 id：幂等替换与预览识别都靠它，不是数据库里的真实行 */
export const STYLE_ENTRY_ID = "__style_injection__";

/** 分层伪词条 id（同一层只保留一条，防止一次请求里重复 push） */
export function styleEntryIdFor(layer: EntryLayer): string {
  return `${STYLE_ENTRY_ID}:${layer}`;
}

/**
 * 注入到 PromptContext。调用方必须在 buildPromptContext / buildGenerationContext 之后、
 * assemblePrompt 之前调用——晚于 assemble 就只是改了个没人读的对象。
 *
 * PromptContext 每次请求都是新建的，因此无需做「重复注入」剥离；
 * depth 槽位用固定 id 替换，防止同一请求里被重复 push。
 */
export function injectStyleIntoContext(ctx: PromptContext, src: StyleSource): StyleInjectionResult {
  const layer = normalizeLayer(src.layer);
  const template = src.templateId ? getTemplate(src.templateId) : undefined;
  const battleBlocks = buildBattleStyleBlocks(src.battle);
  const blocks = [...buildStyleBlocks(src), ...battleBlocks];
  const text = renderStyleBlocks(blocks);
  const buckets = buildCustomEntryBuckets(src.entries);

  // 主文风不并进 buckets：它自己那条伪词条/位置由下面单独处理（见「主文风只有一个位置」）
  const entryCount = (src.entries || []).filter((e) => renderCustomStyleEntry(e).trim()).length;

  const injectedSections: string[] = [];
  if (blocks.length === 0 && entryCount === 0) {
    injectedSections.push("⚠️ 未找到文风模板，且无自定义风格笔记与禁用词");
  } else {
    injectedSections.push(
      `✅ 文风注入 ${blocks.length} 块（${text.length} 字）→ ${layer === "system" ? "系统提示词末尾" : `深度 ${layer.slice(-1)} 槽位`}` +
        (entryCount > 0 ? `；另有 ${entryCount} 条自定义按时分层注入` : "") +
        (battleBlocks.length > 0 ? "；战斗笔法已就位（打斗段落生效）" : ""),
    );
  }

  /**
   * system 层直接进 systemPrompt 末尾（小说模式的老位置，保持行为不变）。
   *
   * depth2 不拼进 systemPrompt：小说侧的 depth2 语义是「系统上下文，强制常驻」，
   * 由 `assemblePrompt` 按 forcedLore 的 depth=2 放到世界观之前。
   * 游戏侧没有 forcedLore，它自己把 depth2 拼到 system 字符串（`injectNarrativeStyle`）——
   * 两边的**落点**不同，但**块的内容**是同一份，这才是同步的意思。
   */
  // system 层的自定义条目先拼，主文风（若也在 system 层）排在最后——离生成最近
  const sysEntries = buckets.system.filter((s) => s.trim());
  if (sysEntries.length > 0) {
    ctx.systemPrompt += `\n\n${sysEntries.join("\n\n")}`;
  }
  if (layer === "system" && text.trim()) {
    ctx.systemPrompt += `\n\n${text}`;
  }

  /**
   * 主文风只有一个位置（layer 决定），所以用**单条固定 id**：
   * 换层时按 id 替换，旧层那条自动消失——同一段文风绝不会在两处同时生效。
   */
  if (layer !== "system" && text.trim()) {
    const depth = Number(layer.slice(-1));
    const rest = (ctx.forcedLore || []).filter((e) => e.id !== STYLE_ENTRY_ID);
    ctx.forcedLore = [
      ...rest,
      {
        id: STYLE_ENTRY_ID,
        projectId: "",
        title: `文风注入 · ${layer.toUpperCase()}`,
        category: "custom",
        keys: [], // keys 留空＝强制注入，不依赖关键词触发（酒馆 depth 语义）
        content: text,
        insertionOrder: 1,
        depth,
        enabled: true,
        parentId: null,
        relatedEntryIds: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        coverImage: null,
        avatarVersion: 0,
      } as never,
    ];
  }

  // 自定义条目：按层各一条，与主文风分开（id 带层，互不覆盖）
  for (const depthLayer of ["depth2", "depth1", "depth0"] as const) {
    const list = buckets[depthLayer].filter((s) => s.trim());
    if (list.length === 0) continue;
    const depth = Number(depthLayer.slice(-1));
    const id = styleEntryIdFor(depthLayer);
    const rest = (ctx.forcedLore || []).filter((e) => e.id !== id);
    ctx.forcedLore = [
      ...rest,
      {
        id,
        projectId: "",
        title: `文风条目 · ${depthLayer.toUpperCase()}`,
        category: "custom",
        keys: [],
        content: list.join("\n\n"),
        insertionOrder: 2,
        depth,
        enabled: true,
        parentId: null,
        relatedEntryIds: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        coverImage: null,
        avatarVersion: 0,
      } as never,
    ];
  }

  return {
    injectedSections,
    effectiveTemp: src.temperature ?? template?.temperature ?? 0.85,
    effectiveTopP: template?.topP ?? 0.95,
    targetWords: template?.targetWordsPerSection,
    forbiddenPatterns: [...(template?.forbiddenPatterns || [])],
    layer,
    textLength: text.length,
    blocks: blocks.length,
    entries: entryCount,
    battleInjected: battleBlocks.length > 0,
  };
}

/**
 * 从显式数据组装一份 StyleSource（两个写正文的路由共用）。
 *
 * 为什么要单独一个函数：`llmConfig` / `StyleCard` / 自定义条目是三处不同的来源，
 * 任何一个路由自己拼都会漏一项——2026-12-11 那次「预览说注入了、正文没收到」
 * 就是漏了数据源这一步，而不是漏了渲染。
 */
export function styleSourceFrom(opts: {
  llmConfig: Record<string, unknown> | null | undefined;
  card?: StyleCardLike | null;
  entries?: CustomStyleEntry[];
  templateId?: string;
  temperature?: number;
}): StyleSource {
  const c = (opts.llmConfig && typeof opts.llmConfig === "object" ? opts.llmConfig : {}) as Record<string, unknown>;
  const forbidden = Array.isArray(c.customForbiddenPatterns)
    ? (c.customForbiddenPatterns as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  return {
    templateId: opts.templateId || (typeof c.styleTemplateId === "string" ? c.styleTemplateId : ""),
    customForbidden: forbidden.slice(0, 40),
    customStyleNotes: typeof c.customStyleNotes === "string" ? c.customStyleNotes : "",
    temperature: opts.temperature ?? (typeof c.temperature === "number" ? c.temperature : undefined),
    layer: typeof c.styleInjectionLayer === "string" ? c.styleInjectionLayer : "system",
    card: opts.card ?? null,
    // 自定义条目：显式传入优先，否则从 llmConfig 读（两模式同一份数据，不另存）
    entries: opts.entries ?? normalizeCustomStyleEntries(c.customStyleEntries),
    battle: (c.battleStyle && typeof c.battleStyle === "object" ? c.battleStyle : null) as Record<string, string> | null,
  };
}
