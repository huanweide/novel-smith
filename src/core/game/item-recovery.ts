/**
 * 漏记物品补账（2026-12-06 QA-19）。
 *
 * 真机：第 1 章正文已经写“把袋子挂在腰间”“令牌放回袋子里”，章末摘要也把
 * 储物袋、令牌、丹方列为关键事实，但背包 GameState.items 仍是 0 件对应物品。
 * 旧链路只信模型的 CI 回执；模型漏写或被尝试律过滤时，正文事实与背包永久分叉。
 *
 * 这里不按“正文提到物品”直接入包——对话里提到的丹方、敌人的剑都不是玩家的。
 * 只接受语义抽取已经核对过原文、且明确表示物品转到玩家名下的 CHANGE：
 *   kind=item / who=物品 / field≈持有者或归属 / to=玩家或“主角/我”。
 * 物品名还必须是已有实体、世界卡或本轮 CI 中出现过的候选，防止模型随手造名。
 */

import type { SemanticChange } from "./narrative/semantic";
import { classifyLoot, classifyItemCategory } from "./item-gate";

const OWNER_FIELD = /持有者|归属|所有人|物主|落在谁|到了谁|在谁手里|所有权/;
const PLAYER_VALUE = /^(?:玩家|主角|我|我自己)(?:[。；;，,].*)?$/;

export function recoveredPlayerItemChanges(input: {
  changes: SemanticChange[];
  playerName: string;
  /** 保留在签名里供调用方表达候选范围；新物品由语义层的正文证据闸负责。 */
  knownItemNames?: string[];
  existingNames?: string[];
  /** 本轮尝试被明确拦下时，不允许语义补账把“没拿到”重新写成已获得。 */
  blocked?: boolean;
}): Array<{ operation: "gain"; name: string; quantity: number; owner: string; category?: string }> {
  const player = String(input.playerName || "").trim();
  const existing = new Set(
    (input.existingNames || []).map((n) => String(n || "").trim()).filter(Boolean),
  );
  const out: Array<{ operation: "gain"; name: string; quantity: number; owner: string; category: string }> = [];

  if (input.blocked) return [];
  for (const c of input.changes || []) {
    if (c.kind !== "item" || !OWNER_FIELD.test(c.field || "")) continue;
    const name = String(c.who || "").trim();
    const to = String(c.to || "").trim();
    // known 只是“旧账本候选”；新物品已在 parseSemanticChanges 里通过正文字面证据放行。
    // 这里不能再要求 known.has(name)，否则新出现的丹方仍会在最后一步被丢掉。
    if (!name || existing.has(name)) continue;
    if (classifyLoot(name) !== "item") continue;
    const belongsToPlayer =
      PLAYER_VALUE.test(to)
      || (!!player && new RegExp(`^(?:${escapeRegExp(player)})(?:[。；;，,\\s]|$)`).test(to));
    if (!belongsToPlayer) continue;
    // to 是模型归纳，evidence 才是原文。原文必须同时出现物品和“交给/收入/递给”等
    // 完成式持有转移，避免 to=沈砚 但原句其实是“他休想拿走”。
    const evidence = String(c.evidence || "");
    const transferDone = /(?:收进|收入|收好|收起|揣进|揣入|塞进|递给|递到|交给|交还|递还|拿回|接过|接住|挂在腰间|别在腰间|放进|装入)/.test(evidence);
    if (!evidence.includes(name) || !transferDone) continue;
    existing.add(name);
    out.push({
      operation: "gain",
      name,
      quantity: 1,
      owner: player || "主角",
      category: classifyItemCategory(name),
    });
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
