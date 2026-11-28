/**
 * action-process.ts —— NPC 主动行动的「结果 / 全程」分层（2026-11-25）
 *
 * 用户定调：
 *   · NPC 主动行动**默认只给有逻辑的结果**（零模型、省 token）：
 *     A 送花→我有花；A 击败 B→B 受伤；B 被攻城→城破、易主。
 *   · 玩家点「详细展开」才让 LLM 复现全过程（前因后果、谁怎么想、怎么动手），
 *     写进记录＝亲历者的记忆。不展开就不推演。
 *   · NPC 交互 = 人类交互：展开看 NPC 间交互与看玩家自己的，是同一种全程记录。
 *
 * 本模块只做纯函数：结果摘要 + 展开提示词 + 解析。零 IO、零模型。
 */

export interface ActionOutcome {
  /** 谁做的 */
  actor: string;
  /** 对谁 */
  target: string;
  /** 动词（递帖/送礼/切磋/交手…） */
  verb: string;
  /** 已发生的结果（人话，一行） */
  result: string;
  /** 为什么动（动机，来自 deriveDrives） */
  reason?: string;
  /** 轮次 */
  round: number;
}

/** 详细推演开关的默认（关＝省 token，按需展开） */
export const DETAIL_PROCESS_DEFAULT = false;
/** localStorage key（不碰数据库 schema） */
export const DETAIL_PROCESS_KEY = "novel-smith:detail-process";

/**
 * 结果摘要：默认展示的那一行。必须是有逻辑的状态变更，不是"发生了点什么"。
 * 已经由 world-social-round 的 fresh/line 给出，这里只做归一化收口。
 */
export function summarizeOutcome(o: ActionOutcome): string {
  const who = (o.actor || "有人").trim();
  const to = (o.target || "").trim();
  const reason = o.reason?.trim();
  return [
    `${who}${to ? `向${to}` : ""}${o.verb}：${o.result}`,
    reason ? `（${reason}）` : "",
  ].join("");
}

/**
 * 展开提示词：让模型**复现**这一件事的全程，不是重新判定成败。
 * 成败已经由确定性结果给出（result），模型只写"怎么走到这一步"。
 * 五段固定：起因 → 怎么开口/动手 → 对方怎么应 → 局面怎么变 → 各人记下什么。
 */
export function buildExpandPrompt(input: {
  outcome: ActionOutcome;
  /** 当时的在场者（影响谁看见） */
  present?: string[];
  /** 相关的人物档案一句话（人设/关系） */
  briefs?: string[];
  /** 世界观一句（画风/规则口径） */
  synopsis?: string;
}): string {
  const { outcome: o } = input;
  const lines: string[] = [];
  lines.push("你在复现一件**已经发生**的事，不是重新裁判它成没成。");
  lines.push("按五段写全程，每段一两句话，用这个世界的口吻，不要旁白式总结、不要分点标题。");
  lines.push("");
  lines.push(`【已定的结果（不许改）】第 ${o.round} 轮，${o.actor}${o.target ? `对${o.target}` : ""}${o.verb}——${o.result}`);
  if (o.reason) lines.push(`【他为什么动】${o.reason}`);
  if (input.present && input.present.length) lines.push(`【在场的人】${input.present.join("、")}——只写他们看得见的`);
  if (input.briefs && input.briefs.length) lines.push(`【相关的人】${input.briefs.slice(0, 4).join("；")}`);
  if (input.synopsis) lines.push(`【世界口径】${input.synopsis.slice(0, 120)}`);
  lines.push("");
  lines.push("【五段全程】");
  lines.push("1. 起因：他此刻为什么动了念（接上面的动机，具体）；");
  lines.push("2. 怎么开口或动手：说了什么、做了什么，用他的语气给一句原话；");
  lines.push("3. 对方怎么应：听见没有、怎么想、回了一句什么；");
  lines.push("4. 局面怎么变：谁伤了、谁拿到了什么、谁欠了谁——和上面「已定的结果」对齐；");
  lines.push("5. 各人记下什么：亲历者会记住哪一件，谁知道了、谁不知道（信息差别抹掉）。");
  lines.push("");
  lines.push("只输出这五段文字本身，不要 JSON、不要解释。总共 180-320 字。");
  return lines.join("\n");
}

/** 展开结果的解析：段与段之间用空行或数字序号，宽容收；不硬要求格式 */
export interface ExpandedProcess {
  text: string;
  /** 按段切开（五段，缺的段不补编） */
  stages: string[];
}

export function parseExpandedProcess(raw: string): ExpandedProcess | null {
  const text = (raw || "").trim();
  if (text.length < 20) return null;
  // 去掉模型爱加的 "1." / "一、" 序号，按行收段
  const stages = text.split(/\n+/)
    .map((s) => s.replace(/^\s*(?:\d+[.、]|[一二三四五][、.])\s*/, "").trim())
    .filter(Boolean);
  return { text, stages };
}
