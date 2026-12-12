/**
 * 因果与伏笔的合成视图（纯函数，零依赖）。
 *
 * 2026-11-29 用户口径：「因果伏笔融入故事线系统，因果伏笔也可以在这同步记录，
 * 本身就可能是一条线的一个契机」。
 *
 * 为什么要有这一层：同一个「因」在系统里存了两份——
 *   · `CausalitySeed`（信封里的 causality，引擎从 CAUSE| 抽，或玩家在工作台手记）
 *   · `SagaCommitment`（账本里的五状态伏笔，由种子自动派生）
 * 提示词和界面都必须看到**一条**，不能一个列表显示两遍。
 * 所以这里按「种子为主、状态取同源伏笔」合成，并与线归组。
 *
 * 放在独立文件里的原因：服务端（提示词）与前端（工作台）必须用同一套判据，
 * 各算一次必漂——那边显示 3 条、这边显示 2 条，玩家就不知道该信哪个。
 */

import type { CausalitySeed } from "../types";
import type { SagaCommitment, SagaStoryline } from "./types";

export type CausalStatus = "planted" | "detected" | "partial" | "done" | "void";

export interface CausalItem {
  /** 种子 id（有种子时）或伏笔 id（手埋的伏笔没有种子） */
  id: string;
  /** 对应的五状态伏笔账 id；导演建议/界面反查必须用这个，不能拿种子 id 冒充。 */
  commitmentId?: string;
  /** 这颗因涉及谁——列表标题用它 */
  subject: string;
  description: string;
  type: string;
  status: CausalStatus;
  lineId?: string;
  /** 归线后那条线的标题（找不到线时为空，界面按"还没归线"处理） */
  lineTitle?: string;
  plantedRound?: number;
  /** 谁标成已了的：engine 正文命中 / player 工作台手点 */
  triggeredBy?: "engine" | "player";
  /** 有没有对应的种子（false = 这条是玩家手埋的伏笔，只能销账不能开线） */
  hasSeed: boolean;
}

export const CAUSAL_STATUS_LABEL: Record<CausalStatus, string> = {
  planted: "埋着",
  detected: "已察觉",
  partial: "部分收",
  done: "已了",
  void: "已作废",
};

export function commitStatus(s: SagaCommitment["status"]): CausalStatus {
  if (s === "fulfilled") return "done";
  if (s === "voided") return "void";
  if (s === "partially_fulfilled") return "partial";
  if (s === "detected") return "detected";
  return "planted";
}

/** 手埋伏笔的描述里没有独立的 subject，从正文里取一个能当标题的短句 */
function subjectOf(desc: string): string {
  const m = desc.match(/关于「([^」]+)」/);
  if (m) return m[1];
  const head = desc.split(/[。！？；\n]/)[0].trim() || desc;
  return head.slice(0, 24);
}

/**
 * 由种子派生的伏笔，描述格式是「类型：关于「X」，原描述」。
 * 显示时要把前半截去掉——否则界面上会看到
 * 「关于「老陈」：羁绊：关于「老陈」，当年欠他一条命」，同一句话说两遍。
 */
function stripSeedPrefix(desc: string): string {
  const cleaned = desc.replace(/^[^：]{1,6}：关于「[^」]+」，?/, "").trim();
  return cleaned || desc;
}

/** 还没了结的（要在列表里露出来的） */
export function isOpenCausal(item: CausalItem): boolean {
  return item.status !== "done" && item.status !== "void";
}

export function collectCausalItems(
  commitments: SagaCommitment[] | undefined,
  seeds: CausalitySeed[] | undefined,
  storylines?: SagaStoryline[],
): CausalItem[] {
  const lineTitle = (id?: string) =>
    id ? (storylines || []).find((s) => s.id === id)?.title || "" : "";
  const bySeed = new Map<string, SagaCommitment>();
  for (const c of commitments || []) if (c.linkedSeedId) bySeed.set(c.linkedSeedId, c);

  const items: CausalItem[] = [];
  const seen = new Set<string>();

  for (const s of seeds || []) {
    if (!s?.subject) continue;
    const c = bySeed.get(s.id);
    const status: CausalStatus = s.triggered ? "done" : c ? commitStatus(c.status) : "planted";
    const lineId = s.lineId || c?.lineId;
    items.push({
      id: s.id,
      ...(c?.id ? { commitmentId: c.id } : {}),
      subject: s.subject,
      description: s.description,
      type: s.type,
      status,
      ...(lineId ? { lineId } : {}),
      ...(lineId && lineTitle(lineId) ? { lineTitle: lineTitle(lineId) } : {}),
      plantedRound: s.plantedRound,
      ...(s.triggeredBy ? { triggeredBy: s.triggeredBy } : {}),
      hasSeed: true,
    });
    seen.add(s.id);
  }

  for (const c of commitments || []) {
    if (c.linkedSeedId && seen.has(c.linkedSeedId)) continue;
    if (!c.description) continue;
    items.push({
      id: c.id,
      commitmentId: c.id,
      subject: subjectOf(c.description),
      description: stripSeedPrefix(c.description),
      type: "伏笔",
      status: commitStatus(c.status),
      ...(c.lineId ? { lineId: c.lineId } : {}),
      ...(c.lineId && lineTitle(c.lineId) ? { lineTitle: lineTitle(c.lineId) } : {}),
      plantedRound: c.plantedRound,
      hasSeed: false,
    });
    seen.add(c.id);
  }

  return items;
}
