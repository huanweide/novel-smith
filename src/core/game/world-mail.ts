/**
 * world-mail.ts —— 寄信（纯函数，零 IO）
 *
 * 用户原话（2026-11-28）：
 *   「如果目前不能聊天联络，断联（不能联络），那么仅支持远程邮寄通信，
 *     你只能发邮件，才能之后接受，或者别人主动联络等，宗旨是玩家不能等待。」
 *
 * 所以信有两个特征，都必须写进类型里，否则很自然会被做成"任务队列"：
 *
 *   ① **单向**：寄出去就是寄出去了，不需要对方同意，也不占着你的手。
 *   ② **不阻塞**：`sendLetter` 只生成一封在路上的信，玩家这一轮就结束了。
 *      界面写的是一句陈述（「信已交给驿卒，脚程约三日」），不是 loading，
 *      也不是"等待回信"——回信是他自己的事，可能永远没有。
 *
 * 到达是**世界的事**（由每轮 tick 扫一遍 `arriveRound`），不是玩家在等。
 */

export interface Letter {
  id: string;
  from: string;
  to: string;
  text: string;
  sentRound: number;
  /** 第几轮到（含）。= sentRound + travelRounds(distance) */
  arriveRound: number;
  /** 寄往哪里（只知道人不知道地方时留空） */
  toPlace?: string;
  status: "in_transit" | "arrived" | "returned";
}

/**
 * 脚程 → 轮数。
 *
 * 0/1 步（同一个城，或隔壁）：下一轮就到。
 * 再远每多一段多一轮；上限 12 轮——不是"永远在路上"，
 * 而是世界变化太快，一封信走十几轮还没到，读起来就像丢了。
 */
export function travelRounds(distance: number): number {
  const d = Math.max(0, Math.floor(Number.isFinite(distance) ? distance : 1));
  if (d <= 1) return 1;
  return Math.min(12, d);
}

export interface MailGate {
  ok: boolean;
  reason: string;
}

/**
 * 能不能寄。
 *
 * 只有一条拦：**不知道他在哪**。
 * 断联、翻脸、仇敌，都拦不住寄信——这正是断联之后唯一还能做的事。
 * 当面时也不需要寄信，直接说就行（但也不禁止，写信托人转交是合理的）。
 */
export function canMail(input: { knownAddress: boolean }): MailGate {
  if (!input.knownAddress) {
    return { ok: false, reason: "不知道他在哪，信寄不到——先打听到去处，或者等他自己露面" };
  }
  return { ok: true, reason: "" };
}

let seq = 0;
function letterId(from: string, to: string, round: number): string {
  seq = (seq + 1) % 1000;
  return `mail_${round}_${from}_${to}_${seq}`.replace(/\s+/g, "");
}

/**
 * 寄一封信。
 *
 * 注意返回值里那句 `note`：它是**陈述**，不是"等待中"。
 * 界面直接用这句话，不要自己再拼一个"正在等待回信"。
 */
export function sendLetter(input: {
  from: string;
  to: string;
  text: string;
  round: number;
  /** 从这儿到他那儿隔几段（同域 1，跨域 2+） */
  distance?: number;
  toPlace?: string;
}): { letter: Letter; note: string } {
  const distance = input.distance ?? 1;
  const arriveRound = input.round + travelRounds(distance);
  const letter: Letter = {
    id: letterId(input.from, input.to, input.round),
    from: input.from,
    to: input.to,
    text: String(input.text || "").slice(0, 600),
    sentRound: input.round,
    arriveRound,
    ...(input.toPlace ? { toPlace: input.toPlace } : {}),
    status: "in_transit",
  };
  const days = travelRounds(distance);
  return {
    letter,
    note: input.toPlace
      ? `信已托出，寄往${input.toPlace}，脚程约${days}日。不用等——回信是他自己的事。`
      : `信已托出，脚程约${days}日。不用等——回信是他自己的事。`,
  };
}

/**
 * 每轮扫一遍：谁的信到了。
 *
 * 到期的标记 arrived（回信由 NPC 主动行动去写，不由这里写），
 * 其余原样留在路上。**没有"催促"这个动作**——信在路上就是世界状态。
 */
export function tickLetters(
  letters: Letter[],
  round: number
): { arrived: Letter[]; still: Letter[] } {
  const arrived: Letter[] = [];
  const still: Letter[] = [];
  for (const l of letters || []) {
    if (l.status === "in_transit" && round >= l.arriveRound) {
      arrived.push({ ...l, status: "arrived" });
    } else {
      still.push(l);
    }
  }
  return { arrived, still };
}

/** 这封信在路上还要几轮（0 = 已到）。只用于显示，不用于阻塞。 */
export function roundsLeft(letter: Letter, round: number): number {
  return Math.max(0, letter.arriveRound - round);
}
