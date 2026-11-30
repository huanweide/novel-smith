/**
 * 选卡关键词（2026-11-27）。
 *
 * ## 为什么不能只拿"最近两轮正文"当关键词
 *
 * 世界书条目的 depth 默认就是 3（触发式），实际项目里几乎每条都是 3 ——
 * 「临江渡的 12 条设定全是 depth 3」这种库不是特例，是常态。
 * 于是"注入哪些设定"完全取决于**关键词有没有出现在关键词文本里**。
 *
 * 小说正文不存在这个问题：一章几千字，专有名词密度足够，写临江渡就一定会出现"临江渡"。
 * 游戏不一样 —— 玩家说「往东走」，四个字，一个专有名词都没有。
 * 只拿最近正文当关键词，等于把作者写好的设定默认全部关在门外。
 *
 * ## 口径
 *
 * 关键词 = **当前处境**（在哪 · 身边有谁 · 身上有什么）+ **最近两轮正文**。
 * 处境给的是"玩家此刻真正面对的设定"，这正是最该被注入的那几条；
 * 正文补的是"上一轮刚提到的名字，这一轮还要接着用"。
 *
 * 顺序与截断：处境**不截断**（它短、且最重要），正文截尾部 900 字（最新的优先）。
 */

export interface LoreTicketState {
  playerAction?: string;
  narrative?: string;
  entities?: unknown;
  items?: unknown;
}

/** 从实体/物品数组里取名字（去空、去重、限量） */
function namesOf(list: unknown, limit = 8): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const x of list) {
    const n = typeof x === "string" ? x : (x as { name?: string })?.name;
    const v = (n || "").trim();
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}

export function buildLoreTicketText(
  states: LoreTicketState[],
  opts: { place?: string; recentChars?: number } = {},
): string {
  const recentChars = Math.max(200, opts.recentChars ?? 900);
  const list = states || [];
  const last = list[list.length - 1] as LoreTicketState | undefined;

  const situation = [
    (opts.place || "").trim(),
    ...namesOf(last?.entities),
    ...namesOf(last?.items),
  ].filter(Boolean);

  const recent = list
    .slice(-2)
    .map((s) => `${s?.playerAction || ""}\n${s?.narrative || ""}`)
    .join("\n")
    .slice(-recentChars);

  return [situation.join(" "), recent].filter(Boolean).join("\n");
}
