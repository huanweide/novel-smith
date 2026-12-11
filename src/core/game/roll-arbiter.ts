/**
 * Roll 检定官（跑团化 P0-4 进阶，2026-11-08）
 *
 * 核心理念：
 * 1. 纯随机不对——成功率必须随能力/情境动态变化（COC 式 d100≤成功率）
 * 2. 力量体系全类型适配——修仙境界/都市技能/西幻等级的「翻译」交给 LLM 常识，
 *    检定官只输出相对成功率，不造任何书-specific 数值系统
 * 3. AI 只裁难度不裁结果——骰子掷出后结果既定，叙事 AI 必须如实演绎（AI 只演不判不变）
 * 4. 防退化三件套：连胜骄敌（防无敌）/ 命运保底（防全败劝退）/ 重复惩罚（防卡 bug）
 *
 * 检定官 = 一次轻量 LLM 调用（disableThinking，~200 token，1-2s），
 * 输入角色能力要点+最近剧情+行动，输出基础成功率与透明理由。
 */

import { completeText } from "@/core/llm/client";
import { safeParseAIJson } from "@/lib/json-parser";

export interface RollContextInput {
  /** 行动文本 */
  actionText: string;
  /** 行动类型 */
  actionType: string;
  /** 行动目标（可空） */
  target?: string;
  /** 玩家角色能力要点（角色卡 background/abilities 节选） */
  personaBrief: string;
  /** 最近叙事节选（最后 1-2 轮） */
  recentNarrative: string;
  /** 背包/装备要点（武器神兵等影响判定） */
  itemsBrief: string;
  /** 玩家完整背景：身份/地位/势力/境界/关系/伤情（硬事实） */
  backgroundBrief?: string;
  /** 目标背景：身份/势力/境界 */
  targetBrief?: string;
  /** 当前场景：地点、时间、在场的人（与正文模型看到的一致） */
  sceneBrief?: string;
  /** 章节上下文：本章章纲、本章已发生的事（长期记忆） */
  chapterBrief?: string;
  /** 最近几轮玩家行动（意图链）：让裁决官知道这件事从哪来 */
  recentActions?: string;
  /** 动态调整（连胜/连败/重复） */
  adjustments: Array<{ reason: string; value: number }>;
}

export interface RollVerdict {
  /** AI 裁定基础成功率 20-95 */
  baseRate: number;
  /** 情境修正明细（透明可读，增强代入感） */
  reasons: string[];
  /** 应用动态调整与身份上下限后的最终成功率（1-99 收口） */
  finalRate: number;
  /** 裁定一句话（注入 prompt 与骰面卡） */
  note: string;
  /** 检定官认定的「事件性压制」成功率下限（它自己判断，不是正则分类） */
  floor?: number;
  /** 检定官认定的成功率上限（身份/实力差距大到几乎不可能） */
  cap?: number;
  /** 检定官从档案里读出的身份/背景硬事实（展示给玩家） */
  identityFacts?: string[];
  /** 这一轮是否值得投骰：必成/必败/纯流程 → false，正文直接推进 */
  shouldRoll: boolean;
  /** 检定官理解的「整件事」（不是单个中间环节） */
  eventGist: string;
  /** 这件事要经过的现实阶段：正文本轮只推进第一段，不得一步到位 */
  stages: string[];
  /** 成败分别意味着什么 */
  stakes?: string;
}

