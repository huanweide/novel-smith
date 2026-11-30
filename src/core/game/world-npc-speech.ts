/**
 * NPC ↔ NPC 传音的台词重写（P0-b，2026-11-21）
 *
 * 问题（系统解剖抓到）：
 *   `world-social-round` 调 `runSocialCall(talk, reason=drive.reason)`，
 *   落进线程的 text 是动机本身（"老朋友了，该说句话"）——这是**理由**，不是他会说的话。
 *   玩家在聊天窗看到两个 NPC 传音，读出来像两行日志。
 *
 * 分层纪律：
 *   这里只做纯函数——挑出「本轮新增的 NPC 话」、按 id 换文本。
 *   模型调用留给 HTTP 层（social route 的 step），纯函数层不碰 LLM。
 */
import type { RemoteThread, ThreadMessage } from "./world-inbox";

export interface NpcSpeechTarget {
  threadId: string;
  messageId: string;
  from: string;
  to: string;
  /** 原本的模板文本（动机），给模型当"他想说什么"的线索 */
  seedText: string;
}

/**
 * 找出本轮刚落进线程的 NPC 话（by=npc 且 round=本轮）。
 * 只认这一轮的新消息——历史里已经润色过的绝不再重写一遍（否则每次 step 都在改旧账）。
 */
export function collectNpcSpeech(threads: RemoteThread[], round: number, player: string): NpcSpeechTarget[] {
  const out: NpcSpeechTarget[] = [];
  for (const t of threads || []) {
    for (const m of t.messages || []) {
      if (m.by !== "npc" || m.round !== round) continue;
      const to = (t.members || []).find((n) => n && n !== m.from && n !== player) || player;
      out.push({ threadId: t.id, messageId: m.id, from: m.from, to, seedText: m.text });
    }
  }
  return out;
}

/** 按消息 id 把模型写好的台词换进去（失败的那几条原样保留，绝不吞消息） */
export function applySpeechRewrites(
  threads: RemoteThread[],
  rewrites: Array<{ messageId: string; text: string }>
): RemoteThread[] {
  const byId = new Map<string, string>();
  for (const r of rewrites || []) {
    const txt = String(r.text || "").trim().slice(0, 120);
    if (txt && r.messageId) byId.set(r.messageId, txt);
  }
  if (!byId.size) return threads;
  return threads.map((t) => {
    if (!t.messages.some((m) => byId.has(m.id))) return t;
    const messages: ThreadMessage[] = t.messages.map((m) => {
      const txt = byId.get(m.id);
      return txt ? { ...m, text: txt } : m;
    });
    return { ...t, messages };
  });
}

/** 给模型的一次性批量提示：每人一句，按行给出，顺序与 targets 一致 */
export function speechPrompt(
  targets: NpcSpeechTarget[]
  , setting: string
  , personas?: Array<{ name: string; speech?: string; personality?: string; role?: string }>
  , customVoicePrompt?: string
): string {
  const lines = targets.map((t, i) =>
    `${i + 1}. ${t.from} 想对 ${t.to} 说（本意：${t.seedText.slice(0, 40)}）`
  ).join("\n");
  // 各人的说话方式必须随行给出——批量生成时模型才能写出不同腔调（人设可编写、自定义可追加）
  const voiceNotes = (personas || []).filter((p) => p && (p.speech || p.personality || p.role));
  const byName = new Map(voiceNotes.map((p) => [p.name, p]));
  const perLine = targets.map((t) => {
    const p = byName.get(t.from);
    if (!p) return "";
    const bits = [p.role && `身份：${p.role}`, p.personality && `性情：${p.personality}`, p.speech && `说话方式：${p.speech}`].filter(Boolean);
    return `${t.from}：${bits.join("，")}`;
  }).filter(Boolean);
  return [
    `你在给一段${setting}故事里的角色写传音台词。`,
    "下面每条是「谁想对谁说什么」的本意，把它改写成这个人真会说的一句话。",
    "一句不超过 30 字；不许写旁白、动作、括号；不许加名字前缀。",
    ...(perLine.length ? [`【各人说话方式——必须照做，别一个腔调】\n${perLine.join("\n")}`] : []),
    ...(customVoicePrompt ? [`【玩家额外要求（人设与硬规则优先）】\n${customVoicePrompt.slice(0, 1200)}`] : []),
    "按原顺序一行一句，行数必须与输入条数一致。",
    "",
    lines,
  ].join("\n");
}

/** 把模型的按行输出对齐回 targets（行数不符就只认对上的，多余丢掉） */
export function parseSpeechLines(text: string, targets: NpcSpeechTarget[]): Array<{ messageId: string; text: string }> {
  const lines = String(text || "")
    .split(/\n+/)
    .map((l) => l.replace(/^\s*\d+[.、)]\s*/, "").replace(/^[「『"'＇\s]+|[」』"'＇\s]+$/g, "").trim())
    .filter(Boolean)
    .slice(0, targets.length);
  return lines.map((line, i) => ({ messageId: targets[i].messageId, text: line }));
}
