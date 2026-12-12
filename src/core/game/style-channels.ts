/**
 * 攻防文风通道（2026-12-11）
 *
 * 为什么单独建一个模块，而不是复用 voicePrompt：
 *   战斗是在 `/api/game/battle` 里**独立推演**的，那条链路有自己的 system prompt，
 *   连 `voicePrompt` 都不读（真机 grep 确认）。所以「打斗要怎么写」这类话
 *   以前一个字都到不了战斗推演器——界面上有入口、后端没有插口，属于静默失效。
 *
 * 四条通道，每条都有明确落点，不留「设了没处用」的空档：
 *   narrative → 正文系统提示词（game-engine 每轮）
 *   attack    → 战斗推演提示词（出手一方的笔法）
 *   defense   → 战斗推演提示词（招架/受击一方的笔法）
 *   dialogue  → 对话类行动的提示词
 *
 * 一轮交战里双方各出手一次，所以**攻与防同时注入**——这是「攻防」的字面意思，
 * 不是二选一。判定哪一方在攻，是模型的事；我们只规定两类描写的笔法。
 */

export const STYLE_CHANNELS = ["narrative", "attack", "defense", "dialogue"] as const;
export type StyleChannel = (typeof STYLE_CHANNELS)[number]
  ;

/** 每通道最多 300 字：文风是笔法，不是设定集；超了会挤掉正文预算 */
export const STYLE_TEXT_LIMIT = 300;

/** 总注入上限：四段全满 1200 字，仍小于世界观段，不会反客为主 */
export const STYLE_TOTAL_LIMIT = 1200;

export type GameStyleConfig = Partial<Record<StyleChannel, string>>;

export const STYLE_CHANNEL_LABEL: Record<StyleChannel, string> = {
  narrative: "正文叙事",
  attack: "攻势",
  defense: "守势",
  dialogue: "对话语气",
};

/** 面板上每通道的一句说明：写清「什么时候生效」，否则玩家不知道自己改的东西管哪一块 */
export const STYLE_CHANNEL_HINT: Record<StyleChannel, string> = {
  narrative: "每一轮正文都生效",
  attack: "交锋时，出手一方的笔法",
  defense: "交锋时，招架受击一方的笔法（与攻势同时生效）",
  dialogue: "对话类行动生效",
};

/**
 * 预设：只做「填进输入框」的快捷方式，选了可改、可清空。
 * 不落库、不是枚举——玩家自己写的那段永远优先，预设只是别让他对着空白框发呆。
 */
export const STYLE_PRESETS: Record<StyleChannel, { id: string; name: string; text: string }[]> = {
  attack: [
    {
      id: "hard",
      name: "硬派写实",
      text: "招式写实：写清发力从哪起、落在哪、代价是什么。一招之内有进有退，不写看不见的气劲与光芒。",
    },
    {
      id: "gulong",
      name: "古龙留白",
      text: "不写交手过程，只写结果与旁观者的反应。句子短，一句一段；越关键处越少字。",
    },
    {
      id: "xianxia",
      name: "仙侠意象",
      text: "以气机、剑意、光影写招式，虚实相生；写威势，也写使完之后身体承受的反噬。",
    },
  ],
  defense: [
    {
      id: "endure",
      name: "咬牙硬扛",
      text: "写承受：骨节发麻、血气翻涌、脚下泥土被踩陷。不写轻松化解，写他为什么还站着。",
    },
    {
      id: "redirect",
      name: "卸力巧守",
      text: "写化劲：让、引、偏、卸。写重心怎么移、力气被引到哪里去，四两拨千斤要有物理感。",
    },
    {
      id: "stagger",
      name: "狼狈退守",
      text: "写狼狈：退、滚、跌、喘。伤在身上看得见，衣破、血流、气息乱，不美化也不煽情。",
    },
  ],
  dialogue: [
    {
      id: "spar",
      name: "短句交锋",
      text: "对话短，一来一回不留客套。问就答，答里带刺；不解释自己，不总结对方。",
    },
    {
      id: "subtext",
      name: "潜台词",
      text: "嘴上说一件事，心里想另一件事。用物件、动作、停顿代替直说，不替人物点破。",
    },
    {
      id: "ancient",
      name: "古风措辞",
      text: "措辞偏古，用「先生」「不必」「也罢」这类词；不掉书袋，不让所有人一个腔调。",
    },
  ],
  narrative: [
    {
      id: "plain",
      name: "克制白描",
      text: "少形容词，多动作与物件。情绪从行为里透出来，不写「他很愤怒」这种总结。",
    },
    {
      id: "cold",
      name: "冷硬短句",
      text: "句子短，主谓宾清楚。段落之间留空白，不抒情，不议论，画面自己说话。",
    },
    {
      id: "damp",
      name: "湿冷氛围",
      text: "多写天气、光线、气味、声音的湿与冷；让环境压在人物身上，但不写景超过三句。",
    },
  ],
};

