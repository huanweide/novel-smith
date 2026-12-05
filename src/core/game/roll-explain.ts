/**
 * 把一次 d100 判定翻译成玩家看得懂的一句话（2026-12-05）
 *
 * 用户原话：「他投个 17，告诉我 55% 成功率成功了，就是看不太懂。」
 *
 * 规则（judgeRoll）：
 *   · d100 ≤ 10                → 大成功（天幸，恒定 10%）
 *   · d100 ≤ 成功率            → 成功；若离成功率只差 8 点以内 → 勉强成功（要付代价）
 *   · d100 > 成功率            → 失败
 *   · d100 ≥ 96 且超出 40 点   → 大失败
 *
 * 纯函数，零 LLM，可单测。
 */

export function explainRoll(d100: number, successRate: number, label: string): string {
  const rate = Math.round(successRate);
  if (label === "大成功") {
    return `掷出 ${d100}，落在 1–10 的幸运区间：无论这件事多难，这一掷都算大成功。`;
  }
  if (label === "大失败") {
    return `掷出 ${d100}，比目标 ${rate}% 高出 ${d100 - rate} 点，且已经到 96 以上——弄巧成拙，大失败。`;
  }
  if (label === "失败") {
    return `掷出 ${d100}，大于目标 ${rate}%——这一步被挡了回来。`;
  }
  if (label === "勉强成功") {
    return `掷出 ${d100}，只比目标 ${rate}% 低 ${rate - d100} 点，压线过关——算成功，但要付代价。`;
  }
  return `掷出 ${d100}，小于目标 ${rate}%，还留 ${rate - d100} 点余量——顺利成功。`;
}

/** 判定尺上的区域：1-10 天幸区、成功区、失败区 */
export function rollZones(successRate: number): {
  luckyEnd: number;
  passEnd: number;
} {
  const rate = Math.max(1, Math.min(99, Math.round(successRate)));
  return { luckyEnd: 10, passEnd: rate };
}
