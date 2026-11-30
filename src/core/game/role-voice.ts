/**
 * 角色说话方式 / 叙事语气 —— 统一提示词组装（2026-11-21）
 *
 * 用户原话：「说话方式等提示词可给玩家自定义（默认是我们的默认提示词+那个人的人设-人设可以编写）」
 *
 * 三条判据（不再重议）：
 *   ① **默认是我们的**：默认说话规则写在这里，玩家什么都不填就用它，不空；
 *   ② **人设是那个人的**：role/title/personality/speech/background 全来自人物卡，谁说话用谁的卡——
 *      群聊里两个人回话，语气必须不同（各读各的卡）；
 *   ③ **玩家自定义是追加**：voicePrompt 附在最后、标「最高优先级」，但不删默认规则、不删人设。
 *      「可自定义」≠「可以说话的人变成另一个人」——人设始终在。
 *
 * 纯函数、零依赖：聊天 / 群聊 / NPC 台词润色 / 正文都调它，杜绝四处各写一套（会漂移）。
 */

/** 人设的最小可用形状（人物卡 Sheet 的子集，避免依赖组件类型） */
export interface VoicePersona {
  name: string;
  role?: string;
  title?: string;
  age?: string;
  personality?: string;
  /** 说话方式：短句、爱反问、不叫全名…… */
  speech?: string;
  background?: string;
  abilities?: string[];
  mood?: string;
  /** 三行人格锚（2026-11-23）：他此刻要什么、怕被提什么、对你什么态度 */
  core?: PersonaCore;
}

/**
 * 三行人格锚（2026-11-23 用户定调）
 *
 * 「聊天的时他本人」——不是记得多，是有稳定的**在乎和不在乎**。
 * 判据可证伪：把这个人所有记忆删光，只留这三行，模型还能演得像他。
 *
 * 为什么三行比三百字小传管用：
 *   给三百字，模型会挑最戏剧化那句演（"曾手刃三十人"），于是所有人都变狠人；
 *   给三行，三行全是"此刻的驱动力"，它跑不偏。
 *
 * `fear` 空着就空着——**空着模型不会演"他有秘密"，编了它就演一个假秘密**。
 */
export interface PersonaCore {
  /** 他此刻最想要的一件事（不是理想，是此刻） */
  want?: string;
  /** 他最不愿被人提起的一件事 */
  fear?: string;
  /** 他对面前这个人的账：欠/被欠/仇恨/无感，一句话 */
  toward?: string;
}

/**
 * 没有手写 core 时的兜底三行（确定性，零模型，零成本）。
 *
 * 为什么需要它：人物卡是玩家手写的，20 个角色里可能一个都没写 core。
 * 如果不兜底，"三行人格锚"就只对玩家手动填过的人生效——等于功能没上。
 *
 * 三条推导各有出处，**一条都不编**：
 *   want   ← agenda（他自己的图谋）；没有就按身份关键词给一句最保守的；都没有就空
 *   fear   ← **一律空**（编了就是假秘密，模型会演出来）
 *   toward ← 好感数值分段（这是已有事实，只是转成人话）
 */
export function deriveCoreFallback(input: {
  name: string;
  role?: string;
  /** 他对玩家的好感现值 */
  relation?: number;
  /** 他手上的图谋（agenda 的 what） */
  agenda?: string;
}): PersonaCore {
  const role = String(input.role || "");
  const agenda = String(input.agenda || "").trim();

  let want = agenda;
  if (!want) {
    if (/掌门|宗主|长老|执事|家主|城主|府主/.test(role)) want = "把手底下这一摊撑住";
    else if (/弟子|学徒|门人|新人/.test(role)) want = "往上走一步";
    else if (/商|掌柜|贩|贾|牙人/.test(role)) want = "把手上这笔做成";
    else if (/护卫|捕快|衙役|兵|卒/.test(role)) want = "别在自己当班时出事";
    else want = "";
  }

  const r = Number.isFinite(input.relation) ? (input.relation as number) : 0;
  const toward =
    r >= 40 ? "交情极深，肯为你担事"
      : r >= 15 ? "相熟，愿搭把手"
        : r > 0 ? "略有几分好感"
          : r === 0 ? "素不相识"
            : r > -15 ? "有些不快"
              : r > -40 ? "结过怨"
                : "仇深似海";

  return { ...(want ? { want } : {}), toward };
}

/**
 * 三行人格锚块。
 *
 * 位置决定权重：它必须排在「说话方式」之前、紧跟"你在扮演谁"——
 * 所以 buildChatVoiceBlock 把它放最前（调用方把整个块接在扮演声明之后即可）。
 *
 * 全空返回空串：不许留一个空标题挤占上下文。
 */
