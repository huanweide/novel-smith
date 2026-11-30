/**
 * relation-graph.ts —— 人物关系图谱的纯函数（2026-11-25）
 *
 * 用户给《鬼谷八荒》亲族关系图作参考：中心是自己，师徒/血亲/结义按树形散开，
 * 顶上可切「我对对方的亲密度 / 对方对我的亲密度」。
 *
 * 抄逻辑不抄内容：
 *   · 亲族关系（血亲/师徒/道侣/同门）与人际关系（结义/盟友/战友/对手/仇敌）**互斥**——
 *     同一个人只出现在一栏，哪怕好感是 -100。身份是身份，好感是好感。
 *   · 双向好感：本系统只存了「玩家对某人」的 `{level, reason}`（saga.relations）。
 *     「他对我」没有账就不编——标 null，界面明说“没记他的态度”。
 *
 * 不造假铁律：没有的边不画，没有的数值不填。所有输入都来自玩家写下的档案与账本。
 */

import { detectBond } from "./world-social";
import type { BondKind } from "./world-contacts";

/** 一张人物卡在图谱数据源里的最小形状 */
export interface GraphSheet {
  name: string;
  relations?: Array<{ name: string; relation?: string; level?: number }>;
  relationNote?: string;
  role?: string;
  title?: string;
}

/** 好感账：{ 角色名: { level, reason } }，玩家对角色的单向值 */
export interface GraphAffinity {
  [name: string]: { level?: number; reason?: string } | undefined;
}

export type RelationGroup = "kin" | "social";

export interface GraphEdge {
  /** 连到谁 */
  name: string;
  /** 关系类型 */
  bond: BondKind;
  /** 从中心这一侧看的人话（如"徒弟"；反向边已翻方向，不照抄对方的原词） */
  label: string;
  /** 对方卡里写的原话（反向边才有；保留给"他这么说"的核对） */
  theirWords?: string;
  /** 属于哪一栏（互斥） */
  group: RelationGroup;
  /** 我对他的好感（有账才有，无账为 null——不许编） */
  myLevel: number | null;
  /** 他对我的好感（本系统无此账，恒 null，界面如实说没记） */
  theirLevel: number | null;
  /** 好感来源说明（玩家写的理由） */
  reason?: string;
  /** 对方的一句话身份（有就显示，不编造） */
  brief?: string;
}

export interface RelationGraph {
  center: string;
  kin: GraphEdge[];
  social: GraphEdge[];
  /** 查不到任何关系时的说明（给界面用，不空着） */
  emptyHint: string;
}

/** 身份型关系 → 亲族栏；情感/立场型 → 人际栏。血亲优先，和鬼谷的互斥标签一致。 */
const GROUP_OF: Record<string, RelationGroup> = {
  kin: "kin",
  master: "kin",
  disciple: "kin",
  lover: "kin",
  peer: "kin",
  sworn: "social",
  ally: "social",
  comrade: "social",
  rival: "social",
  enemy: "social",
  acquaintance: "social",
};

/**
 * 以某个角色为中心构建关系图谱。
 *
 * 收集三条来源（都是玩家写下的，不猜）：
 *   ① 中心自己的 `sheet.relations[]` —— 他写"谁是我师兄"；
 *   ② 别人卡里提到中心 —— 别人写"他是我师父"（反向也画一条）；
 *   ③ `relationNote` —— 玩家对某人的一句话定义（只连玩家）。
 *
 * 同一对只留一条边：优先取中心自己写的（当事人最准），别人写的作补充。
 */
