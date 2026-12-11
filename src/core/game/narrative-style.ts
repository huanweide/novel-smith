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

import { getTemplate } from "@/core/templates";
import {
  STYLE_LAYERS,
  normalizeLayer,
  renderStyleBlocks,
  type StyleBlock,
  type StyleLayer,
} from "@/core/agents/style-injection";
import { formatStyleDescription, formatStyleSpec, normalizeCustomStyleEntries, renderCustomStyleEntry, type CustomStyleEntry, type EntryLayer, type StyleCardLike } from "@/core/style-spec";

export type NarrativeStyleSource = {
  templateId?: string;
  customStyleNotes?: string;
  customForbiddenPatterns?: string[];
  layer?: string;
  temperature?: number;
  /**
   * 项目文风卡（2026-12-12）。创意工坊套用后落在这里，
   * 十二项量化规格必须进提示词——否则套用只带进一段散文，用户看到的就是「文风怎么这么短」。
   */
  card?: StyleCardLike | null;
  /**
   * 自定义提示词条目（2026-12-12 用户令）：JSON 或纯文本，每条自带标题与层级。
   * 与主文风并存：主文风管整本书的基调，条目是作者临时加的硬要求。
   */
  entries?: CustomStyleEntry[];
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
    entries: normalizeCustomStyleEntries(c.customStyleEntries),
  };
}

/**
 * 组装文风文本：模板 → 量化规格 → 文风描述 → 禁用词 → 作者笔记 → 节奏与对白。
 *
 * 为什么规格排在描述前面：规格是硬约束（句长、配比、语气），描述是定性说明。
 * 顺序反了，模型会把描述当主调、把数字当注释。
 *
 * 去重：工坊套用时会把 styleDescription 拼进笔记（小说模式既有做法），
 * 这里若发现笔记已含该描述的开头，就不再单独出一块——同一段话念两遍，模型会加倍用力。
 */
export function renderNarrativeStyleText(src: NarrativeStyleSource): { text: string; blocks: number } {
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

  const forbidden = [...(template?.forbiddenPatterns || []), ...(src.customForbiddenPatterns || [])];
  if (forbidden.length > 0) {
    blocks.push({
      label: "🚫 绝对禁用词/句式——以下表达不得出现在正文中",
      text: forbidden.map((p) => `- 禁止：${p}`).join("\n"),
    });
  }

  if (notes) blocks.push({ label: "作者风格笔记", text: notes });
  if (template?.pacingGuide) blocks.push({ label: "节奏指引", text: template.pacingGuide });
  if (template?.dialogueGuide) blocks.push({ label: "对话指引", text: template.dialogueGuide });

  return { text: renderStyleBlocks(blocks), blocks: blocks.length };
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
  const { text, blocks } = renderNarrativeStyleText(src);

  /**
   * 按层分桶（2026-12-12）：自定义条目各带层级，不能一律塞进主层级。
   * 同层里「主文风在后」——它是最新调过的那份，放得离生成更近。
   */
  const buckets: Record<EntryLayer, string[]> = { system: [], depth2: [], depth1: [], depth0: [] };
  for (const e of src.entries || []) {
    const t = renderCustomStyleEntry(e);
    if (t.trim()) buckets[e.layer].push(t);
  }
  const extra = Object.values(buckets).reduce((n, list) => n + list.length, 0);
  if (text.trim()) buckets[layer].push(text);

  if (!text.trim() && extra === 0) {
    return {
      system: parts.system,
      action: parts.action,
      layer,
      blocks: 0,
      chars: 0,
      where: "未设置文风",
    };
  }

  const system = [...buckets.depth2, parts.system, ...buckets.system].filter((s) => s && s.trim()).join("\n\n");
  const action = [...buckets.depth1, parts.action, ...buckets.depth0].filter((s) => s && s.trim()).join("\n\n");

  const chars = [...buckets.system, ...buckets.depth2, ...buckets.depth1, ...buckets.depth0]
    .reduce((n, s) => n + s.length, 0);

  return {
    system,
    action,
    layer,
    blocks: blocks + extra,
    chars,
    where: extra > 0 ? `${LAYER_LABEL[layer]}（另有 ${extra} 条自定义按时分层注入）` : LAYER_LABEL[layer],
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
