/**
 * LLM 推演互动系统（2026-12-08）
 *
 * 取代旧版 18 格简单按钮判断：
 *   - 任何互动先经由 LLM 按人设、关系、在场与情境展开多轮对手戏推演；
 *   - 最终结果由「互动过程中的表现」与「双方客观条件」共同判定；
 *   - 三轨收口：npc_conclude（对方当场拍板/翻脸）、player_confirm（玩家确认落定）、
 *     auto_exit（玩家没耐心关闭或切人时后台自动收口并落账）。
 */

import type { BondKind } from "./world-contacts";

export interface InteractTurn {
  id: string;
  by: "player" | "npc";
  text: string;
  intent?: string;
  round: number;
}

export type InteractOutcome = "accepted" | "refused" | "partial" | "escalated" | "unresolved";
export type InteractSettledBy = "player_confirm" | "npc_conclude" | "auto_exit";

export interface InteractVerdict {
  outcome: InteractOutcome;
  summary: string;
  npcClosing: string;
  relationDelta: number;
  bondChange?: { kind: BondKind; action: "set" | "dissolve" };
  linkAction?: "accept" | "sever";
  promiseText?: string;
  offerItem?: string;
  handoffToStory?: string;
  settledAtRound: number;
  settledBy: InteractSettledBy;
}

export interface InteractScene {
  id: string;
  with: string;
  topic: string;
  startedRound: number;
  turns: InteractTurn[];
  status: "active" | "settled";
  verdict?: InteractVerdict;
}

export const INTERACT_TOPICS: Array<{ id: string; label: string; hint: string }> = [
  { id: "talk", label: "交谈", hint: "试探口风、打听消息或闲叙来意" },
  { id: "spar", label: "切磋", hint: "点到为止过招或一决高下" },
  { id: "gift", label: "赠礼交易", hint: "送出物件、换取物事或谈条件" },
  { id: "bond", label: "求取名分", hint: "拜师、收徒、结义、同门、结盟或求道侣" },
  { id: "escort", label: "请教护送", hint: "求教功法医术、托付护送或共赴险地" },
  { id: "settle", label: "了断恩怨", hint: "算清旧账、断绝来往或当面问罪" },
];

const VALID_BONDS = new Set<BondKind>([
  "kin",
  "sworn",
  "master",
  "disciple",
  "peer",
  "comrade",
  "lover",
  "ally",
  "rival",
  "enemy",
  "acquaintance",
]);

const VALID_OUTCOMES = new Set<InteractOutcome>([
  "accepted",
  "refused",
  "partial",
  "escalated",
  "unresolved",
]);

function clampDelta(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(-15, Math.min(15, Math.trunc(v)));
}

function toStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function toInt(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function normalizeVerdict(raw: unknown): InteractVerdict | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const outcome = VALID_OUTCOMES.has(o.outcome as InteractOutcome)
    ? (o.outcome as InteractOutcome)
    : "unresolved";
  const summary = toStr(o.summary, 240);
  const npcClosing = toStr(o.npcClosing, 300);
  if (!summary && !npcClosing) return undefined;

  const settledBy: InteractSettledBy =
    o.settledBy === "npc_conclude" || o.settledBy === "auto_exit"
      ? o.settledBy
      : "player_confirm";

  let bondChange: InteractVerdict["bondChange"];
  if (o.bondChange && typeof o.bondChange === "object" && !Array.isArray(o.bondChange)) {
    const bc = o.bondChange as Record<string, unknown>;
    const kind = bc.kind as BondKind;
    const action = bc.action === "dissolve" ? "dissolve" : bc.action === "set" ? "set" : null;
    if (VALID_BONDS.has(kind) && action) {
      bondChange = { kind, action };
    }
  }

  const linkAction =
    o.linkAction === "accept" || o.linkAction === "sever" ? o.linkAction : undefined;
  const promiseText = toStr(o.promiseText, 120) || undefined;
  const offerItem = toStr(o.offerItem, 80) || undefined;
  const handoffToStory = toStr(o.handoffToStory, 200) || undefined;

  return {
    outcome,
    summary: summary || "此事暂且按下。",
    npcClosing,
    relationDelta: clampDelta(o.relationDelta),
    ...(bondChange ? { bondChange } : {}),
    ...(linkAction ? { linkAction } : {}),
    ...(promiseText ? { promiseText } : {}),
    ...(offerItem ? { offerItem } : {}),
    ...(handoffToStory ? { handoffToStory } : {}),
    settledAtRound: Math.max(0, toInt(o.settledAtRound, 0)),
    settledBy,
  };
}

