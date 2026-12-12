/**
 * 情报真实化（传闻 -> 真实物品）+ 物品气运/机械效果（第 6 期）
 *
 * 防刷四道闸（软判断为主，硬数字为兜底安全阀）：
 *   1. 入口过 isItemCandidate 拒泛称；
 *   2. credence（high/mid/low）由模型自评；
 *   3. 数值兜底：每章 established 上限 2 件、每拍最多升格 1 件；
 *   4. buff 闸：established 初期不带 buff，玩家真获得时由物品卡 LLM 判定生成。
 */

import type { GameItem } from "./types";
import type { SagaWorldCard } from "./narrative/types";
import type { WorldEvent } from "./world-events";
import { appendEvents } from "./world-events";
import { isItemCandidate, upsertItemCard } from "./item-cards";
import { isPlayerAlias } from "./world-social";

export type RumorCredence = "high" | "mid" | "low";

export interface ItemRumor {
  name: string;
  saidBy: string[];
  details: string[];
  mentions: number;
  firstRound: number;
  lastRound: number;
  stage: "whisper" | "established";
  credence?: RumorCredence;
}

export const MAX_RUMORS = 12;
export const MAX_RUMOR_ESTABLISHED_PER_CHAPTER = 2;

const CREDENCE_RANK: Record<RumorCredence, number> = { low: 1, mid: 2, high: 3 };

function str(v: unknown, max = 80): string {
  return String(v ?? "").trim().slice(0, max);
}

export function normalizeRumors(raw: unknown): ItemRumor[] {
  if (!Array.isArray(raw)) return [];
  const out: ItemRumor[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(-MAX_RUMORS * 2)) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const o = x as Record<string, unknown>;
    const name = str(o.name, 24);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const saidBy = Array.isArray(o.saidBy)
      ? Array.from(new Set(o.saidBy.map((s) => str(s, 20)).filter(Boolean))).slice(0, 8)
      : [];
    const details = Array.isArray(o.details)
      ? Array.from(new Set(o.details.map((s) => str(s, 80)).filter(Boolean))).slice(0, 6)
      : [];
    const credence: RumorCredence | undefined =
      o.credence === "high" || o.credence === "mid" || o.credence === "low" ? o.credence : undefined;
    out.push({
      name,
      saidBy,
      details,
      mentions: Math.max(1, Math.trunc(Number(o.mentions) || 1)),
      firstRound: Math.max(0, Math.trunc(Number(o.firstRound) || 0)),
      lastRound: Math.max(0, Math.trunc(Number(o.lastRound) || 0)),
      stage: o.stage === "established" ? "established" : "whisper",
      ...(credence ? { credence } : {}),
    });
  }
  return out.slice(-MAX_RUMORS);
}

export function noteRumor(
  list: ItemRumor[] | undefined,
  input: { item: string; what?: string; from: string; round: number; credence?: RumorCredence }
): { list: ItemRumor[]; entry: ItemRumor | null; rejectedReason?: string } {
  const name = str(input.item, 24);
  const chk = isItemCandidate(name);
  if (!chk.ok) return { list: list || [], entry: null, rejectedReason: `物品名不合规（${chk.reason}）` };

  const from = str(input.from, 20);
  const what = str(input.what, 80);
  const round = Math.max(0, Math.trunc(input.round) || 0);
  const base = list || [];
  const idx = base.findIndex((r) => r.name === name);

  if (idx < 0) {
    const entry: ItemRumor = {
      name,
      saidBy: from ? [from] : [],
      details: what ? [what] : [],
      mentions: 1,
      firstRound: round,
      lastRound: round,
      stage: "whisper",
      ...(input.credence ? { credence: input.credence } : {}),
    };
    return { list: [...base, entry].slice(-MAX_RUMORS), entry };
  }

  const prev = base[idx];
  const newVoice = !!from && !prev.saidBy.includes(from);
  const newRound = round > prev.lastRound;
  const bestCredence =
    input.credence && (!prev.credence || CREDENCE_RANK[input.credence] > CREDENCE_RANK[prev.credence])
      ? input.credence
      : prev.credence;

  const entry: ItemRumor = {
    ...prev,
    saidBy: from && !prev.saidBy.includes(from) ? [...prev.saidBy, from].slice(0, 8) : prev.saidBy,
    details: what && !prev.details.includes(what) ? [...prev.details, what].slice(-6) : prev.details,
    lastRound: Math.max(prev.lastRound, round),
    mentions: newVoice || newRound ? prev.mentions + 1 : prev.mentions,
    ...(bestCredence ? { credence: bestCredence } : {}),
  };
  const next = [...base];
  next[idx] = entry;
  return { list: next, entry };
}

