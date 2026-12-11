/**
 * 叙事文风注入（游戏模式移植版，2026-12-11）
 *
 * 用户原话：「我说的自定义是游戏模式的自定义……我说的是小说模式架构的自定义文风，
 * 工坊文风，嫁接过来，LLM 层级架构注入，楼层模式，酒馆记忆。」
 *
 * 所以这里**不新建一套**：模板、禁用词、风格笔记、注入层级全部沿用小说模式那一份
 * （`Project.llmConfig` + `/api/projects/[id]/style` + `core/agents/style-injection`）。
 * 小说模式怎么定义层级，这里就怎么用——差别只在「插到哪条消息」。
 *
 * 酒馆 depth 语义 → 游戏模式的两条消息：
 *   system  → 系统提示词末尾（远离本轮指令，长期基调）
 *   depth2  → 系统提示词前段（系统上下文，仍属长期）
 *   depth1  → 本轮行动提示词开头（撰写指令上方）
 *   depth0  → 本轮行动提示词末尾（正文前强效，离生成最近）
 *
 * 为什么不照搬 `injectStyleIntoContext`：它改的是 PromptContext.forcedLore，
 * 游戏模式的提示词不是 PromptContext 拼出来的（buildGameSystemPrompt + buildActionPrompt），
 * 硬套会得到一个没人读的对象——那正是上次文风断链的形状。
 */

import {
  STYLE_LAYERS,
  buildStyleBlocks as buildNarrativeBlocks,
  normalizeLayer,
  renderStyleBlocks,
  type StyleLayer,
} from "@/core/agents/style-injection";

export type NarrativeStyleSource = {
  templateId?: string;
  customStyleNotes?: string;
  customForbiddenPatterns?: string[];
  layer?: string;
  temperature?: number;
};

/**
 * 从 Project.llmConfig 取（与小说模式同一份数据，不另存）。
 * 缺字段一律回落默认，不让旧项目打不开。
 */
export function narrativeStyleFromConfig(cfg: Record<string, unknown> | null | undefined): NarrativeStyleSource {
  const c = (cfg && typeof cfg === "object" ? cfg : {}) as Record<string, unknown>;
  const notes = typeof c.customStyleNotes === "string" ? c.customStyleNotes : "";
  const forbidden = Array.isArray(c.customForbiddenPatterns)
    ? (c.customForbiddenPatterns as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  return {
    templateId: typeof c.styleTemplateId === "string" ? c.styleTemplateId : "",
    customStyleNotes: notes,
    customForbiddenPatterns: forbidden.slice(0, 40),
    layer: typeof c.styleInjectionLayer === "string" ? c.styleInjectionLayer : "system",
    temperature: typeof c.temperature === "number" ? c.temperature : undefined,
  };
}

export type NarrativeStyleResult = {
  system: string;
  action: string;
  layer: StyleLayer;
  /** 注入了几块（0＝什么也没设，界面据此不显示角标） */
  blocks: number;
  chars: number;
  /** 监测用：一句话说明插到了哪 */
  where: string;
};

const LAYER_LABEL: Record<StyleLayer, string> = {
  system: "系统提示词末尾",
  depth2: "系统上下文（前段）",
  depth1: "撰写指令上方",
  depth0: "正文前强效",
};

/**
 * 纯函数：给两条消息分别加上文风。空配置原样返回——不制造「注入了 0 字」的假动作。
 * 幂等性由调用方保证（每次请求都从原始 prompt 构造，不追加到已注入的字符串上）。
 */
export function injectNarrativeStyle(
  parts: { system: string; action: string },
  src: NarrativeStyleSource,
): NarrativeStyleResult {
  const layer = normalizeLayer(src.layer);
  const blocks = buildNarrativeBlocks({
    templateId: src.templateId,
    customStyleNotes: src.customStyleNotes,
    customForbidden: src.customForbiddenPatterns,
    temperature: src.temperature,
  });
  const text = renderStyleBlocks(blocks);

  if (!text.trim()) {
    return {
      system: parts.system,
      action: parts.action,
      layer,
      blocks: 0,
      chars: 0,
      where: "未设置文风",
    };
  }

  let system = parts.system;
  let action = parts.action;
  if (layer === "system") system = `${system}\n\n${text}`;
  else if (layer === "depth2") system = `${text}\n\n${system}`;
  else if (layer === "depth1") action = `${text}\n\n${action}`;
  else action = `${action}\n\n${text}`;

  return {
    system,
    action,
    layer,
    blocks: blocks.length,
    chars: text.length,
    where: LAYER_LABEL[layer],
  };
}

/** 四档层级给界面用（顺序与酒馆 depth 一致：离生成由远到近） */
export const NARRATIVE_STYLE_LAYERS: { key: StyleLayer; label: string; hint: string }[] = [
  { key: "system", label: "系统提示词", hint: "长期基调，离本轮指令最远" },
  { key: "depth2", label: "系统上下文", hint: "放在世界观之前，属长期设定" },
  { key: "depth1", label: "撰写指令上方", hint: "本轮行动指令之前" },
  { key: "depth0", label: "正文前强效", hint: "本轮指令最后，离生成最近，影响最大" },
];

export { STYLE_LAYERS };
