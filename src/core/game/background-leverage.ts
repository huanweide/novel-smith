/**
 * 背景压制 / 身份地位修正（2026-12-05 用户令）
 *
 * 用户原话：
 *   「我是皇子，哪怕再不受待见，我也是皇子。不受待见顶多是一个因素。
 *     投骰子必须综合考量，要确定这是综合考量后的结果。
 *     体质和精神都只是非常小的考量因素，只有战斗时才是大因素；
 *     一般来说，除非重伤，体质和精神才能作为考量因素。」
 *
 * 所以检定不能只看「普通人身手 + 一点关系值」。这里先把**确定性背景**算成
 * 明确数值与理由，再交给检定官；身份差距会给出成功率下限/上限，避免
 * 皇子对平民和普通人之间没有区别。
 *
 * 纯函数，零 LLM，可单测。
 */

export interface LeverageSheet {
  name?: string;
  role?: string;
  title?: string;
  faction?: string;
  realm?: string;
  background?: string;
  status?: { hp?: number; spirit?: number; injury?: string; mood?: string };
  relations?: Array<{ name?: string; relation?: string; level?: number }>;
}

/** 角色卡 → 给检定官看的一段硬事实摘要（身份/称号/势力/境界/背景/本事/兵刃/招式/伤势/体力/精神） */
export function sheetBrief(s: any): string {
  if (!s) return "";
  return [
    s.role ? `身份：${s.role}` : "",
    s.title ? `称号：${s.title}` : "",
    s.faction ? `势力：${s.faction}` : "",
    s.realm ? `境界/修为：${s.realm}` : "",
    s.background ? `背景：${String(s.background).slice(0, 220)}` : "",
    Array.isArray(s.abilities) && s.abilities.length ? `本事：${s.abilities.slice(0, 8).join("、")}` : "",
    Array.isArray(s.weapons) && s.weapons.length ? `兵刃：${s.weapons.slice(0, 8).join("、")}` : "",
    Array.isArray(s.moves) && s.moves.length ? `招式：${s.moves.slice(0, 10).join("、")}` : "",
    s.status?.injury ? `伤势：${s.status.injury}` : "",
    typeof s.status?.hp === "number" ? `体力：${s.status.hp}/100` : "",
    typeof s.status?.spirit === "number" ? `精神：${s.status.spirit}/100` : "",
  ].filter(Boolean).join("；");
}

export interface LeverageInput {
  player: LeverageSheet | null | undefined;
  target?: LeverageSheet | null;
  targetName?: string;
  actionType?: string;
  actionText?: string;
  /** 关系值 -100 ~ 100（来自 saga.relations） */
  relationLevel?: number;
}

export interface LeverageResult {
  /** 加到成功率上的确定性修正 */
  value: number;
  /** 透明理由：玩家能在骰面卡里看到为什么 */
  reasons: string[];
  /** 成功率下限（身份压制到对方不敢/不能随意拒绝） */
  floor?: number;
  /** 成功率上限（对方身份/势力远高于玩家） */
  cap?: number;
}

const ROYAL = /(皇帝|陛下|皇子|公主|太子|殿下|王爷|侯爷|世子|郡王|亲王|皇亲|国戚|长公主)/;
const HIGH = /(宰相|丞相|尚书|侍郎|将军|元帅|掌门|宗主|教主|帮主|城主|国主|族长|家主|世家|贵族|朝廷命官|官员|知县|知府|巡抚|总督|御前|禁军统领)/;
const LOW = /(平民|百姓|凡人|仆人|丫鬟|店小二|小厮|乞丐|流民|杂役|车夫|船夫|摊贩|路人)/;
const DISFAVOR = /(不受待见|不得宠|冷落|厌恶|庶出|弃子|失势|边缘)/;
const COMBAT = /(杀|砍|刺|攻击|出手|动手|交手|厮杀|拔刀|出剑|战斗|交锋)/;

function textOf(s: LeverageSheet | null | undefined): string {
  if (!s) return "";
  return [s.role, s.title, s.faction, s.background, s.realm].filter(Boolean).join(" ");
}

/** 身份层级：4=皇室，3=一方高位，2=官员/贵族，1=普通有名者，0=平民 */
function statusScore(s: LeverageSheet | null | undefined): number {
  const t = textOf(s);
  if (ROYAL.test(t)) return 4;
  if (HIGH.test(t)) return 3;
  if (/(官|贵族|世家|门派|帮派|商号|家主|长老)/.test(t)) return 2;
  if (LOW.test(t)) return 0;
  return 1;
}