const ARBITER_SYSTEM = `你是这部互动小说的「事件裁决官」。玩家输入的是作者意图，不是既成事实。你要判断的是**整件事**，不是某个中间环节。

第一步 · 复述事件（eventGist）
一句话说清：主角想让谁、做什么；阻力与变量在哪；牵涉哪些人。
例：玩家说「让太监去跟父皇说我要换通关文书，还要赐一位三品以上的贵女」——
eventGist =「九皇子托太监向父皇传话：更换通关文书，并求赐三品以上贵女」。
不要把事件说成「太监会不会传话」——那是过程，不是事件本身。

第二步 · 决定这一轮要不要骰子（shouldRoll）
- 日常寒暄、赶路、穿衣、吃饭、纯信息询问、没有真实阻力的流程 → false。
- 身份/权势差距大到结果无可争议（皇子令平民让路、父皇给受宠皇子办一件小事）→ false，正文直接写顺。
- 几乎必败且没有运气空间（凡人正面拦皇帝）→ false，正文直接写失败或不被理会。
- 有真实不确定性、结果会改变后续走向（求人办事、说服、谈判、偷窃、潜入、战斗、赌命、当众对抗）→ true。
- 战斗一律 true（除非已经分出胜负、只是收尾）。
宁可不投，也不要为了仪式感投；普通推进轮次不该出现骰子。

第三步 · 若投骰，判的是「这件事的整体走向」
- 不是「太监听不听话」，而是「这件事最终能不能办成、能办到哪一步、要付什么代价」。
- successRate = 整件事走向顺利的概率（0-100）。
- minRate / maxRate：只有事件级的不可置疑压制、或绝境，才给；否则 null。
- 同一件事的后续阶段不要重复投骰：一次骰子定的是大方向。

第四步 · 给出现实阶段（stages）
把这件事拆成 2-5 个阶段。例：
["太监传话", "父皇知悉并表态", "父皇决定是否同意/选人", "下旨或安排"]
正文本轮只推进第一段，绝不能一步到位。

身份与能力：
- 身份、地位、势力、官职、种族、血脉、特殊能力、境界都是**硬事实**。不能因为不是常见身份（外星人、器灵、龙裔、AI、转世者……）就当普通人。
- 事件性质决定权重：社交/权势/命令/谈判里身份权重最大；战斗里境界、招式、兵刃为主；偷窃/潜入/机关/追踪里身份基本不参与，看本事、工具、时机、情报。
- 体质/精神/伤势只在战斗、逃亡、重伤硬扛时算；日常社交不拿血条当理由。
- 不受待见/失势只减态度，不抹掉身份。

输出 JSON：
{"eventGist":"一句话","shouldRoll":true或false,"successRate":整数,"minRate":整数或null,"maxRate":整数或null,"stages":["阶段1","阶段2"],"stakes":"成了怎样／没成怎样","identityFacts":["身份/背景硬事实"],"reasons":["逐条理由±修正"],"note":"一句话裁定理由"}`;

/**
 * 检定官：轻量 LLM 调用裁定基础成功率。
 * 任何异常（配置缺失/解析失败）→ 兜底 55%，不阻断游戏。
 */
