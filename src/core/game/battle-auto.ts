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
/** 切磋/比武也是明确的交手意图；旧词表只认厮杀，导致从人物卡点“切磋”永远不接战。 */
const SPAR_WORDS = /(切磋|比武|比试|过招|试招|拆招)/;
/**
 * 条件/意愿句不是“已经打起来”（2026-12-06 QA）。
 * 「它若扑上来，我就刺它咽喉」「要是周恒敢动手，我便拔剑」都只是预案。
 * 去掉这些从句后再判断 explicit，避免把设想当成战斗事实。
 */
const CONDITIONAL_ACTION = /(?:若|如果|假如|要是|一旦|万一|倘若|假使|只要|除非)[^。！？\n]*(?:。|！|？|\n|$)/g;
const REPORTED_SPEECH = /(?:传来|听到|听见|远处|隐约|声音|嗓音|喝道|喊道|说道|说：|道：)/;
/** “不主动出手 / 没有拔刀 / 并未攻击”是否定预案，不能当成已经交手。 */
const NEGATED_ACTION = /(?:绝不|决不|并不|并未|未曾|没有|没|未|别|勿|不必|不用|不再|不主动|不先|不)[^。！？\n]{0,12}?(?:出手|动手|攻击|交手|厮杀|拔刀|出剑|刺|砍|杀)/g;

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
  const factualAction = actionText.replace(CONDITIONAL_ACTION, "").replace(NEGATED_ACTION, "");
  const explicit = actionType === "combat" || ACTION_WORDS.test(factualAction) || SPAR_WORDS.test(factualAction);
  if (!explicit && !BATTLE_WORDS.test(narrative)) return null;

  const me = String(input.playAsName || "").trim();
  const known = new Set((input.knownNames || []).map((n) => String(n || "").trim()).filter(Boolean));
  // 自定义行动常常没有结构化 target（“我刺向周恒”），从玩家原话补目标。
  // 只在行动文本里找已知角色，不能从整段正文猜，否则仍可能把远处被提及者拉进来。
  const actionTarget = explicit ? Array.from(known)
    .filter((n) => n !== me && looksLikePersonName(n))
    .sort((a, b) => b.length - a.length)
    .find((n) => {
      const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // “与周恒切磋 / 刺向周恒 / 对周恒出手”才是目标；
      // “先看清苏晚晴的伤势，不主动出手”只是同句提到，不能拉她参战。
      return new RegExp(`(?:刺向|砍向|杀向|攻向|扑向|出手攻击|攻击|冲向|对|向|与|和|同)${escaped}`).test(factualAction)
        || new RegExp(`${escaped}[^。！？\\n]{0,16}(?:切磋|比武|比试|过招|试招|交手)`).test(factualAction);
    }) || "" : "";
  const targetName = String(input.target || "").trim() || actionTarget;
  const names = Array.from(known).filter((n) => looksLikePersonName(n) && narrative.includes(n));

  // 玩家明确出手、点名了目标：正文即使没写玩家名字，也按这一战接
  if (explicit && me && targetName && targetName !== me
    && looksLikePersonName(me) && looksLikePersonName(targetName)
    && (known.has(targetName) || names.includes(targetName))) {
    return { left: me, right: targetName };
  }

  if (names.length < 2) return null;
  if (me && names.includes(me)) {
    // 有明确攻击动词却没有点目标时，不能从正文里随便挑一个 NPC。
    // 否则“按住短匕观察苏晚晴，不主动出手”会被拼成玩家 vs 苏晚晴。
    if (!targetName) return null;
    const targetInNarrative = names.includes(targetName);
    // 行动已明确指向目标（“刺向周恒”“与周恒切磋”）时，允许正文用第二人称省略姓名；
    // 没有结构化/行动目标时，上面已经 return，不靠这段猜。
    if (!targetInNarrative) return null;
    return { left: me, right: targetName };
  }

  // 没有扮演者时，不能仅凭两个名字同时出现就宣布他们在打架。
  // 「周恒的嗓音从远处传来」是提及，不是参战；必须有明确的同场交战句。
  const two = names.filter((n) => n !== me);
  if (two.length < 2) return null;
  const clash = new RegExp(`(?:${two.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[^。！？\\n]{0,80}(?:交手|厮杀|缠斗|打起来|战作一团|对砍|斗在一处|拔刀相向)|(?:交手|厮杀|缠斗|打起来|战作一团|对砍|斗在一处)[^。！？\\n]{0,80}(?:${two.join("|")})`);
  const factualLines = narrative.split(/\n+/).filter((line) => !REPORTED_SPEECH.test(line));
  if (!factualLines.some((line) => clash.test(line))) return null;
  return { left: two[0], right: two[1] };
}
