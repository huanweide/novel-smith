/**
 * 自动接战判别（2026-12-05）
 *
 * 正文里谁打起来，就把这一场接进战斗舞台。判据全部是确定性的：
 *   ① 有战斗语汇（交手/厮杀/拔刀…），或玩家这轮明确是 combat / 攻击动作；
 *   ② 正文里同时出现至少两个「有名有姓」的角色；
 *   ③ 玩家在场且被点到 → 玩家 vs 目标；玩家不在场 → 正文里的前两个有名者。
 * 纯函数，零 LLM，可单测；泛称/称号（店小二、将军、小丁）不参战。
 */

import { looksLikePersonName } from "./character-admission";

const BATTLE_WORDS = /(交手|厮杀|战作一团|打起来|拔刀相向|缠斗|迎战|对砍|斗在一处|混战|浴血|亮剑|出手)/;
const ACTION_WORDS = /(杀|砍|刺|攻击|出手|动手|交手|厮杀|拔刀|出剑)/;

export interface AutoBattleInput {
  narrative: string;
  actionType?: string;
  actionText?: string;
  playAsName?: string;
  target?: string;
  /** 已知角色名（角色卡 / 关系 / 实体表） */
  knownNames: string[];
}

export interface AutoBattlePair {
  left: string;
  right: string;
}

export function detectAutoBattle(input: AutoBattleInput): AutoBattlePair | null {
  const narrative = String(input.narrative || "").trim();
  if (!narrative) return null;
  const actionType = String(input.actionType || "");
  const actionText = String(input.actionText || "");
  const explicit = actionType === "combat" || ACTION_WORDS.test(actionText);
  if (!explicit && !BATTLE_WORDS.test(narrative)) return null;

  const me = String(input.playAsName || "").trim();
  const targetName = String(input.target || "").trim();
  const known = new Set((input.knownNames || []).map((n) => String(n || "").trim()).filter(Boolean));
  const names = Array.from(known).filter((n) => looksLikePersonName(n) && narrative.includes(n));

  // 玩家明确出手、点名了目标：正文即使没写玩家名字，也按这一战接
  if (explicit && me && targetName && targetName !== me
    && looksLikePersonName(me) && looksLikePersonName(targetName)
    && (known.has(targetName) || names.includes(targetName))) {
    return { left: me, right: targetName };
  }

  if (names.length < 2) return null;
  if (me && names.includes(me)) {
    const right = targetName && targetName !== me && names.includes(targetName)
      ? targetName
      : names.find((n) => n !== me) || "";
    return right && right !== me ? { left: me, right } : null;
  }

  const two = names.filter((n) => n !== me);
  return two.length >= 2 ? { left: two[0], right: two[1] } : null;
}
