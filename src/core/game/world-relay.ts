/**
 * NPC 互通信（豁免门禁）+ 传话变形 + 信息裂变（第 3 期 + 第 4 期）
 *
 * 铁律：
 *   - NPC 之间可以给任何人递话（豁免认识门禁），采用「名字+信息」轻量结构。
 *   - 唯一防刷闸：每人每拍 <= 2 条（capNpcMessages），不做性格关键字硬筛或判定堆。
 *   - 传话变形：带人设+立场让 LLM 自行组织话术，不写枚举。
 */

import { appendEvent, type NpcEvent } from "./world-memory";
import { noteMention, type HeardEntry } from "./world-heard";
import { isPlayerAlias } from "./world-social";
import { isGenericName } from "./character-admission";

export interface NpcMessage {
  from: string;
  to: string;
  what: string;
  round: number;
  kind?: "relay" | "confide" | "sos" | "chat";
}

export interface RelaySeed {
  npc: string;
  kind: "order" | "grudge" | "sos";
  reason: string;
  candidates: string[];
  persona?: string;
  originalText?: string;
}

/**
 * 唯一防刷限流：每人每拍最多发 maxPerNpc（默认 2）条互通信。
 * 过滤掉无效人名与自言自语。
 */
export function capNpcMessages(list: NpcMessage[], maxPerNpc = 2): NpcMessage[] {
  const cap = Math.max(1, Math.trunc(maxPerNpc));
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const out: NpcMessage[] = [];
  for (const m of list || []) {
    const from = String(m?.from || "").trim().slice(0, 20);
    const to = String(m?.to || "").trim().slice(0, 20);
    const what = String(m?.what || "").trim().slice(0, 120);
    if (!from || !to || !what || from === to) continue;
    if (isPlayerAlias(from) || isGenericName(from) || isPlayerAlias(to) || isGenericName(to)) continue;
    const dedup = `${from}|${to}|${what.slice(0, 24)}`;
    if (seen.has(dedup)) continue;
    const used = counts.get(from) || 0;
    if (used >= cap) continue;
    seen.add(dedup);
    counts.set(from, used + 1);
    out.push({
      from,
      to,
      what,
      round: Math.max(0, Math.trunc(m.round) || 0),
      ...(m.kind ? { kind: m.kind } : {}),
    });
  }
  return out;
}

/**
 * 将 NPC 互通信照实落账：
 *   - 记入收信方 heard（from = 发信人，有出处）
 *   - 写入 NpcEvent（kind="rumor", knownBy=[from, to], weight="notable"）
 */
export function applyNpcMessages(input: {
  messages: NpcMessage[];
  heard?: HeardEntry[];
  events?: NpcEvent[];
  round: number;
  seed: number;
}): {
  heard: HeardEntry[];
  events: NpcEvent[];
  applied: NpcMessage[];
} {
  let heard = input.heard || [];
  let events = input.events || [];
  const applied = capNpcMessages(input.messages, 2);

  for (const m of applied) {
    const noted = noteMention(heard, {
      name: m.from,
      desc: m.what.slice(0, 80),
      from: m.from,
      round: input.round,
    });
    heard = noted.list;

    events = appendEvent(events, {
      line: `${m.from}托人带话给${m.to}：「${m.what.slice(0, 80)}」`,
      kind: "rumor",
      who: [m.from, m.to],
      knownBy: [m.from, m.to],
      round: input.round,
      weight: "notable",
      seed: input.seed,
    });
  }

  return { heard, events, applied };
}

/**
 * 打包一次轻量调用的提示词：由模型带着各自人设、立场决定怎么传话（或沉默）。
 * 不设判定枚举——传歪、吐槽、求救、夹带私货皆为自然涌现。
 */
export function buildRelayBatchPrompt(seeds: RelaySeed[]): { system: string; user: string } {
  const lines = (seeds || []).slice(0, 4).map((s, idx) => {
    const tag = s.kind === "order" ? "玩家吩咐" : s.kind === "sos" ? "急需脱困求救" : "积怨倾诉";
    return [
      `${idx + 1}. 【${s.npc}】(${tag})`,
      s.persona ? `   人设：${s.persona.slice(0, 100)}` : "",
      `   缘由：${s.reason.slice(0, 100)}`,
      s.originalText ? `   原话/事项：${s.originalText.slice(0, 80)}` : "",
      s.candidates.length ? `   可递话对象：${s.candidates.slice(0, 6).join("、")}` : "",
    ].filter(Boolean).join("\n");
  });

  return {
    system: [
      "你是群像推演器。根据每个角色的性格、立场与处境，决定他要不要向上述可递话对象传递消息，以及怎么说。",
      "他可以照实转告，也可以按自己的口吻添油加醋、吐槽、阳奉阴违或改口求救；孤僻或不想说就省略该人。",
      "只输出一个 JSON 数组，每项格式：{\"from\":\"发信人\",\"to\":\"收信人\",\"what\":\"他实际说出口的一句话（<=60字）\"}；没人要说话就输出 []。",
      "不要解释、不要代码围栏。",
    ].join("\n"),
    user: lines.join("\n\n"),
  };
}

/** 容错解析模型输出的互通信数组 */
export function parseRelayBatchAnswer(raw: string, round: number): NpcMessage[] {
  let t = String(raw || "").trim();
  t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
  const start = t.indexOf("[");
  const end = t.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(t.slice(start, end + 1));
    if (!Array.isArray(arr)) return [];
    const out: NpcMessage[] = [];
    for (const item of arr.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const from = String(o.from ?? "").trim().slice(0, 20);
      const to = String(o.to ?? "").trim().slice(0, 20);
      const what = String(o.what ?? "").trim().slice(0, 100);
      if (from && to && what) {
        out.push({ from, to, what, round, kind: "relay" });
      }
    }
    return capNpcMessages(out, 2);
  } catch {
    return [];
  }
}