export async function arbitrateRoll(input: RollContextInput): Promise<RollVerdict> {
  let baseRate = 55;
  let reasons: string[] = [];
  let note = "按一般难度裁定";
  let floor: number | undefined;
  let cap: number | undefined;
  let identityFacts: string[] = [];
  let shouldRoll = true;
  let eventGist = String(input.actionText || "").slice(0, 120);
  let stages: string[] = [];
  let stakes: string | undefined;

  try {
    // 没有档案时不能默认「普通人」——那正是用户反对的。交给事件与常识判断。
    const profile = input.backgroundBrief || input.personaBrief || "（角色卡没有提供背景，按行动本身与常识判断）";
    const prompt = `【玩家完整档案（硬事实，优先于能力）】${profile}

【目标背景】${input.targetBrief || "（没有可比的背景档案）"}

【当前场景】${input.sceneBrief || "（未提供）"}

【章节与前情】${input.chapterBrief || "（未提供）"}

【最近几轮玩家的动作】${input.recentActions || "（无）"}

【角色能力要点】${input.personaBrief || "（角色卡没有提供能力细节）"}

【随身物品】${input.itemsBrief || "（无特殊装备）"}

【最近正文】${input.recentNarrative.slice(-800)}

【本轮作者意图】${input.actionText}${input.target ? `（涉及：${input.target}）` : ""}
${input.adjustments.length > 0 ? `\n【已应用的动态调整】${input.adjustments.map((a) => `${a.reason}${a.value > 0 ? "+" : ""}${a.value}`).join("、")}` : ""}

请先复述整件事，再决定这一轮要不要骰子；要投骰时裁的是这件事的整体走向。`;

    const raw = await completeText(ARBITER_SYSTEM, prompt, {
      maxTokens: 800,
      temperature: 0.2,
      json: true,
    });

    // 复用章纲同款提取（json:true 下模型可能包 JSON 信封）
    const parsed = safeParseAIJson(extractJson(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rate = (parsed as any).successRate;
      if (typeof rate === "number" && rate > 0 && rate < 100) baseRate = Math.round(rate);
      if (Array.isArray((parsed as any).reasons)) {
        reasons = (parsed as any).reasons.filter((r: any) => typeof r === "string").slice(0, 4);
      }
      if (Array.isArray((parsed as any).identityFacts)) {
        identityFacts = (parsed as any).identityFacts
          .filter((r: any) => typeof r === "string" && r.trim())
          .slice(0, 4);
      }
      const minRate = (parsed as any).minRate;
      if (typeof minRate === "number" && minRate >= 1 && minRate <= 99) floor = Math.round(minRate);
      const maxRate = (parsed as any).maxRate;
      if (typeof maxRate === "number" && maxRate >= 1 && maxRate <= 99) cap = Math.round(maxRate);
      if (typeof (parsed as any).shouldRoll === "boolean") shouldRoll = (parsed as any).shouldRoll;
      if (typeof (parsed as any).eventGist === "string" && (parsed as any).eventGist.trim()) {
        eventGist = (parsed as any).eventGist.trim().slice(0, 120);
      }
      if (Array.isArray((parsed as any).stages)) {
        stages = (parsed as any).stages
          .filter((s: any) => typeof s === "string" && s.trim())
          .map((s: string) => s.trim().slice(0, 40))
          .slice(0, 5);
      }
      if (typeof (parsed as any).stakes === "string" && (parsed as any).stakes.trim()) {
        stakes = (parsed as any).stakes.trim().slice(0, 120);
      }
      if (typeof (parsed as any).note === "string" && (parsed as any).note) {
        note = (parsed as any).note.slice(0, 80);
      }
    }
  } catch {
    // 检定官不可用 → 兜底 55%，游戏不中断
    reasons = ["（检定官离线，按一般难度）"];
  }

  // 上下限由检定官按事件给；若模型自相矛盾（上限低于下限），上限作废，避免成功率被夹死
  if (floor !== undefined && cap !== undefined && cap < floor) cap = undefined;

  // 动态调整叠加，再应用检定官给的事件性上下限，最后收口 1-99
  // （永远不出现绝对成败——骰子必须有意义）
  const adjustTotal = input.adjustments.reduce((s, a) => s + a.value, 0);
  let finalRate = baseRate + adjustTotal;
  if (floor !== undefined) finalRate = Math.max(finalRate, floor);
  if (cap !== undefined) finalRate = Math.min(finalRate, cap);
  finalRate = Math.max(1, Math.min(99, finalRate));

  // 身份硬事实是「玩家看得懂为什么」的一部分，放在理由最前面
  if (identityFacts.length > 0) {
    reasons = [`身份/背景硬事实：${identityFacts.join("；")}`, ...reasons];
  }

  return {
    baseRate,
    reasons,
    finalRate,
    note,
    shouldRoll,
    eventGist,
    stages,
    ...(stakes ? { stakes } : {}),
    ...(floor !== undefined ? { floor } : {}),
    ...(cap !== undefined ? { cap } : {}),
    ...(identityFacts.length > 0 ? { identityFacts } : {}),
  };
}

/** json:true 输出可能包信封，剥出 JSON 主体（章纲 extractOutlineText 的姐妹逻辑） */
function extractJson(raw: string): string {
  const trimmed = (raw || "").trim();
  const m = trimmed.match(/\{[\s\S]*\}/);
  return m ? m[0] : trimmed;
}

// ─── 动态调整计算（纯函数，可单测）─────────────────────────────

export interface RollStats {
  winStreak: number;
  loseStreak: number;
  /** 上次行动指纹（actionType+actionText 前 40 字+target），用于重复检测 */
  lastKey: string;
  repeatCount: number;
  /** 本章剩余重骰次数（null=未初始化；-1=无限；每次开新章重置） */
  rerollsLeft?: number;
}

/**
 * 防退化三件套：连胜骄敌 / 命运保底 / 重复惩罚。
 * - 连胜每 +1 → 成功率 -10（封顶 -30）：一直赢，世界提高警惕
 * - 连败 ≥2 → 成功率 +15：命运保底，不全败劝退
 * - 同一行动重复 → 每次重复 -15（如反复撬同一把锁，锁已变形）；≥3 次固定低值
 */
export function computeAdjustments(stats: RollStats, actionKey: string): Array<{ reason: string; value: number }> {
  const adj: Array<{ reason: string; value: number }> = [];
  const isRepeat = stats.lastKey === actionKey;

  if (isRepeat) {
    const rep = stats.repeatCount + 1;
    if (rep >= 3) {
      adj.push({ reason: `同一方式已尝试${rep}次，此路渐被堵死`, value: -25 });
    } else {
      adj.push({ reason: `同一方式重复尝试（第${rep}次）`, value: -15 });
    }
  } else if (stats.winStreak >= 2) {
    adj.push({ reason: `连胜${stats.winStreak}轮，对手与局势已警惕`, value: -Math.min(30, stats.winStreak * 10) });
  } else if (stats.loseStreak >= 2) {
    adj.push({ reason: `连败${stats.loseStreak}轮，命运保底`, value: 15 });
  }
  return adj;
}

/** 掷骰后更新动态状态（纯函数） */
export function nextRollStats(prev: RollStats, actionKey: string, success: boolean): RollStats {
  const isRepeat = prev.lastKey === actionKey;
  return {
    winStreak: success ? prev.winStreak + 1 : 0,
    loseStreak: success ? 0 : prev.loseStreak + 1,
    lastKey: actionKey,
    repeatCount: isRepeat ? prev.repeatCount + 1 : 0,
  };
}

/**
 * 生成这一次 d100。
 *
 * 2026-12-11：玩家可按停骰子，按停那一刻在**前端**掷出点数并随请求带回来（forcedD100）。
 * 服务端只认这个数，绝不再抽一次——否则玩家看到 37、判定按 82，等于造假。
 * 没有带点数时（正常自动落定）才在服务端掷，仍是本地规则层的事，与模型无关。
 */
export function pickD100(forced?: unknown): number {
  if (Number.isInteger(forced) && Number(forced) >= 1 && Number(forced) <= 100) return Number(forced);
  return 1 + Math.floor(Math.random() * 100);
}

/** d100 + 最终成功率 → 五档结果（COC 式：骰值≤成功率成功；压线=勉强；≤5 或压极限=大成功） */
export function judgeRoll(d100: number, finalRate: number): {
  key: "critical_fail" | "fail" | "partial" | "success" | "critical_success";
  label: string;
  success: boolean;
} {
  // 高幸运保底（2026-12-05 用户令）：d100 1-10（10%）恒定判大成功，不再要求 ≤成功率。
  // 哪怕实力极弱、成功率只有 1%，也保留这个「大幸运」窗口——作者意图可能撞上意外之喜。
  if (d100 <= 10) {
    return { key: "critical_success", label: "大成功", success: true };
  }
  if (d100 <= finalRate) {
    // 压线成功（成功率-margin 内）→ 勉强成功带代价
    if (finalRate - d100 <= 8) {
      return { key: "partial", label: "勉强成功", success: true };
    }
    return { key: "success", label: "成功", success: true };
  }
  // 失败侧：骰值极高（≥96）且远超成功率 → 大失败（灾难性）
  if (d100 >= 96 && d100 - finalRate >= 40) {
    return { key: "critical_fail", label: "大失败", success: false };
  }
  return { key: "fail", label: "失败", success: false };
}

/** 成功率的中文梯度（注入 prompt 帮叙事 AI 理解难度语义） */
export function rateLabel(rate: number): string {
  if (rate >= 85) return "手到擒来";
  if (rate >= 70) return "颇有把握";
  if (rate >= 55) return "五五之数偏乐观";
  if (rate >= 40) return "五五之数偏凶险";
  if (rate >= 25) return "希望渺茫";
  return "几乎不可能";
}
