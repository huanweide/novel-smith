/**
 * 「与此同时」（2026-11-27）
 *
 * 用户定调：「开放世界文字冒险游戏 · **即时演算**」。
 *
 * 这一条解决的是"算了但没人知道"：
 * tick 每轮算出来的既成事实只进事件簿（右栏「推演」），正文里模型未必引用；
 * 玩家跑五轮，世界在背后换了三次当家人，他一次都不知道——即时演算就成了空转。
 *
 * 与「结算单」的区别（这条决定了它能不能出现在正文后面）：
 *  - 结算单是**机制**（获得 X / 好感 +5 / 时间到第 3 日）→ 只在面板里，不上正文；
 *  - 这一条是**内容**（城南漕帮换了当家人）→ 可以像旁白一样跟在正文后。
 * 所以它不写"你如何""系统如何"，只陈述世界发生了什么。
 *
 * 挑选是确定性的，零模型：
 *   同地 +3 / 涉及认识的人 +2 / 天下事 +1 / major +1，≥2 才出，每轮最多 1 条。
 * 纯 local 又跟自己无关的事不打扰（"村口有人骂街"不该在屏幕上晃）。
 */

import type { WorldEvent } from "./world-events";

export interface WorldBeatContext {
  /** 玩家此刻所在（places.current） */
  place?: string;
  /** 玩家认识的名字（角色卡 + 本局实体 + 扮演名） */
  people?: string[];
  /** 本轮正文明确写到的在场人物；他们的异地状态旁白不得与正文同屏打架 */
  presentNames?: string[];
  /** 每轮最多出几条，默认 1；0 = 关 */
  limit?: number;
}

/** 一条事要不要让玩家看见，以及有多该看见。纯函数，可测。 */
export function scoreWorldBeat(
  event: WorldEvent,
  ctx: { place?: string; people?: string[] }
): number {
  if (!event || !event.text) return 0;
  let score = 0;
  const here = (ctx.place || "").trim();
  if (here && event.place && event.place === here) score += 3;
  if (event.scope === "global") score += 1;
  if (event.importance === "major") score += 1;
  const people = (ctx.people || []).filter(Boolean);
  if (people.some((p) => (event.knownBy || []).includes(p) || event.text.includes(p))) score += 2;
  return score;
}

export function describeWorldBeat(fresh: WorldEvent[], ctx: WorldBeatContext = {}): string[] {
  const limit = Math.max(0, Math.trunc(ctx.limit ?? 1));
  if (limit === 0) return [];
  const scored: Array<{ score: number; round: number; text: string }> = [];
  const present = (ctx.presentNames || []).filter(Boolean);
  for (const e of fresh || []) {
    const score = scoreWorldBeat(e, ctx);
    if (score < 2) continue;
    // 例：正文刚写「周捕头站在门口」，末尾却贴「周捕头在矿道闭门不出」。
    // 世界簿仍保留模拟事件，但这句不同屏播报；不能让确定性旁白推翻正文现场。
    if (present.some((name) => e.text.includes(name) && e.place && e.place !== ctx.place)) continue;
    scored.push({ score, round: e.round || 0, text: e.text });
  }
  // 分高的在前；同分取更近的一轮（fresh 内部几乎同轮，这一条只影响可复现的稳定顺序）
  scored.sort((a, b) => b.score - a.score || b.round - a.round);
  return scored.slice(0, limit).map((s) => s.text);
}
