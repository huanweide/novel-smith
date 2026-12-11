/**
 * 文风规格渲染（2026-12-12）
 *
 * 为什么要有这一层：
 *   创意工坊的文风预设，`content` 是一整份 JSON——十二项量化规格：
 *     avgSentenceLength 20、shortSentenceRatio 0.4、longSentenceRatio 0.12、
 *     dialogueRatio 0.35、descriptionRatio 0.3、actionRatio 0.28、innerThoughtRatio 0.18、
 *     tonalMarkers{classicalRatio,modernRatio,coldness,tragedy,warmth}、
 *     lexicalFeatures{classicalRatio,modernRatio,termDensity,idiomsDensity}、povType…
 *   套用后它落在 `StyleCard` 表里（/api/presets/[id]/apply）。
 *   但正文链路只读 llmConfig 里的「风格笔记」，而套用只把 `styleDescription` 那一段
 *   拼进笔记——于是十二项规格里**只有一段散文进了提示词**，其余十项从没变成指令。
 *   用户看到的就是那段散文，问「为什么文风是这样，原文应该很长的 JSON」。
 *
 * 这一层的职责：把 StyleCard 的量化规格翻成**可直接执行的中文指令**，
 * 三处共用（globalPrompt 编译、游戏正文注入、面板预览），避免各写一套口径。
 *
 * 判据：不是罗列参数，是写成命令。模型不会自己把「avgSentenceLength 20」翻译成
 * 「句子要短」，得替它说透；同时保留数字，便于作者核对与后期调参。
 */

export interface StyleCardLike {
  styleDescription?: string | null;
  povType?: string | null;
  narrativeDistance?: string | null;
  avgSentenceLength?: number | null;
  shortSentenceRatio?: number | null;
  longSentenceRatio?: number | null;
  dialogueRatio?: number | null;
  descriptionRatio?: number | null;
  actionRatio?: number | null;
  innerThoughtRatio?: number | null;
  tonalMarkers?: unknown;
  lexicalFeatures?: unknown;
  sampleText?: string | null;
}

const POV_LABEL: Record<string, string> = {
  first_person: "第一人称（「我」的视角，代入感强）",
  third_person_limited: "第三人称限知（只写视角人物感知到的）",
  third_person_omniscient: "第三人称全知（可跨人物心理）",
  second_person: "第二人称（「你」的视角，沉浸式）",
};

/** 语气键 → 中文。模型看英文键名只会照抄词，不会调笔法。 */
const TONE_LABEL: Record<string, string> = {
  classicalRatio: "文言感",
  modernRatio: "现代感",
  coldness: "冷",
  satire: "讽刺",
  tragedy: "悲",
  humor: "幽默",
  warmth: "暖",
  tension: "紧张",
  lyricism: "抒情",
  darkness: "阴暗",
  hope: "希望",
  violence: "暴力",
  romance: "暧昧",
  absurdity: "荒诞",
};

const LEX_LABEL: Record<string, string> = {
  classicalRatio: "文言词",
  modernRatio: "现代词",
  termDensity: "术语密度",
  idiomsDensity: "成语密度",
  dialectRatio: "方言",
  slangRatio: "俚语",
};

const DISTANCE_LABEL: Record<string, string> = {
  close: "贴近（贴着人物身体写）",
  medium: "适中",
  far: "拉开（俯瞰式叙述）",
};

function pct(v: number): number {
  return Math.round(v * 100);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** 只保留有值、且比例 > 阈值的项，按占比从高到低——写成「主要是X，其次Y」 */
function toneLine(raw: unknown, labels: Record<string, string>, floor = 0.15): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  const entries = Object.entries(raw as Record<string, unknown>)
    .map(([k, v]) => [k, num(v)] as const)
    .filter((pair): pair is readonly [string, number] => pair[1] !== null && (pair[1] as number) > floor)
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "";
  return entries.map(([k, v]) => `${labels[k] || k} ${pct(v)}%`).join("、");
}

/**
 * 把文风卡翻成可执行指令。空卡返回空串（调用方据此不注入，不产生空标题）。
 *
 * 分四段，顺序即优先级：
 *   ① 句法（句长 / 短句 / 长句）——最影响读感，先说
 *   ② 叙事配比（对话 / 描写 / 动作 / 内心）——决定场面怎么搭
 *   ③ 视角与距离——决定能写谁的眼睛
 *   ④ 语气与词汇——决定用词冷暖
 */
