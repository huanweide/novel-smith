/**
 * action-input.ts —— 玩家那条输入框的判据（纯函数，零依赖）
 *
 * 用户原话（2026-11-28）：「正文包括括号就发不出去了」。
 *
 * 真机证据：那个游戏本玩了 14 轮，`playerAction` 里带全角括号的**一条都没有**；
 * 而输入框是 `<input>` + `onKeyDown` 直接发送，没有判输入法组合态。
 * 中文输入法打「（」要按 Enter 上屏——这一下被当成发送，于是只发出半个括号，
 * 服务端拿着一个「（」去生成，白烧一次调用（日志里那三次 AbortError 就是它）。
 *
 * 所以这里收两件判断，都是**纯函数**，前后端可共用、可测：
 *   1. 这个键该不该当"发送"（组合态里的 Enter 永远不是发送）
 *   2. 这段字够不够成一次行动（只剩标点就不发，把内容留在框里）
 */

/** 键盘事件里我们真正在意的两个字段（不依赖 DOM 类型，测起来方便） */
export interface KeyLike {
  key?: string;
  shiftKey?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
  isComposing?: boolean;
}

/**
 * 输入法正在上屏。
 *
 * 为什么两个都判：Chrome/Safari 的 `isComposing` 在 compositionend 之后到
 * keydown 之间可能已经变 false，而 keyCode 仍是 229；只判一个会漏。
 */
export function isComposing(e: KeyLike): boolean {
  if (e.nativeEvent?.isComposing) return true;
  if (e.isComposing) return true;
  // 229 = IME 处理中（老浏览器 / 中文输入法上屏那一下）
  if (e.keyCode === 229) return true;
  return false;
}

/**
 * 这个键该不该发送。
 *
 * 规则：Enter 发送；Shift+Enter 换行（写长一点的行动）；组合态一律不动。
 * 不用 Ctrl+Enter 之类的花活——玩家记不住第二套快捷键。
 */
export function shouldSendOnKey(e: KeyLike, composing?: boolean): "send" | "newline" | "ignore" {
  if (composing || isComposing(e)) return "ignore";
  if (e.key !== "Enter") return "ignore";
  if (e.shiftKey) return "newline";
  return "send";
}

/** 只留"有分量"的字符：空白、标点、符号全去掉（中文标点也在 \p{P} 里） */
export function solidChars(raw: string): string {
  return String(raw ?? "").replace(/[\s\p{P}\p{S}]/gu, "");
}

export interface ActionInputCheck {
  ok: boolean;
  /** 通过时给出去掉首尾空白的原文——**不删括号、不改字** */
  text: string;
  /** 不通过时给一句人话，界面直接显示，不用玩家猜 */
  reason?: string;
}

/**
 * 这段字能不能发。
 *
 * 判据只有一条：去掉空白和标点之后，还剩至少一个实字。
 * 单字动作（「走」「等」）是合法的；「（」「（）」「……」「？？」不是。
 * 原文里的括号一律保留——它是行动的一部分（「（低声）别回头」）。
 */
export function checkActionInput(raw: string): ActionInputCheck {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, text: "", reason: "还没写要做什么" };
  if (!solidChars(text)) return { ok: false, text, reason: "只有标点——再说一句要做什么" };
  return { ok: true, text };
}
