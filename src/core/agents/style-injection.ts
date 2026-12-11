/**
 * 文风注入（小说模式）——生产写正文与上下文预览共用同一条路径。
 *
 * 2026-12-11 发现的断链：`preview-context/route.ts` 明写「与 write 路由保持一致」，
 * 把文风模板 stylePrompt、禁用词、风格笔记、节奏与对话指引都拼进 systemPrompt；
 * 但真正写正文的 `generate/continue/route.ts` 只用了模板的 temperature / topP /
 * targetWords / forbiddenPatterns（后者还是交给禁用词检查器，不是提示词）。
 * 结果：界面上显示「✅ 文风模板已注入」，实际生成的正文根本没收到这段文字。
 *
 * 这里把它抽成纯函数，两个路由都调用——预览显示什么，生产就吃什么。
 *
 * 「层级」沿用小说模式已有的酒馆式 depth 槽位，不另造概念：
 *   system → systemPrompt 末尾（原来的位置）
 *   depth2 → 系统上下文（强制常驻）
 *   depth1 → 撰写指令上方
 *   depth0 → 正文前强效
 * depth 0/1/2 通过 `forcedLore` 里的伪词条进入 `assemblePrompt` 已有的分块，
 * 因此不需要新增 Prisma 列、不需要改 engine.ts。
 */

import { getTemplate } from "@/core/templates";
import type { PromptContext } from "@/core/types";

export const STYLE_LAYERS = ["system", "depth2", "depth1", "depth0"] as const;
export type StyleLayer = (typeof STYLE_LAYERS)[number];

export interface StyleSource {
  templateId?: string;
  customForbidden?: string[];
  customStyleNotes?: string;
  temperature?: number;
  /** 缺省＝system（保持老项目行为不变） */
  layer?: string;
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
}

/** 归一化层级：非法值一律回落 system，不让旧数据把注入弄丢 */
export function normalizeLayer(v: unknown): StyleLayer {
  return STYLE_LAYERS.includes(v as StyleLayer) ? (v as StyleLayer) : "system";
}

/**
 * 生成文风块。纯函数、零 IO——预览和生产都用它，界面显示的字数与生产一致。
 * 顺序固定：模板 → 禁用词 → 风格笔记 → 节奏 → 对白，与旧预览完全同序。
 */
export function buildStyleBlocks(src: StyleSource): StyleBlock[] {
  const template = src.templateId ? getTemplate(src.templateId) : undefined;
  const blocks: StyleBlock[] = [];

  if (template?.stylePrompt) {
    blocks.push({ label: `文风模板——${template.name}——最高优先级`, text: template.stylePrompt });
  }
  const forbidden = [...(template?.forbiddenPatterns || []), ...(src.customForbidden || [])];
  if (forbidden.length > 0) {
    blocks.push({
      label: "🚫 绝对禁用词/句式——以下表达不得出现在正文中",
      text: forbidden.map((p) => `- 禁止：${p}`).join("\n"),
    });
  }
  if (src.customStyleNotes) {
    blocks.push({ label: "作者风格笔记", text: src.customStyleNotes });
  }
  if (template?.pacingGuide) {
    blocks.push({ label: "节奏指引", text: template.pacingGuide });
  }
  if (template?.dialogueGuide) {
    blocks.push({ label: "对话指引", text: template.dialogueGuide });
  }

  return blocks;
}

/** 把块拼成注入文本；同一格式用于 systemPrompt 与伪词条，确保两处读起来一样 */
export function renderStyleBlocks(blocks: StyleBlock[]): string {
  return blocks.map((b) => `【${b.label}】\n${b.text}`).join("\n\n");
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
  const blocks = buildStyleBlocks(src);
  const text = renderStyleBlocks(blocks);

  const injectedSections: string[] = [];
  if (blocks.length === 0) {
    injectedSections.push("⚠️ 未找到文风模板，且无自定义风格笔记与禁用词");
  } else {
    injectedSections.push(`✅ 文风注入 ${blocks.length} 块（${text.length} 字）→ ${layer === "system" ? "系统提示词末尾" : `深度 ${layer.slice(-1)} 槽位`}`);
  }

  if (layer === "system") {
    if (text) ctx.systemPrompt += `\n\n${text}`;
  } else {
    const depth = Number(layer.slice(-1));
    const forced = ctx.forcedLore || [];
    // 幂等：按固定 id 替换，不 push 重复的
    const rest = forced.filter((e) => e.id !== STYLE_ENTRY_ID);
    ctx.forcedLore = text
      ? [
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
        ]
      : rest;
  }

  return {
    injectedSections,
    effectiveTemp: src.temperature ?? template?.temperature ?? 0.85,
    effectiveTopP: template?.topP ?? 0.95,
    targetWords: template?.targetWordsPerSection,
    forbiddenPatterns: [...(template?.forbiddenPatterns || [])],
    layer,
    textLength: text.length,
  };
}

/** 伪词条的固定 id：幂等替换与预览识别都靠它，不是数据库里的真实行 */
export const STYLE_ENTRY_ID = "__style_injection__";