export function formatStyleSpec(card: StyleCardLike | null | undefined): string {
  if (!card || typeof card !== "object") return "";
  const lines: string[] = [];

  // ① 句法
  const avg = num(card.avgSentenceLength);
  const short = num(card.shortSentenceRatio);
  const long = num(card.longSentenceRatio);
  if (avg || short !== null || long !== null) {
    const parts: string[] = [];
    if (avg) parts.push(`平均 ${Math.round(avg)} 字一句`);
    if (short !== null) parts.push(`15 字内的短句约占 ${pct(short)}%`);
    if (long !== null) parts.push(`40 字以上的长句约占 ${pct(long)}%`);
    let hint = "";
    if (short !== null && short >= 0.35) hint = "——以短句为主，一句一个动作或一个判断，不要把两句拼成一句。";
    else if (long !== null && long >= 0.3) hint = "——允许长句铺陈，但每句只推进一层意思，不要套从句。";
    lines.push(`句法：${parts.join("；")}${hint}`);
  }

  // ② 叙事配比
  const ratios: string[] = [];
  const dlg = num(card.dialogueRatio);
  const desc = num(card.descriptionRatio);
  const act = num(card.actionRatio);
  const inner = num(card.innerThoughtRatio);
  if (dlg !== null) ratios.push(`对话 ${pct(dlg)}%`);
  if (desc !== null) ratios.push(`描写 ${pct(desc)}%`);
  if (act !== null) ratios.push(`动作 ${pct(act)}%`);
  if (inner !== null) ratios.push(`内心 ${pct(inner)}%`);
  if (ratios.length) {
    const main = [
      dlg !== null && dlg >= 0.3 ? "对话" : "",
      act !== null && act >= 0.25 ? "动作" : "",
      desc !== null && desc >= 0.3 ? "描写" : "",
      inner !== null && inner >= 0.25 ? "内心" : "",
    ].filter(Boolean);
    const hint = main.length ? `——以${main.join("、")}驱动，其余只作穿插。` : "";
    lines.push(`叙事配比：${ratios.join(" / ")}${hint}`);
  }

  // ③ 视角与距离
  const pov = typeof card.povType === "string" ? card.povType : "";
  const dist = typeof card.narrativeDistance === "string" ? card.narrativeDistance : "";
  if (pov || dist) {
    const bits: string[] = [];
    if (pov) bits.push(POV_LABEL[pov] || pov);
    if (dist) bits.push(`叙事距离${DISTANCE_LABEL[dist] || dist}`);
    lines.push(`视角：${bits.join("；")}`);
  }

  // ④ 语气与词汇
  const tone = toneLine(card.tonalMarkers, TONE_LABEL);
  if (tone) lines.push(`语气：${tone}（按这个配比拿捏冷暖，不要一律端平）`);
  const lex = toneLine(card.lexicalFeatures, LEX_LABEL, 0.1);
  if (lex) lines.push(`词汇：${lex}（按这个比例选用词，别让一种词吃掉全篇）`);

  if (!lines.length) return "";

  const head = "以下是对这一章文风的量化设定，写的时候要体现在句子里，不是念一遍：";
  return `${head}\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

/** 文风描述（卡片正文）单独一块：它是定性说明，与量化规格互补，不是重复 */
export function formatStyleDescription(card: StyleCardLike | null | undefined): string {
  const d = card && typeof card.styleDescription === "string" ? card.styleDescription.trim() : "";
  return d;
}

// ═══════════════════════════════════════════════════════════════
// 自定义提示词条目（2026-12-12 用户令）
//
// 「设置可以自定义传入 json 格式提示词！普通提示词也可，可选择注入位置，
//   只是标题，选择层级。」
//
// 判据：
//   ① 直接粘工坊预设的 content JSON 就能用——不必先套用、不必先建卡；
//   ② 不是 JSON 也照收，当普通提示词原样注入（写作者自己的话最直接）；
//   ③ 每条自己一个标题、自己一个层级——不挤同一个层，也不共用一套口径。
// ═══════════════════════════════════════════════════════════════

export const ENTRY_LAYERS = ["system", "depth2", "depth1", "depth0"] as const;
export type EntryLayer = (typeof ENTRY_LAYERS)[number];

export interface CustomStyleEntry {
  id: string;
  title: string;
  layer: EntryLayer;
  /** 原始输入：JSON 或纯文本，原样保留，便于作者回看与再编辑 */
  raw: string;
}

export function normalizeEntryLayer(v: unknown): EntryLayer {
  return ENTRY_LAYERS.includes(v as EntryLayer) ? (v as EntryLayer) : "system";
}

/** 去代码围栏：作者常把 JSON 包在 ```json 里粘进来 */
function unfence(raw: string): string {
  const s = raw.trim();
  const m = s.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return (m ? m[1] : s).trim();
}

/** 认文风卡字段：至少命中一个量化键，才算「这是文风 JSON」 */
const CARD_KEYS = [
  "styleDescription", "avgSentenceLength", "shortSentenceRatio", "longSentenceRatio",
  "dialogueRatio", "descriptionRatio", "actionRatio", "innerThoughtRatio",
  "tonalMarkers", "lexicalFeatures", "povType", "narrativeDistance",
];

export type ParsedStylePayload = {
  kind: "json" | "text" | "empty";
  /** JSON 且认得出文风卡字段时才有 */
  card?: StyleCardLike;
  /** 提示：JSON 解析失败、或 JSON 里没有可注入内容时说明原因 */
  note?: string;
};

/**
 * 解析一段自定义输入。
 * - JSON（可带代码围栏）且含文风卡字段 → kind=json，交给 formatStyleSpec 渲染；
 * - JSON 但是别的形状（例如 `{text:"..."}`）→ 取其中的文字字段当普通文本；
 * - 不是 JSON → kind=text，原样注入。
 */
export function parseStylePayload(raw: string): ParsedStylePayload {
  const s = (raw || "").trim();
  if (!s) return { kind: "empty" };

  const body = unfence(s);
  if (body.startsWith("{") || body.startsWith("[")) {
    try {
      const obj = JSON.parse(body);
      const node = Array.isArray(obj) ? obj[0] : obj;
      if (node && typeof node === "object") {
        const hasCard = CARD_KEYS.some((k) => Object.prototype.hasOwnProperty.call(node, k));
        if (hasCard) return { kind: "json", card: node as StyleCardLike };
        // 别的形状：尽量取一段人话出来，别让作者白粘一次
        const looseKeys = ["text", "prompt", "content", "stylePrompt", "styleNotes", "notes", "description"];
        for (const k of looseKeys) {
          const v = (node as Record<string, unknown>)[k];
          if (typeof v === "string" && v.trim()) {
            return { kind: "text", note: `JSON 里没有文风卡字段，已取「${k}」当普通提示词。` };
          }
        }
        return { kind: "empty", note: "JSON 里没有可注入的文字或文风字段。" };
      }
      return { kind: "text" };
    } catch {
      return { kind: "text", note: "JSON 解析失败，按普通提示词原样注入。" };
    }
  }
  return { kind: "text" };
}

/** 取这条要注入的正文（不含标题） */
export function renderEntryBody(entry: CustomStyleEntry): string {
  const parsed = parseStylePayload(entry.raw);
  if (parsed.kind === "json" && parsed.card) {
    const spec = formatStyleSpec(parsed.card);
    const desc = formatStyleDescription(parsed.card);
    return [spec, desc].filter(Boolean).join("\n\n");
  }
  if (parsed.kind === "text") {
    const body = unfence(entry.raw);
    // JSON 形状但取了某个字段：把字段值拿出来
    if (body.startsWith("{") || body.startsWith("[")) {
      try {
        const obj = JSON.parse(body);
        const node = Array.isArray(obj) ? obj[0] : obj;
        const looseKeys = ["text", "prompt", "content", "stylePrompt", "styleNotes", "notes", "description"];
        for (const k of looseKeys) {
          const v = node && (node as Record<string, unknown>)[k];
          if (typeof v === "string" && v.trim()) return v.trim();
        }
      } catch {
        /* 原样返回 */
      }
    }
    return body;
  }
  return "";
}

/** 整条注入块：标题只是标签，不改写正文 */
export function renderCustomStyleEntry(entry: CustomStyleEntry): string {
  const body = renderEntryBody(entry);
  if (!body.trim()) return "";
  const title = (entry.title || "").trim() || "自定义提示词";
  return `【${title}】\n${body.trim()}`;
}

/** 白名单化：从 llmConfig 读回，脏数据一律丢 */
export function normalizeCustomStyleEntries(raw: unknown): CustomStyleEntry[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: CustomStyleEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const r = typeof o.raw === "string" ? o.raw.trim() : "";
    if (!r) continue;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id : `e_${out.length}_${r.length}`,
      title: (typeof o.title === "string" ? o.title.trim() : "").slice(0, 40) || "自定义提示词",
      layer: normalizeEntryLayer(o.layer),
      raw: r.slice(0, 4000),
    });
    if (out.length >= 12) break; // 12 条封顶：再多会挤垮正文预算
  }
  return out;
}