export function normalizeInteractScenes(raw: unknown): InteractScene[] {
  if (!Array.isArray(raw)) return [];
  const out: InteractScene[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(-16)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const id = toStr(o.id, 80);
    const withName = toStr(o.with, 60);
    if (!id || !withName || seen.has(id)) continue;
    seen.add(id);
    const turnsRaw = Array.isArray(o.turns) ? o.turns : [];
    const turns: InteractTurn[] = [];
    for (const t of turnsRaw.slice(-16)) {
      if (!t || typeof t !== "object" || Array.isArray(t)) continue;
      const to = t as Record<string, unknown>;
      const text = toStr(to.text, 600);
      if (!text) continue;
      turns.push({
        id: toStr(to.id, 80) || `it_${turns.length}`,
        by: to.by === "player" ? "player" : "npc",
        text,
        ...(toStr(to.intent, 40) ? { intent: toStr(to.intent, 40) } : {}),
        round: Math.max(0, toInt(to.round, 0)),
      });
    }
    const status = o.status === "settled" ? "settled" : "active";
    const verdict = status === "settled" ? normalizeVerdict(o.verdict) : undefined;
    out.push({
      id,
      with: withName,
      topic: toStr(o.topic, 40) || "交谈",
      startedRound: Math.max(0, toInt(o.startedRound, 0)),
      turns,
      status: verdict ? "settled" : status === "settled" ? "settled" : "active",
      ...(verdict ? { verdict } : {}),
    });
  }
  return out;
}

export interface InteractPromptContext {
  playerName: string;
  targetName: string;
  topic: string;
  coLocated: boolean;
  place?: string;
  relationLevel: number;
  bondLabel: string;
  linkStateLabel: string;
  personality?: string;
  role?: string;
  realm?: string;
  memoryBrief?: string;
  turns: InteractTurn[];
  playerInput?: string;
  round: number;
}

function stripJsonFence(raw: string): string {
  const s = (raw || "").trim();
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m && m[1]) return m[1].trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start >= 0 && end > start) return s.slice(start, end + 1);
  return s;
}

function formatTurns(turns: InteractTurn[], playerName: string, targetName: string): string {
  if (!turns.length) return "（尚无对话）";
  return turns
    .slice(-12)
    .map((t, i) => `${i + 1}. ${t.by === "player" ? playerName : targetName}：${t.text}`)
    .join("\n");
}

export function buildInteractTurnPrompt(ctx: InteractPromptContext): {
  system: string;
  user: string;
} {
  const system = [
    `你在扮演「${ctx.targetName}」，正与「${ctx.playerName}」进行一场真实的面对面或远程互动对手戏。`,
    "铁律：",
    "1. 完全以该人物自己的性格、身份、当下好感与处境开口回应（2-4 句，带一点神态或动作描写），严禁出现「系统/好感度/数值/模板/听说了某事想弄明白」等后台腔。",
    "2. 过程优先：对方提出请求、切磋、送礼或求名分时，不要一句话机械答应或拒绝，要根据他说的话是否打动人、合不合情理来试探、反问、还价或动容。",
    "3. 仅当对方话已说尽、你们已经当场彻底拍板/翻脸/分出高下时，才把 readyToSettle 设为 true 并给出 verdict；否则 readyToSettle 为 false。",
    "4. 只输出严格 JSON，不要任何多余文字。",
  ].join("\n");

  const user = [
    `【当前回合】第 ${ctx.round} 轮 · 地点：${ctx.place || "未知"}`,
    `【在场状态】${ctx.coLocated ? "二人此刻就在跟前当面" : "不在此处（远程隔空传话/托人带话）"}`,
    `【对象档案】${ctx.targetName}${ctx.role ? `｜身份：${ctx.role}` : ""}${ctx.realm ? `｜境界：${ctx.realm}` : ""}${ctx.personality ? `｜性情：${ctx.personality}` : ""}`,
    `【当前关系】${ctx.bondLabel} · 通道：${ctx.linkStateLabel} · 好感：${ctx.relationLevel}`,
    ctx.memoryBrief ? `【近期记忆】${ctx.memoryBrief}` : "",
    `【互动主题】${ctx.topic}`,
    `【既有对手戏】\n${formatTurns(ctx.turns, ctx.playerName, ctx.targetName)}`,
    ctx.playerInput ? `【${ctx.playerName} 这一句/这一步】${ctx.playerInput}` : "",
    "",
    "请严格输出 JSON：",
    `{"reply":"${ctx.targetName}的真实回应（2-4句含神态动作）","readyToSettle":false,"verdict":null}`,
    "若 readyToSettle 为 true，verdict 格式为：",
    `{"outcome":"accepted|refused|partial|escalated|unresolved","summary":"一句话结论","relationDelta":0,"bondChange":null,"linkAction":null,"promiseText":null,"offerItem":null,"handoffToStory":null}`,
    "其中 relationDelta 为 -15 到 15 的整数；bondChange 可为 null 或 {\"kind\":\"master|disciple|sworn|peer|ally|lover|comrade|enemy|rival|acquaintance\",\"action\":\"set|dissolve\"}；linkAction 可为 null|\"accept\"|\"sever\"；涉及生死激战或重大实物交付，不要凭空变出物品，写进 handoffToStory 交由正文承接。",
  ]
    .filter(Boolean)
    .join("\n");

  return { system, user };
}