export function buildRelationGraph(input: {
  center: string;
  sheets: Record<string, GraphSheet> | null | undefined;
  affinity: GraphAffinity | null | undefined;
  /** 玩家名：relationNote 指的是"我和他"，只有玩家名对得上才连 */
  playerName?: string;
}): RelationGraph {
  const center = (input.center || "").trim();
  const sheets = input.sheets && typeof input.sheets === "object" ? input.sheets : {};
  const affinity = input.affinity || {};
  const player = (input.playerName || "").trim();
  const edges = new Map<string, GraphEdge>();

  /** 反向边要翻方向：别人写「林舟是我恩师」→ 从林舟看此人是徒弟 */
  const flip = (b: BondKind): BondKind =>
    b === "master" ? "disciple" : b === "disciple" ? "master" : b;

  const add = (other: string, label: string, fromCenter: boolean) => {
    const who = (other || "").trim();
    if (!who || who === center || edges.has(who)) return;
    const detected = detectBond(label) || "acquaintance";
    const bond = fromCenter ? detected : flip(detected);
    const level = affinity[who]?.level;
    const otherSheet = sheets[who];
    const bondLabel: Record<string, string> = {
      kin: "血亲", master: "师父", disciple: "徒弟", peer: "同门", lover: "道侣",
      sworn: "结义", ally: "盟友", comrade: "战友", rival: "对手", enemy: "仇敌", acquaintance: "相识",
    };
    edges.set(who, {
      name: who,
      bond,
      label: fromCenter ? (label.trim().slice(0, 24) || "相识") : (bondLabel[bond] || "相识"),
      theirWords: fromCenter ? undefined : label.trim().slice(0, 24),
      group: GROUP_OF[bond] || "social",
      myLevel: typeof level === "number" && Number.isFinite(level) ? level : null,
      // 本系统没有「他对我」的账。宁可空着，也不把 myLevel 复制一份冒充双向。
      theirLevel: null,
      reason: affinity[who]?.reason?.trim().slice(0, 60) || undefined,
      brief: [otherSheet?.role, otherSheet?.title].filter(Boolean).join(" · ").slice(0, 30) || undefined,
      // fromCenter 只影响取谁的原话、不影响连边——保留字段便于以后做方向箭头
    } as GraphEdge & { fromCenter?: boolean });
  };

  const centerSheet = sheets[center];
  // ① 中心自己写的
  for (const r of centerSheet?.relations || []) {
    if (r?.name) add(r.name, String(r.relation || "相识"), true);
  }
  // ② 别人卡里提到中心（反向）
  for (const [name, sheet] of Object.entries(sheets)) {
    if (name === center || !sheet) continue;
    for (const r of sheet.relations || []) {
      if ((r?.name || "").trim() === center) add(name, String(r.relation || "相识"), false);
    }
  }
  // ③ 玩家的 relationNote（只有中心就是玩家时才连；否则那是别人对玩家的定义，不算中心的关系）
  if (center === player) {
    for (const [name, sheet] of Object.entries(sheets)) {
      if (name === center || !sheet?.relationNote?.trim() || edges.has(name)) continue;
      add(name, sheet.relationNote, true);
    }
  }

  const kin: GraphEdge[] = [];
  const social: GraphEdge[] = [];
  for (const e of edges.values()) (e.group === "kin" ? kin : social).push(e);
  // 好感高的排前——一眼看见最亲近的人；没账的垫后（不因为没数据就消失）
  const byLevel = (a: GraphEdge, b: GraphEdge) => (b.myLevel ?? -999) - (a.myLevel ?? -999);
  kin.sort(byLevel);
  social.sort(byLevel);

  return {
    center,
    kin,
    social,
    emptyHint: edges.size === 0
      ? "档案里还没有谁与他有牵涉。关系不是点出来的——先在正文里认识、递话、求一段关系，卡上才会记。"
      : "",
  };
}

/** 好感刻度的人话（图谱节点下方小字） */
export function affinityText(level: number | null): string {
  if (level === null) return "没记他的态度";
  if (level >= 60) return "极为亲近";
  if (level >= 30) return "颇有好感";
  if (level >= 10) return "略有好感";
  if (level > -10) return "淡淡的";
  if (level > -30) return "有些戒心";
  if (level > -60) return "心存怨怼";
  return "势同水火";
}
