/**
 * bond-law.ts —— 关系三层的判据（纯函数，零 IO）
 *
 * 用户原话（2026-11-28）：
 *   「关系解除也是语义，比如仇敌是客观亲密度，不能解除，兄弟可以解除，
 *     你需要亲自说，或者发帖，llm 推演。」
 *
 * 这句话把关系拆成了三层，混在一起就会做出「解除仇敌」这种按钮：
 *
 *   affinity 客观亲密度（-100..+100）
 *     仇敌不是一个可以开关的状态，是数值跌出来的**读数**。
 *     界面不提供「解除仇敌」——只能靠以后发生的事把数值抬回去。
 *
 *   bond 名分（结义/师门/婚约/盟友）
 *     可以立，也可以废。但废必须走语义程序：当面说（face）或发帖（post）。
 *     血亲不可废——你是他儿子这件事，说一句不算完。
 *     仇敌/对手也不是名分，废不了（它本来就只是数值）。
 *
 *   channel 通道（通/断/寄信）
 *     归 world-contacts 管，这一层不碰。
 */

import type { BondKind } from "./world-contacts";

/** 可以废的名分。血亲不在其中：血缘是事实，不是约定。 */
export const DISSOLVABLE_BONDS: BondKind[] = [
  "sworn",   // 结义
  "master",  // 师父
  "disciple",// 徒弟
  "peer",    // 同门
  "lover",   // 道侣
  "ally",    // 盟友
  "comrade", // 战友
];

/** 不是名分、因此谈不上"解除"的东西 */
export const NOT_A_BOND: BondKind[] = ["enemy", "rival", "acquaintance"];

export interface DissolveGate {
  ok: boolean;
  /** 不允许时给得出理由——界面上灰按钮旁边就显示这句 */
  reason: string;
}

/**
 * 这个名分能不能废。
 *
 * 注意理由要具体到"为什么不行"，不能只说"不行"：
 * 血亲要说明它是事实，仇敌要说明它是数值、该靠以后的事改。
 */
export function canDissolve(bond?: BondKind | null): DissolveGate {
  if (!bond || bond === "acquaintance") {
    return { ok: false, reason: "你们之间没有名分可废——相识不是约定" };
  }
  if (bond === "kin") {
    return { ok: false, reason: "血亲废不掉。你能做的是走远、翻脸，但「他是我兄弟」这件事不会因为一句话改变" };
  }
  if (bond === "enemy" || bond === "rival") {
    return { ok: false, reason: "仇敌/对手不是名分，是你们现在的亲密度读数——它只能被以后发生的事改，不能被「解除」" };
  }
  if (DISSOLVABLE_BONDS.includes(bond)) {
    return { ok: true, reason: "" };
  }
  return { ok: false, reason: "这个名分不在可废之列" };
}

/** 废名分的方式：当面说，或发帖（公开声明） */
export type DissolveVia = "face" | "post";

export interface DissolveEffect {
  /** 名分废掉之后剩什么（相识） */
  bond: BondKind;
  /** 亲密度变化（负数） */
  affinityDelta: number;
  /** 会不会当场滑成仇敌（跌穿 -60） */
  becomesEnemy: boolean;
  /** 一句话交代：这件事在世界上是什么样子 */
  note: string;
}

/**
 * 废名分的后果。
 *
 * 两条路的差别是**有多少人知道**：
 *   face：只有你俩（和旁观者）知道。他可能认，可能不认——认不认是叙事的事，
 *         这里只给"名分消失 + 亲密度下跌"这个客观后果。
 *   post：全城/全派都知道，还有师门、家族、官府可能介入，所以跌得更狠。
 *
 * 注意这里是**客观结算**，不替模型写"他哭了"——那是正文的活。
 */
export function dissolveEffect(input: {
  bond: BondKind;
  affinity: number;
  via: DissolveVia;
}): DissolveEffect {
  const base = input.via === "post" ? -55 : -40;
  const next = Math.max(-100, Math.min(100, (input.affinity || 0) + base));
  return {
    bond: "acquaintance",
    affinityDelta: base,
    becomesEnemy: next <= -60,
    note: input.via === "post"
      ? "帖子贴出去了——这事从两个人的事变成了大家都知道的事"
      : "话当面说完了——只有你们俩（和在场的人）知道",
  };
}

/**
 * 亲密度读出来的标签。
 *
 * 界面显示的是这个，不是"状态"——所以没有"设为仇敌"这种操作，
 * 只有"他现在把你当仇人"这种陈述。
 */
export function affinityLabel(v: number): string {
  if (v <= -60) return "仇敌";
  if (v <= -20) return "敌意";
  if (v < 0) return "冷淡";
  if (v < 20) return "相识";
  if (v < 45) return "亲近";
  if (v < 70) return "交厚";
  return "生死之交";
}

/** 亲密度能不能"直接解除"——永远不能。存在的意义是让调用方读到 false，而不是忘了写。 */
export function canClearAffinity(): false {
  return false;
}