export function buildInteractSettlePrompt(
  ctx: InteractPromptContext & { settledBy: "player_confirm" | "auto_exit" }
): { system: string; user: string } {
  const exitHint =
    ctx.settledBy === "auto_exit"
      ? "玩家此刻不等继续交谈、直接转身离开或切走了窗口。请你结合刚才的互动过程与人物性格，自然地给这次未完互动一个收尾与判定（如暂搁、冷场、不欢而散、或看在情面上勉强应下）。"
      : "双方互动已到收口时刻，请你结合「刚才全部互动过程中的言行表现」与「人物性格/好感/在场条件」共同做出最终裁定。";

  const system = [
    `你是这段互动的真实世界裁判兼「${ctx.targetName}」本人的收尾视角。`,
    "核心准则：结果必须受刚才互动过程影响，同时受好感、性格、在场与实力条件制约——言辞恳切或击中软肋可促成转机，傲慢无礼或条件不足则难成。",
    "只输出严格 JSON，不要任何解释文字。",
  ].join("\n");

  const user = [
    `【收口触发】${ctx.settledBy === "auto_exit" ? "玩家中途退出/切走（auto_exit）" : "玩家确认落定（player_confirm）"}`,
    exitHint,
    `【当前回合】第 ${ctx.round} 轮 · ${ctx.coLocated ? "当面" : "异地"}`,
    `【对象档案】${ctx.targetName}${ctx.role ? `｜身份：${ctx.role}` : ""}${ctx.realm ? `｜境界：${ctx.realm}` : ""}${ctx.personality ? `｜性情：${ctx.personality}` : ""}`,
    `【当前关系】${ctx.bondLabel} · 通道：${ctx.linkStateLabel} · 好感：${ctx.relationLevel}`,
    `【互动主题】${ctx.topic}`,
    `【完整互动过程】\n${formatTurns(ctx.turns, ctx.playerName, ctx.targetName)}`,
    "",
    "请严格输出 JSON：",
    `{"outcome":"accepted|refused|partial|escalated|unresolved","summary":"结合过程与条件的一句话落定结论","npcClosing":"${ctx.targetName}最后留下一句符合人设的收尾话或动作（1-2句）","relationDelta":0,"bondChange":null,"linkAction":null,"promiseText":null,"offerItem":null,"handoffToStory":null}`,
  ].join("\n");

  return { system, user };
}

export function parseInteractTurnAnswer(
  raw: string,
  round = 0
): {
  reply: string;
  readyToSettle: boolean;
  verdict?: InteractVerdict;
} {
  try {
    const cleaned = stripJsonFence(raw);
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const reply = toStr(parsed.reply, 600);
    const readyToSettle = parsed.readyToSettle === true;
    const verdict =
      readyToSettle && parsed.verdict
        ? normalizeVerdict({
            ...(parsed.verdict as Record<string, unknown>),
            npcClosing: reply,
            settledAtRound: round,
            settledBy: "npc_conclude",
          })
        : undefined;
    return {
      reply: reply || "对方沉默片刻，目光在你身上停留了一瞬。",
      readyToSettle: !!verdict,
      ...(verdict ? { verdict } : {}),
    };
  } catch {
    const fallback = toStr(raw, 400);
    return {
      reply: fallback || "对方微微颔首，没有立刻把话说死。",
      readyToSettle: false,
    };
  }
}

export function parseInteractSettleAnswer(
  raw: string,
  round: number,
  settledBy: "player_confirm" | "auto_exit"
): InteractVerdict {
  try {
    const cleaned = stripJsonFence(raw);
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const v = normalizeVerdict({
      ...parsed,
      settledAtRound: round,
      settledBy,
    });
    if (v) return v;
  } catch {
    /* 降级到安全默认 */
  }
  return {
    outcome: "unresolved",
    summary: settledBy === "auto_exit" ? "话未说完便各自散去，此事暂且搁下。" : "双方各退一步，此事暂未定论。",
    npcClosing: settledBy === "auto_exit" ? "见你转身欲走，对方也收回目光，不再多言。" : "今日便先说到此处吧。",
    relationDelta: 0,
    settledAtRound: round,
    settledBy,
  };
}
