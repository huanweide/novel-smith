/**
 * roll-trace.ts —— 判定过程日志（2026-11-25）
 *
 * 用户给《鬼谷八荒》的擒拿判定截图作参考：不是甩一个"成功/失败"，
 * 而是一条条列——自身发力 405 / 对方筋力 81 / 对方准备反击 / 招式匹配 /
 * 擒拿成功？——最后才出结论。
 *
 * 抄的是这个**顺序**：条件逐条摆 → 最后落判定。
 * 不抄修仙数值，也不编造我们不掌握的数字：只把检定官已经给出的
 * `reasons[]` 逐条列出来，前面补上"自身条件 / 对方条件 / 情境"的归类，
 * 末尾放 d100 vs 成功率的结论。没有的理由就不写。
 *
 * 铁律：这是**展示层**，不重新判定。成败仍由 roll-arbiter + d100 决定，
 * 这里只把已有的判定依据摊开给玩家看。
 */

export type TraceStage = "self" | "target" | "situation" | "verdict";

export interface TraceLine {
  stage: TraceStage;
  label: string;
  text: string;
  /** 这条依据是加还是减（从理由里的 ± 与措辞粗判，只用于上色，不参与判定） */
  tone?: "plus" | "minus" | "plain";
}

export interface RollTrace {
  lines: TraceLine[];
  /** 一句话结论（末帧，不是全部） */
  verdict: string;
  /** 成败档（沿用引擎 label） */
  label: string;
  d100: number;
  successRate: number;
}

const STAGE_LABEL: Record<TraceStage, string> = {
  self: "自身",
  target: "对方",
  situation: "情境",
  verdict: "判定",
};

export { STAGE_LABEL as TRACE_STAGE_LABEL };

function toneOf(reason: string): TraceLine["tone"] {
  if (/[+＋]|有利|占优|加成|擅长|高于|充分/.test(reason)) return "plus";
  if (/[-－]|不利|劣势|惩罚|低于|不足|受损|戒备|反击/.test(reason)) return "minus";
  return "plain";
}

/** 把一条理由归到自身/对方/情境。归不进就放情境——不丢理由，也不乱猜。 */
function stageOf(reason: string): TraceStage {
  if (/我|自身|本人|修为|能力|装备|体力|精神|伤/.test(reason)) return "self";
  if (/对方|敌|他|对手|敌人|警觉|反击/.test(reason)) return "target";
  return "situation";
}

/**
 * 组装判定日志。
 * 输入就是 SSE `roll` 事件带的四个字段，零模型、零 IO。
 */
export function composeRollTrace(input: {
  d100: number;
  successRate: number;
  label: string;
  reasons?: string[] | undefined;
  /** 行动人话（可空；给了就写进首行） */
  actionText?: string;
}): RollTrace {
  const reasons = (input.reasons || []).map((r) => String(r).trim()).filter(Boolean);
  const lines: TraceLine[] = [];
  if (input.actionText?.trim()) {
    lines.push({ stage: "self", label: "此招", text: input.actionText.trim().slice(0, 60), tone: "plain" });
  }
  for (const r of reasons) {
    lines.push({ stage: stageOf(r), label: STAGE_LABEL[stageOf(r)], text: r, tone: toneOf(r) });
  }
  lines.push({
    stage: "verdict", label: "判定",
    text: `掷 d100 = ${input.d100}，成功率 ${input.successRate}% → ${input.label}`,
    tone: input.d100 <= input.successRate ? "plus" : "minus",
  });
  return {
    lines,
    verdict: `${input.d100} / ${input.successRate}% · ${input.label}`,
    label: input.label,
    d100: input.d100,
    successRate: input.successRate,
  };
}
