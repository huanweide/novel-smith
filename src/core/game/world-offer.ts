/**
 * 赠送意图账（第 5 期）：聊天层只产意图与伏笔，世界变化只在正文发生。
 *
 * 铁律：
 *   - offer 只是意图账，绝不直接改背包；
 *   - 聊出赠送意愿时校验真持有（防吹牛空手套）；
 *   - 真正转移只在正文演出后，由既有物品管线（gain/transfer）落地时置 fulfilled。
 */

import type { GameItem, ItemChange } from "./types";
import { isPlayerAlias } from "./world-social";

export type OfferStatus = "pending" | "fulfilled" | "declined" | "expired";

export interface PendingOffer {
  id: string;
  npc: string;
  dir: "give" | "want";
  item: string;
  note: string;
  round: number;
  expireRound: number;
  status: OfferStatus;
}

export const MAX_OFFERS = 12;
export const OFFER_EXPIRE_ROUNDS = 3;

function str(v: unknown, max = 60): string {
  return String(v ?? "").trim().slice(0, max);
}

export function normalizeOffers(raw: unknown): PendingOffer[] {
  if (!Array.isArray(raw)) return [];
  const out: PendingOffer[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-MAX_OFFERS * 2)) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const o = x as Record<string, unknown>;
    const npc = str(o.npc, 30);
    const item = str(o.item, 30);
    if (!npc || !item) continue;
    const dir = o.dir === "want" ? "want" : "give";
    const status: OfferStatus =
      o.status === "fulfilled" || o.status === "declined" || o.status === "expired"
        ? o.status
        : "pending";
    const round = Math.max(0, Math.trunc(Number(o.round) || 0));
    const expireRound = Math.max(round, Math.trunc(Number(o.expireRound) || round + OFFER_EXPIRE_ROUNDS));
    const id = str(o.id, 60) || `ofr-${npc}-${dir}-${item}-${round}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      npc,
      dir,
      item,
      note: str(o.note, 80),
      round,
      expireRound,
      status,
    });
  }
  return out.slice(-MAX_OFFERS);
}

function isOwnedByPlayer(it: GameItem, playerName: string): boolean {
  const o = String(it.owner || "").trim();
  return !o || o === "主角" || isPlayerAlias(o) || (!!playerName && o === playerName);
}

/**
 * 创建一条赠送意图账（校验真持有防吹牛）。
 */
export function makeOffer(input: {
  npc: string;
  dir: "give" | "want";
  item: string;
  note?: string;
  round: number;
  seed: number;
  items?: GameItem[];
  playerName?: string;
}): { offer: PendingOffer | null; reason?: string } {
  const npc = str(input.npc, 30);
  const item = str(input.item, 30);
  if (!npc || !item) return { offer: null, reason: "缺人物或物品名" };
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const playerName = str(input.playerName, 30);

  if (Array.isArray(input.items)) {
    if (input.dir === "give") {
      const has = input.items.some(
        (it) => it.name === item && (it.quantity ?? 1) > 0 && String(it.owner || "").trim() === npc
      );
      if (!has) return { offer: null, reason: `${npc}身上并没有「${item}」` };
    } else {
      const has = input.items.some(
        (it) => it.name === item && (it.quantity ?? 1) > 0 && isOwnedByPlayer(it, playerName)
      );
      if (!has) return { offer: null, reason: `你身上并没有「${item}」` };
    }
  }

  return {
    offer: {
      id: `ofr-${npc}-${input.dir}-${item}-${round}-${Math.abs(Math.trunc(input.seed || 1)) % 997}`,
      npc,
      dir: input.dir,
      item,
      note: str(input.note, 80),
      round,
      expireRound: round + OFFER_EXPIRE_ROUNDS,
      status: "pending",
    },
  };
}

export function expireOffers(offers: PendingOffer[] | undefined, round: number): PendingOffer[] {
  const r = Math.max(0, Math.trunc(round) || 0);
  return (offers || []).map((o) =>
    o.status === "pending" && r > o.expireRound ? { ...o, status: "expired" as const } : o
  );
}

export function markOfferOutcome(
  offers: PendingOffer[] | undefined,
  match: { id?: string; npc?: string; item?: string; status: Exclude<OfferStatus, "pending"> }
): PendingOffer[] {
  return (offers || []).map((o) => {
    if (o.status !== "pending") return o;
    const hitById = !!match.id && o.id === match.id;
    const hitByName = !match.id
      && (!match.npc || o.npc === match.npc)
      && (!match.item || o.item === match.item);
    return hitById || hitByName ? { ...o, status: match.status } : o;
  });
}

export function offersWith(offers: PendingOffer[] | undefined, npc: string, limit = 6): PendingOffer[] {
  const n = str(npc, 30);
  if (!n) return [];
  return (offers || []).filter((o) => o.npc === n).slice(-Math.max(1, limit));
}

/**
 * 正文物品管线真正发生 gain / transfer 时，把对应 pending offer 置为 fulfilled。
 */
export function matchFulfilledOffers(
  offers: PendingOffer[] | undefined,
  changes: Array<{ operation: string; name: string; quantity?: number; owner?: string }>,
  playerName: string
): { offers: PendingOffer[]; fulfilled: PendingOffer[] } {
  const list = [...(offers || [])];
  if (!list.length || !changes.length) return { offers: list, fulfilled: [] };

  const fulfilled: PendingOffer[] = [];
  const next = list.map((o) => {
    if (o.status !== "pending") return o;
    const hit = changes.some((c) => {
      if (c.name !== o.item) return false;
      if (o.dir === "give") {
        return (c.operation === "gain" || c.operation === "transfer")
          && (!c.owner || c.owner === "主角" || isPlayerAlias(c.owner) || c.owner === playerName);
      }
      return c.operation === "transfer" && c.owner === o.npc;
    });
    if (!hit) return o;
    const done: PendingOffer = { ...o, status: "fulfilled" };
    fulfilled.push(done);
    return done;
  });

  return { offers: next, fulfilled };
}