function statusLabel(s: LeverageSheet | null | undefined): string {
  const t = textOf(s);
  if (ROYAL.test(t)) return "皇室身份";
  if (HIGH.test(t)) return "一方高位";
  if (/(官|贵族|世家)/.test(t)) return "官身/世家";
  if (LOW.test(t)) return "平民身份";
  return "寻常身份";
}

export function buildBackgroundLeverage(input: LeverageInput): LeverageResult {
  const reasons: string[] = [];
  let value = 0;
  let floor: number | undefined;
  let cap: number | undefined;

  const player = input.player || {};
  const target = input.target || null;
  const targetName = String(input.targetName || target?.name || "").trim();
  const actionText = String(input.actionText || "");
  const isCombat = input.actionType === "combat" || COMBAT.test(actionText);

  const mine = statusScore(player);
  const theirs = target ? statusScore(target) : 1;
  const diff = mine - theirs;

  // 身份压制：社交/权势场景的权重高；战斗时也会让对手迟疑，但刀剑不认头衔
  if (diff >= 3) {
    value += isCombat ? 12 : 30;
    reasons.push(`${statusLabel(player)}对${targetName || "对方"}形成压制（${isCombat ? "+12" : "+30"}）`);
    if (!isCombat) floor = 85;
  } else if (diff === 2) {
    value += isCombat ? 8 : 18;
    reasons.push(`${statusLabel(player)}高于对方（${isCombat ? "+8" : "+18"}）`);
    if (!isCombat) floor = 75;
  } else if (diff === 1) {
    value += isCombat ? 3 : 8;
    reasons.push(`身份略高于对方（${isCombat ? "+3" : "+8"}）`);
  } else if (diff <= -3) {
    value -= isCombat ? 12 : 30;
    reasons.push(`对方${statusLabel(target)}远高于你（${isCombat ? "-12" : "-30"}）`);
    if (!isCombat) cap = 25;
  } else if (diff === -2) {
    value -= isCombat ? 8 : 18;
    reasons.push(`对方${statusLabel(target)}高于你（${isCombat ? "-8" : "-18"}）`);
    if (!isCombat) cap = 40;
  } else if (diff === -1) {
    value -= isCombat ? 3 : 8;
    reasons.push(`对方身份略高（${isCombat ? "-3" : "-8"}）`);
  }

  // 不受待见只是减分项，不抹掉身份（皇子仍是皇子）
  const mineText = textOf(player);
  if (DISFAVOR.test(mineText)) {
    value -= 6;
    reasons.push("不受待见/失势：态度冷暖受影响（-6），但身份仍在");
  }

  // 同势力 / 关系值：小权重
  const pf = String(player.faction || "").trim();
  const tf = String(target?.faction || "").trim();
  if (pf && tf && pf === tf && !/无门无派|散人|无/.test(pf)) {
    value += 8;
    reasons.push(`同属「${pf}」（+8）`);
  }
  const level = Number(input.relationLevel ?? 0);
  if (Number.isFinite(level) && Math.abs(level) >= 10) {
    const rel = Math.max(-8, Math.min(8, Math.round(level / 10)));
    value += rel;
    reasons.push(`关系${level > 0 ? "亲近" : "恶劣"}（${rel > 0 ? "+" : ""}${rel}）`);
  }

  // 体质/精神：只在战斗或重伤时算，日常社交不拿血条当理由
  const hp = Number(player.status?.hp);
  const spirit = Number(player.status?.spirit);
  const injured = String(player.status?.injury || "").trim();
  if (isCombat) {
    if ((Number.isFinite(hp) && hp < 30) || injured) {
      value -= 12;
      reasons.push(`带伤/体力不支（-12）${injured ? `：${injured.slice(0, 24)}` : ""}`);
    }
    if (Number.isFinite(spirit) && spirit < 30) {
      value -= 5;
      reasons.push("精神不济（-5）");
    }
  }

  return {
    value: Math.max(-45, Math.min(45, value)),
    reasons,
    ...(floor !== undefined ? { floor } : {}),
    ...(cap !== undefined ? { cap } : {}),
  };
}
