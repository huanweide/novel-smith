/**
 * 叙事世界引擎内核 · 有界世界简报（2026-11-15 野心批次 · F6）
 *
 * 定调（野心企划 F6，基准锚点）：
 *  - Scheherazade "world_context() ... ranked facts, live threads, clocks ... each line with a
 *    citable id, within a character budget"：上下文是「有界、按相关度排序、带可引用 id 的简报」，
 *    不是无上限聊天记录；
 *  - 现状缺口（野心企划 §3）：game-prompts 历史只 slice(-6) 且每轮 150 字——有界但无排序、无 id。
 *
 * 本文件只做「把已有事实排成一份带 id 的简报」：不生成内容、不调模型、不写状态。
 * 每行 id 是可引用锚（GM 接线后 prompt 里引用 F-3 就能指到那条事实）。
 */

export type BriefKind = "clock" | "fact" | "thread" | "relation" | "event";

export interface BriefLine {
  /** 可引用 id：F-1（事实）/ T-2（线）/ R-3（关系）/ E-4（事件）/ C-0（钟） */
  id: string;
  kind: BriefKind;
  text: string;
  /** 来源锚：事实来自哪一轮、事件来自哪一拍——引用可追溯 */
  ref: string;
}

export interface WorldBriefInput {
  clock?: string;
  /** 已确立事实：{ text, round }，最新优先 */
  facts: Array<{ text: string; round: number }>;
  /** 故事线：growing 优先于 seed 优先于 settled（活着的线先说） */
  threads: Array<{ title: string; stage: "seed" | "growing" | "settled"; evidenceRounds: number[] }>;
  /** 关系：|level| 大的先说（强关系先出场） */
  relations: Array<{ a: string; b: string; level: number }>;
  /** 世界事件（含 sim 推演候选）：新优先 */
  events?: Array<{ text: string; tick: number }>;
  /** 字符预算：累计正文超预算即停，余下的计 dropped——预算是硬的 */
  budgetChars: number;
}

export interface WorldBrief {
  lines: BriefLine[];
  usedChars: number;
  dropped: number;
}

const STAGE_ORDER: Record<string, number> = { growing: 0, seed: 1, settled: 2 };

/**
 * 排序规则（固定优先序，确定性）：
 *  时钟 → 事实（新轮优先）→ 活着的线 → 强关系 → 新事件；
 *  逐行累计字符，超预算即停——**超预算的行丢弃，不截半句**（半句比没有更糟）。
 */
export function buildWorldBrief(input: WorldBriefInput): WorldBrief {
  const candidates: Array<Omit<BriefLine, "id">> = [];

  if (input.clock) candidates.push({ kind: "clock", text: input.clock, ref: "clock" });

  for (const f of [...input.facts].sort((a, b) => b.round - a.round)) {
    candidates.push({ kind: "fact", text: f.text, ref: `round ${f.round}` });
  }

  for (const th of [...input.threads].sort((a, b) => (STAGE_ORDER[a.stage] ?? 3) - (STAGE_ORDER[b.stage] ?? 3))) {
    const from = th.evidenceRounds[0];
    const to = th.evidenceRounds[th.evidenceRounds.length - 1];
    candidates.push({
      kind: "thread",
      text: `${th.title}（${th.stage === "growing" ? "正在长" : th.stage === "seed" ? "刚起头" : "暂且静了"}）`,
      ref: from === to ? `round ${from}` : `round ${from}~${to}`,
    });
  }

  for (const r of [...input.relations].sort((a, b) => Math.abs(b.level) - Math.abs(a.level))) {
    candidates.push({
      kind: "relation",
      text: `${r.a} 与 ${r.b}：${r.level > 0 ? "交好" : "交恶"}（${Math.abs(r.level)}）`,
      ref: "relation ledger",
    });
  }

  for (const e of [...(input.events || [])].sort((a, b) => b.tick - a.tick)) {
    candidates.push({ kind: "event", text: e.text, ref: `tick ${e.tick}` });
  }

  const lines: BriefLine[] = [];
  let usedChars = 0;
  let dropped = 0;
  const counters: Record<BriefKind, number> = { clock: 0, fact: 0, thread: 0, relation: 0, event: 0 };

  for (const c of candidates) {
    const cost = c.text.length + c.ref.length + 6;
    if (usedChars + cost > input.budgetChars) {
      dropped += 1;
      continue;
    }
    counters[c.kind] += 1;
    const tag = { clock: "C", fact: "F", thread: "T", relation: "R", event: "E" }[c.kind];
    const id = `${tag}-${counters[c.kind]}`;
    lines.push({ id, kind: c.kind, text: c.text, ref: c.ref });
    usedChars += cost;
  }

  return { lines, usedChars, dropped };
}

/** 渲染成 prompt 可直接嵌入的文本块（每行带 id，末尾不带总结——简报不是结论）。 */
export function renderBrief(brief: WorldBrief): string {
  return brief.lines.map((l) => `[${l.id}] ${l.text}（${l.ref}）`).join("\n");
}
