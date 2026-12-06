/**
 * 战录正文归档（2026-12-06 QA）。
 *
 * 战斗舞台里的后续推演和收手叙述如果只存在 data/battles/*.json，
 * 章末导出、digest 与刷新后的正文都会漏掉战斗结局。这里生成固定格式的
 * 追加块，由 /api/game/battle 写回触发回合的 GameState.narrative。
 *
 * 约束：
 *  - 第 1 轮是触发战斗的原始正文，已经在 GameState 里，不重复追加；
 *  - 每次用“截至当前的全部战录”重建同一小节，重复请求不会叠罗汉；
 *  - 不改物品、回合数和 plotProgress，只补叙事与 wordCount。
 */
export function battleAppendix(battleId: string, narration: string): string {
  const body = String(narration || "").trim();
  if (!body) return "";
  return `【战录·${battleId}】\n${body}`;
}

/** 把某一场战斗截至当前的全部推演/收手正文合并进原正文；同一战斗只保留一个小节。 */
export function mergeBattleNarrative(
  original: string,
  battleId: string,
  narration: string,
): { narrative: string; addedChars: number } {
  const base = String(original || "").trim();
  const block = battleAppendix(battleId, narration);
  if (!block) return { narrative: base, addedChars: 0 };

  // 先移除这一场已有的战录块，再把最新完整状态放回正文末尾。
  const without = base.replace(new RegExp(`\\n*【战录·${escapeRegExp(battleId)}】[\\s\\S]*?(?=\\n*【战录·|$)`, "g"), "").trim();
  const prevLen = base.length;
  const next = `${without}\n\n${block}`.trim();
  return { narrative: next, addedChars: Math.max(0, next.length - prevLen) };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