export function promotableRumors(
  list: ItemRumor[] | undefined,
  opts?: { chapterEstablished?: number; capPerChapter?: number; capPerTick?: number }
): ItemRumor[] {
  const chapterEstablished = Math.max(0, Math.trunc(opts?.chapterEstablished ?? 0));
  const capPerChapter = Math.max(1, Math.trunc(opts?.capPerChapter ?? MAX_RUMOR_ESTABLISHED_PER_CHAPTER));
  const capPerTick = Math.max(1, Math.trunc(opts?.capPerTick ?? 1));
  if (chapterEstablished >= capPerChapter) return [];
  const allow = Math.min(capPerTick, capPerChapter - chapterEstablished);

  return (list || [])
    .filter((r) => {
      if (r.stage !== "whisper" || !r.saidBy.length) return false;
      if (r.credence === "high" && r.mentions >= 2) return true;
      return r.mentions >= 3 || r.saidBy.length >= 2;
    })
    .slice(0, allow);
}

export function establishRumor(input: {
  rumor: ItemRumor;
  worldCards: SagaWorldCard[];
  items: GameItem[];
  worldEvents: WorldEvent[];
  round: number;
}): {
  rumor: ItemRumor;
  worldCards: SagaWorldCard[];
  items: GameItem[];
  worldEvents: WorldEvent[];
} {
  const owner = input.rumor.saidBy[0] || "江湖传闻";
  const detailText = input.rumor.details.length
    ? `据说${input.rumor.details.join("；")}`
    : `据${owner}提起的一件传闻之物`;

  // ① 据说体物品卡（初期不带气运/buff）
  const up = upsertItemCard(input.worldCards, {
    name: input.rumor.name,
    owner,
    content: detailText.slice(0, 120),
    round: input.round,
  });

  // ② 落入首提者背包（hidden: true, 幂等）
  const alreadyHas = input.items.some((it) => it.name === input.rumor.name && it.owner === owner);
  const nextItems = alreadyHas
    ? input.items
    : [
        ...input.items,
        {
          name: input.rumor.name,
          quantity: 1,
          category: "quest",
          source: "传闻",
          acquiredRound: input.round,
          owner,
          hidden: true,
        },
      ];

  // ③ 世界事件簿
  const nextEvents = appendEvents(input.worldEvents, [
    {
      id: `ev-rumor-${input.rumor.name}-${input.round}`,
      tick: 0,
      round: input.round,
      text: `坊间传闻坐实：${owner}手中确有「${input.rumor.name}」`,
      place: "",
      scope: "local",
      knownBy: [...input.rumor.saidBy],
      importance: "notable",
      source: "rumor",
    },
  ]);

  return {
    rumor: { ...input.rumor, stage: "established" },
    worldCards: up.cards,
    items: nextItems,
    worldEvents: nextEvents,
  };
}

/** 计算某角色已装备物品的攻击加成总和 */
export function equippedAtkBonus(items: GameItem[] | undefined, owner: string): number {
  const target = String(owner || "").trim();
  let sum = 0;
  for (const it of items || []) {
    if (!it.equipped || !it.effect?.atk) continue;
    const o = String(it.owner || "").trim();
    const match =
      target === "主角" || isPlayerAlias(target)
        ? !o || o === "主角" || isPlayerAlias(o)
        : o === target;
    if (match) sum += Math.trunc(it.effect.atk);
  }
  return sum;
}