function toStr(raw: unknown, limit: number): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, limit);
}

/** 只收白名单四个通道——新字段不登记就是落库即丢（老坑） */
export function normalizeGameStyle(raw: unknown): GameStyleConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: GameStyleConfig = {};
  let budget = STYLE_TOTAL_LIMIT;
  for (const ch of STYLE_CHANNELS) {
    if (!Object.prototype.hasOwnProperty.call(obj, ch)) continue;
    const v = toStr(obj[ch], Math.min(STYLE_TEXT_LIMIT, budget));
    if (!v) continue;
    out[ch] = v;
    budget -= v.length;
    if (budget <= 0) break;
  }
  return out;
}

/** 是否一段都没设（界面用来显示「默认」） */
export function isGameStyleEmpty(cfg: GameStyleConfig | undefined): boolean {
  if (!cfg) return true;
  return STYLE_CHANNELS.every((ch) => !(cfg[ch] || "").trim());
}

/** 设了几段（监测用） */
export function countGameStyle(cfg: GameStyleConfig | undefined): number {
  if (!cfg) return 0;
  return STYLE_CHANNELS.filter((ch) => (cfg[ch] || "").trim()).length;
}

const BLOCK_START = "【文风·";
const BLOCK_END = "【文风止】";

/**
 * 单通道注入块。
 *
 * 三条限定必须写进块里，否则模型会把文风当剧情指令：
 *   「只管这一类描写的笔法」——不许扩写成设定；
 *   「不改剧情、不改判定」——不许借文风改结果（数值由规则层定）；
 *   「不新增人物与地点」——文风是写法，不是素材。
 */
export function buildStyleBlock(channel: StyleChannel, text: string): string {
  const t = toStr(text, STYLE_TEXT_LIMIT);
  if (!t) return "";
  return [
    `${BLOCK_START}${STYLE_CHANNEL_LABEL[channel]}——只管这一类描写的笔法】`,
    t,
    "（不改剧情走向、不改判定结果、不新增人物与地点；原文没有的事实不许补。）",
    BLOCK_END,
  ].join("\n");
}

/**
 * 按通道组装注入文本。
 * 返回 `applied`：**真的拼进去了**的通道——监测读它，不读配置（配置有、拼丢了，是真故障）。
 */
export function buildStyleBlocks(
  cfg: GameStyleConfig | undefined,
  channels: readonly StyleChannel[],
): { text: string; applied: StyleChannel[] } {
  const applied: StyleChannel[] = [];
  const parts: string[] = [];
  let budget = STYLE_TOTAL_LIMIT;
  for (const ch of channels) {
    const raw = (cfg?.[ch] ?? "").trim();
    if (!raw || budget <= 0) continue;
    const t = raw.slice(0, Math.min(STYLE_TEXT_LIMIT, budget));
    const block = buildStyleBlock(ch, t);
    if (!block) continue;
    parts.push(block);
    applied.push(ch);
    budget -= t.length;
  }
  return { text: parts.join("\n\n"), applied };
}

/**
 * 剥掉文风块（幂等）。注入函数每次从原始 base 构造，正常不会重复；
 * 留它是防「有人往已有 prompt 上追加」——同一段文风出现两遍，模型会加倍用力，笔法直接走形。
 */
export function stripStyleBlocks(text: string): string {
  if (!text.includes(BLOCK_START)) return text;
  const out: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (!inside && line.startsWith(BLOCK_START)) {
      inside = true;
      continue;
    }
    if (inside) {
      if (line.trim() === BLOCK_END) inside = false;
      continue;
    }
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 本轮该带哪些通道（按行动类型定；战斗一定攻防两段同时带） */
export function channelsForAction(actionType: string, actionText = ""): StyleChannel[] {
  const t = actionType || "custom";
  if (t === "combat") return ["attack", "defense"];
  if (t === "dialogue") return ["dialogue"];
  // 作者自由输入里明说要「打/出手/拔剑」时，也按交锋给笔法——
  // 否则玩家打字「我一刀劈过去」走的是 custom 分支，文风落不到。
  if (/劈|砍|斩|刺|挥刀|拔剑|动手|出招|一拳|一脚|格挡|闪避|招架/.test(actionText)) {
    return ["attack", "defense"];
  }
  return ["narrative"];
}

/** 面板上的「监测」一句话：哪几段真的进了提示词 */
export function describeApplied(channels: StyleChannel[]): string {
  if (!channels.length) return "本次没有文风注入（四段都空）";
  return `已注入：${channels.map((c) => STYLE_CHANNEL_LABEL[c]).join(" · ")}`;
}