export function buildCoreAnchor(persona: { name?: string; core?: PersonaCore } | undefined): string {
  const c = persona?.core;
  if (!c) return "";
  const bits: string[] = [];
  const want = String(c.want || "").trim();
  const fear = String(c.fear || "").trim();
  const toward = String(c.toward || "").trim();
  if (want) bits.push(`他此刻最想要的：${want.slice(0, 60)}`);
  if (fear) bits.push(`他最不愿被提起的：${fear.slice(0, 60)}`);
  if (toward) bits.push(`他对面前这个人的态度：${toward.slice(0, 60)}`);
  if (!bits.length) return "";
  return ["【他是谁——这三行决定他怎么说话、怎么想事】", ...bits].join("\n");
}

/** 我们的默认说话规则（聊天场景）——玩家不填就有 */
export const DEFAULT_CHAT_VOICE_RULES = [
  "只写他说的那一两句话，一句一行，每行不超过 40 字。",
  "不要写旁白、动作、神态、括号解释，不要写「他说：」，不要加任何名字前缀。",
  "对方刚说的那句必须被回应——哪怕只是哼一声、反问一句、或者把话岔开。",
  "不许替别人说话，不许替别人做决定。",
  "人在聊天里可以敷衍、反问、留半句、忽然提起别的事；但不要把天聊死。",
].join("\n");

/** 我们的默认润色规则（NPC↔NPC 传音台词）——批量生成时用 */
export const DEFAULT_SPEECH_RULES = [
  "一句不超过 30 字；像人说话，可以敷衍、反问、留半句。",
  "不许写旁白、动作、括号；不许加名字前缀。",
  "不同人说话方式不同——按各自人设写，别让所有人一个腔调。",
].join("\n");

/** 人设块：只用卡里真写过的东西，不编（历史沿用 chat route 的口径，加了 speech） */
export function buildPersonaBlock(persona: VoicePersona | undefined): string {
  if (!persona) return "（档案未填，按正文里已有的写法演，不要新增设定）";
  const bits: string[] = [`人物：${persona.name}`];
  if (persona.role) bits.push(`身份：${persona.role}`);
  if (persona.title) bits.push(`名号：${persona.title}`);
  if (persona.age) bits.push(`年纪：${persona.age}`);
  if (persona.personality) bits.push(`性情：${persona.personality}`);
  if (persona.speech) bits.push(`说话方式（必须照做）：${persona.speech}`);
  if (persona.background) bits.push(`来历：${persona.background.slice(0, 260)}`);
  if (persona.abilities?.length) bits.push(`本事：${persona.abilities.slice(0, 5).join("、")}`);
  if (persona.mood) bits.push(`此刻心绪：${persona.mood}`);
  return bits.join("\n");
}

/** 玩家自定义提示词块：空＝不带这一块（默认已够用） */
export function buildCustomVoiceBlock(custom?: string): string {
  const text = String(custom || "").trim();
  if (!text) return "";
  return `【玩家的额外要求——最高优先级，在满足上述前提下尽量照做】\n${text.slice(0, 1200)}`;
}

/** 聊天场景的完整人设/语气块（三行锚 + 默认规则 + 人设 + 玩家自定义） */
export function buildChatVoiceBlock(input: {
  persona?: VoicePersona;
  customVoicePrompt?: string;
}): string {
  return [
    // 三行锚在最前：位置决定权重（调用方把它整个接在"你在扮演谁"之后）
    buildCoreAnchor(input.persona),
    "【说话方式】",
    DEFAULT_CHAT_VOICE_RULES,
    buildPersonaBlock(input.persona),
    buildCustomVoiceBlock(input.customVoicePrompt),
  ].filter(Boolean).join("\n");
}

/** NPC 台词润色用的系统提示（默认规则 + 人设 + 玩家自定义） */
export function buildSpeechSystem(personas: VoicePersona[], customVoicePrompt?: string): string {
  const blocks = personas.length
    ? personas.map((p) => [buildCoreAnchor(p), buildPersonaBlock(p)].filter(Boolean).join("\n")).join("\n\n")
    : "";
  return [
    "你是台词润色师。只输出改写后的台词，一行一句，别的一律不写。",
    DEFAULT_SPEECH_RULES,
    ...(blocks ? [`【各人的说话方式——必须照做，别一个腔调】\n${blocks}`] : []),
    buildCustomVoiceBlock(customVoicePrompt),
  ].filter(Boolean).join("\n");
}

/** 正文注入的语气块（给 buildGameSystemPrompt 之后追加，短，避免挤掉硬规则） */
export function buildNarrationVoiceBlock(customVoicePrompt?: string): string {
  const custom = buildCustomVoiceBlock(customVoicePrompt);
  if (!custom) return "";
  return [
    "═══════════════════════════════════════",
    "【叙事语气——玩家的额外要求（角色人设与硬规则仍然优先）】",
    custom.replace(/^【[^\n]*】\n/, ""),
    "═══════════════════════════════════════",
  ].join("\n");
}
