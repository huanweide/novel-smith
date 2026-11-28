/**
 * 后果三行 + 世界演化 —— 纯函数，零依赖、零模型调用
 *
 * 外部基准：Cataclysm-DDA（13,534★）的 persistent world + 涌现五要素里的
 * 「Hidden state 会让玩家把涌现体验成随机，而不是掌握」。
 * 玩家做了事却看不见回声，自由度就等于零。
 *
 * 铁律（比生成能力更重要）：
 *   · 「世」行**只从已有结构化差异**推导（因果种子 / 位置 / 物品归属 / 档案里的人在哪），
 *     绝不编「米价涨了一成」「李师父带人进了山」这种没有状态依据的剧情；
 *   · 没有变化就不写那一行，不凑字数；
 *   · 不写世界常识（夜里关门 / 走路要多久），那些由世界书决定。
 */

import { clockLine, describeClock, normalizeClock, type WorldClock } from "./world-clock";
import { normalizePlaces, type PlaceState } from "./place-ledger";

export interface ConsequenceLines {
  /** 「你」：我这一下到底动过什么（无变化则空） */
  you: string[];
  /** 「世」：与我无关、但世界确实记着的差额（无变化则空） */
  world: string[];
  /** 「时」：必有的一行——哪怕站着不动，时间也过去了 */
  time: string;
}

export interface SimpleItemChange {
  operation: string;
  name: string;
  quantity?: number;
  owner?: string;
  to?: string;
}

export interface WorldTickInput {
  prevClock: WorldClock;
  nextClock: WorldClock;
  periods: number;
  prevPlaces: PlaceState;
  nextPlaces: PlaceState;
  round: number;
  itemChanges?: SimpleItemChange[];
  /** 玩家确定性用掉/丢掉的东西（已在引擎扣过，避免与模型 CI| 重复记一笔） */
  usedItemNames?: string[];
  relationChanges?: Array<{ name: string; delta?: number; label?: string }>;
  /** 因果种子：陈述「悬着 / 回响」，不替世界编剧情 */
  seeds?: Array<{ description: string; plantedRound: number; triggered?: boolean; triggeredRound?: number }>;
  /** 档案里在别处的人：世界不围着你转的可核对证据 */
  elsewhere?: Array<{ name: string; place: string }>;
  travel?: { from: string; to: string; isNew: boolean; moved: boolean };
  attempt?: { outcome?: string; label?: string; note?: string; hint?: string };
}

const MAX_YOU = 4;
const MAX_WORLD = 3;

function uniq(lines: string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= cap) break;
  }
  return out;
}

function itemLine(c: SimpleItemChange): string | null {
  const name = String(c?.name || "").trim();
  if (!name) return null;
  const q = Math.max(1, Math.trunc(Number(c?.quantity) || 1));
  const op = String(c?.operation || "gain");
  switch (op) {
    case "gain": return `「${name}」进了背包${q > 1 ? `（×${q}）` : ""}`;
    case "consume":
    case "discard":
    case "destroy": return `「${name}」少了${q > 1 ? ` ${q} 件` : "一件"}`;
    case "transfer": return `「${name}」到了${c.to || c.owner || "别人"}手里`;
    case "equip": return `「${name}」装备上了`;
    case "unequip": return `「${name}」卸了下来`;
    default: return null;
  }
}

/**
 * 生成三行。纯函数：同一份输入永远同一份输出，可以写判别测试，也能对着状态核对。
 */
export function buildConsequenceLines(input: WorldTickInput): ConsequenceLines {
  const prevClock = normalizeClock(input.prevClock);
  const nextClock = normalizeClock(input.nextClock);
  const prevPlaces = normalizePlaces(input.prevPlaces);
  const nextPlaces = normalizePlaces(input.nextPlaces);
  const used = new Set((input.usedItemNames || []).map((x) => String(x).trim()).filter(Boolean));

  // ── 你 ──
  const you: string[] = [];
  // 尝试律回执保持原语义，但收进「你」行，不再另起一块小字
  if (input.attempt?.label) {
    const note = input.attempt.note ? `：${input.attempt.note}` : "";
    you.push(`${input.attempt.label}${note}`);
  }
  for (const c of input.itemChanges || []) {
    if (used.has(String(c.name || "").trim())) continue; // 已由玩家操作扣过，不重复记
    const line = itemLine(c);
    if (line) you.push(line);
  }
  for (const r of input.relationChanges || []) {
    if (!r?.name) continue;
    const d = Number(r.delta);
    if (Number.isFinite(d) && d !== 0) {
      you.push(`与「${r.name}」的交情${d > 0 ? `+${d}` : d}${r.label ? `（${r.label}）` : ""}`);
    } else if (r.label) {
      you.push(`与「${r.name}」：${r.label}`);
    }
  }
  // 玩家自己按下的「用掉 / 丢掉」是确定性的，必须上屏，不能只躺在背包里
  for (const name of used) you.push(`你动用了「${name}」，它已从身上划掉`);

  // ── 世 ──
  const world: string[] = [];
  for (const s of input.seeds || []) {
    const desc = String(s?.description || "").trim().slice(0, 40);
    if (!desc) continue;
    if (s.triggered && s.triggeredRound === input.round) {
      world.push(`「${desc}」这桩旧事有了回响`);
    } else if (!s.triggered && input.round - (Number(s.plantedRound) || 0) >= 2) {
      world.push(`「${desc}」还悬着，没有因你这一动就消失`);
    }
  }
  for (const c of input.itemChanges || []) {
    if (String(c?.operation) === "transfer" && c?.name) {
      world.push(`「${c.name}」换了主人`);
    }
  }
  if (input.travel?.moved && input.travel.to) {
    if (input.travel.isNew) world.push(`「${input.travel.to}」头一回被记进可去的地方`);
    if (input.travel.from) world.push(`「${input.travel.from}」留在原处，没有跟着你走`);
  }
  for (const p of input.elsewhere || []) {
    if (p?.name && p?.place && p.place !== nextPlaces.current) {
      world.push(`${p.name}仍在「${p.place}」`);
    }
  }

  return {
    you: uniq(you, MAX_YOU),
    world: uniq(world, MAX_WORLD),
    // 纯观察也必须有这一行：时间不因你没做事而停下
    time: clockLine(prevClock, nextClock, input.periods),
  };
}

/** 前端渲染用：没变化的行直接不出现，不写「（无）」占位 */
export function consequenceToRows(lines: ConsequenceLines): Array<{ key: "你" | "世" | "时"; text: string }> {
  const rows: Array<{ key: "你" | "世" | "时"; text: string }> = [];
  for (const t of lines.you) rows.push({ key: "你", text: t });
  for (const t of lines.world) rows.push({ key: "世", text: t });
  rows.push({ key: "时", text: lines.time });
  return rows;
}

/** 给提示词的一句此刻处境（时间 + 地点），不用玩家看得懂的黑话 */
export function worldNowText(clock: WorldClock, places: PlaceState): string {
  return `${describeClock(clock)}｜${normalizePlaces(places).current || "所在不详"}`;
}
