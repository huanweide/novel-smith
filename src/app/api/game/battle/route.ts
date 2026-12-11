/**
 * 战斗 / 切磋模块 API（2026-12-05）
 *
 * 不是数值游戏：每一轮都交给 LLM 按角色卡与当前正文推演，
 * 招式/物品/技能都是「意图」，打完之后把体力、意外、旁观反应落成正文。
 * 记录存 data/battles/<sagaId>.json，跨章保留；正文流里只放一张可点开的战斗卡。
 *
 * GET  /api/game/battle?sagaId=…[&battleId=…]   列表 / 单场
 * POST /api/game/battle  { action: "start" | "turn" | "stop", … }
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { completeText } from "@/core/llm/client";
import { looksLikePersonName } from "@/core/game/character-admission";
import { readBattles, getBattle, saveBattle } from "@/core/game/battle-store";
import type { BattleMove, BattleNewcomer, BattleRecord, BattleRound, BattleSide } from "@/core/game/battle-types";
import { mergeBattleNarrative } from "@/core/game/battle-narrative";
import { combatConstraint } from "@/core/game/combat";
import { buildPostBattleOptions } from "@/core/game/fallback-options";
import { parseExtensions } from "@/core/game/session-extensions";
import { buildStyleBlocks, normalizeGameStyle } from "@/core/game/style-channels";

export const maxDuration = 120;

type Sheet = Record<string, any>;

/**
 * 攻防文风（2026-12-11）。
 *
 * 为什么非得在这里单独读一次：战斗推演有自己的 system prompt，
 * 正文链路的 `buildGameSystemPrompt` 一个字都不进来——玩家在「自定义」里
 * 写的「打斗要写实」以前永远到不了这里。这就是「设了没处用」的静默失效。
 *
 * 读本场绑定的会话；读不到就当没设（宁可不注入，也不拿错会话的偏好乱改笔法）。
 * 攻与防**同时**注入：一轮交锋里双方各出手一次，防守方与进攻方都在这一轮里。
 */
async function battleStyleBlock(sessionId?: string | null): Promise<string> {
  if (!sessionId) return "";
  const row = await prisma.gameSession
    .findUnique({ where: { id: sessionId }, select: { extensions: true } })
    .catch(() => null);
  if (!row) return "";
  const cfg = normalizeGameStyle(parseExtensions(row.extensions).gameStyle);
  return buildStyleBlocks(cfg, ["attack", "defense"]).text;
}

/**
 * 文风钉在**用户消息末尾**。
 * 真机教训（尝试律那条）：模型会整块忽略长 system prompt 里的尾随段，
 * 所以结构指令与笔法指令都放本轮 user 消息的最后——离生成最近。
 */
function withBattleStyle(prompt: string, style: string): string {
  return style ? `${prompt}\n\n${style}` : prompt;
}

function cleanNames(v: unknown): string[] {
  return Array.from(
    new Set(
      (Array.isArray(v) ? v : [])
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter((n) => n && looksLikePersonName(n))
    )
  ).slice(0, 8);
}

function stripJson(raw: string): string {
  const s = String(raw || "").trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1] : s;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  return a >= 0 && b > a ? body.slice(a, b + 1) : body;
}

function realmOf(name: string, sheets: Sheet): string {
  const s = sheets?.[name] || {};
  return String(s.realm || s.cultivation || s.level || "").trim();
}

/** 把双方境界差翻译成战斗裁决；判不出体系时返回空串，不瞎约束。 */
function battleRealmRules(battle: BattleRecord, sheets: Sheet): string {
  const lines: string[] = [];
  for (const left of battle.left) {
    for (const right of battle.right) {
      const c = combatConstraint({ mine: realmOf(left, sheets), theirs: realmOf(right, sheets) });
      if (!c?.line) continue;
      // combatConstraint 的“你”是左方视角；战斗提示里必须替换成具体名字，避免模型把双方都当玩家。
      lines.push(`${left} 对 ${right}：${c.line.replaceAll("你（", `${left}（`)}`);
    }
  }
  return lines.join("\n");
}

function sheetBrief(name: string, sheets: Sheet): string {
  const s = sheets?.[name] || {};
  const bits = [
    s.role ? `身份：${s.role}` : "",
    s.realm ? `境界：${s.realm}` : "",
    s.title ? `称号：${s.title}` : "",
    Array.isArray(s.abilities) && s.abilities.length ? `本事：${s.abilities.slice(0, 12).join("、")}` : "",
    Array.isArray(s.weapons) && s.weapons.length ? `兵刃：${s.weapons.slice(0, 12).join("、")}` : "",
    Array.isArray(s.moves) && s.moves.length ? `招式：${s.moves.slice(0, 16).join("、")}` : "",
    s.appearance ? `外貌：${String(s.appearance).slice(0, 120)}` : "",
    s.background ? `背景：${String(s.background).slice(0, 180)}` : "",
    s.personality ? `性格：${String(s.personality).slice(0, 100)}` : "",
  ].filter(Boolean);
  return `【${name}】${bits.length ? bits.join("；") : "（档案未补全，可按正文合理延伸，但不要凭空给绝世神功）"}`;
}

function clampHp(n: unknown, max: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.round(n) : 0;
  return Math.max(0, Math.min(max, v));
}

/**
 * 停手推演（2026-12-05 用户令）：
 * 点「停手退出」不能直接把 status 改成 exited 就完事——那等于把战斗过程从上下文里抹掉。
 * 必须先让 LLM 把「收手」这一轮真正写出来（收势、退开、各带走什么），
 * 落进 rounds，再标停手。推演失败才允许降级退出，并告诉前端。
 */
async function runStopNarration(
  sagaId: string,
  battle: BattleRecord,
): Promise<{ narration: string; result: string } | null> {
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { title: true, characterSheets: true, projectId: true },
  });
  if (!saga) return null;
  const sheets = (saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets))
    ? (saga.characterSheets as Sheet)
    : {};
  let synopsis = "";
  if (saga.projectId) {
    const proj = await prisma.project.findUnique({ where: { id: saga.projectId }, select: { synopsis: true } }).catch(() => null);
    synopsis = (proj?.synopsis || "").slice(0, 600);
  }
  const lastState = await prisma.gameState.findFirst({
    where: battle.sessionId
      ? { sessionId: battle.sessionId }
      : { session: { sagaId } },
    orderBy: { createdAt: "desc" },
    select: { narrative: true },
  }).catch(() => null);
  const recent = (lastState?.narrative || "").slice(-700);
  const sheetText = [
    ...battle.left.map((n) => sheetBrief(n, sheets)),
    ...battle.right.map((n) => sheetBrief(n, sheets)),
  ].join("\n");
  const hpText = [...battle.left, ...battle.right].map((n) => `${n}：${battle.hp[n] ?? 0}/${battle.maxHp[n] ?? 100}`).join("；");
  const lastRound = battle.rounds.length ? battle.rounds[battle.rounds.length - 1] : null;
  const lastText = lastRound ? `第${lastRound.index}轮：${lastRound.narration.slice(0, 500)}` : "（尚未交锋）";

  const system = "你是小说里的战斗推演器。写的是真实发生在故事世界里的战斗/切磋，不是游戏面板或数值模拟。输出必须是严格 JSON，不要 markdown 代码块，不要解释。";
  const prompt = `【作品】${saga.title || "未命名世界"}${synopsis ? `\n【世界】${synopsis}` : ""}
${recent ? `【最近正文（只作处境参考）】\n${recent}\n` : ""}
【现在是收手停战——不是新一轮交锋】
左方：${battle.left.join("、")}
右方：${battle.right.join("、")}
当前体力：${hpText}
上一轮：${lastText}

【角色档案】
${sheetText}

【推演规则】
1. 双方在厮杀中停手：收招、格挡开、退开半步，或被人劝住。不产生新的伤害，体力不再变化。
2. 写出收势的动作、喘息、对恃、各自带着什么离开（伤势、情绪、判断、结下的仇或敬意），以及旁观者的反应。
3. moves 必须是空数组。
4. 不要替任何一方写死结局；停手不等于分胜负。
5. narration 是这一轮的小说正文，2-4 段，有画面感。

【只输出这个 JSON】
{ "narration": "停手这一轮的正文（2-4段）", "result": "一句话停手结果（例如：双方停手，未分胜负，各自退开）", "moves": [] }`;

  const raw = await completeText(system, withBattleStyle(prompt, await battleStyleBlock(battle.sessionId)), { maxTokens: 1200, temperature: 0.8, json: true });
  const parsed = JSON.parse(stripJson(raw));
  const narration = String(parsed?.narration || "").trim().slice(0, 2200);
  if (!narration) return null;
  return {
    narration,
    result: String(parsed?.result || "").trim().slice(0, 160) || "双方停手，未分胜负",
  };
}

function sideAlive(battle: BattleRecord, side: BattleSide): boolean {
  return (side === "left" ? battle.left : battle.right).some((n) => (battle.hp[n] ?? 0) > 0);
}

/**
 * 把第 2 轮起的战录写回触发回合。第 1 轮是原始正文，不重复拼接。
 * 这样章末导出、digest、刷新恢复与正文复制都能读到战斗结局。
 */
async function syncBattleNarrative(battle: BattleRecord): Promise<number> {
  if (!battle.triggerRound) return 0;
  const state = await prisma.gameState.findFirst({
    where: battle.sessionId
      ? { sessionId: battle.sessionId, round: battle.triggerRound }
      : { session: { sagaId: battle.sagaId }, round: battle.triggerRound },
    orderBy: { createdAt: "desc" },
  }).catch(() => null);
  if (!state) return 0;
  const transcript = battle.rounds
    .filter((r) => r.index > 1 && r.narration?.trim())
    .map((r) => r.narration.trim())
    .join("\n\n");
  if (!transcript) return 0;
  const merged = mergeBattleNarrative(state.narrative || "", battle.id, transcript);
  const settled = battle.status !== "active";
  // 战斗结束后，开战前的选项（“抢先出手/接他三招”）已经作废。
  // 用包含战录结局的正文重建一组战后选项，避免下一轮沿错误分支行动。
  const nextOptions = settled
    ? buildPostBattleOptions({
        left: battle.left,
        right: battle.right,
        outcome: battle.outcome || "draw",
      })
    : null;
  if (merged.narrative === (state.narrative || "") && !nextOptions) return 0;
  await prisma.gameState.update({
    where: { id: state.id },
    data: {
      ...(merged.narrative !== (state.narrative || "")
        ? { narrative: merged.narrative, wordCount: merged.narrative.length }
        : {}),
      ...(nextOptions ? { options: nextOptions } : {}),
    },
  });
  const session = await prisma.gameSession.findFirst({
    where: { id: state.sessionId },
    select: { totalWords: true },
  });
  if (session && merged.addedChars > 0) {
    await prisma.gameSession.update({
      where: { id: state.sessionId },
      data: { totalWords: Math.max(0, (session.totalWords || 0) + merged.addedChars) },
    });
  }
  return merged.addedChars;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const sagaId = (url.searchParams.get("sagaId") || "").trim();
  const battleId = (url.searchParams.get("battleId") || "").trim();
  if (!sagaId) return NextResponse.json({ error: "缺少 sagaId" }, { status: 400 });
  if (battleId) {
    const one = await getBattle(sagaId, battleId);
    if (!one) return NextResponse.json({ error: "战斗不存在" }, { status: 404 });
    return NextResponse.json({ ok: true, battle: one });
  }
  const list = await readBattles(sagaId);
  return NextResponse.json({ ok: true, battles: list.slice().reverse() });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as any;
    const action = String(body.action || "");
    const sagaId = String(body.sagaId || "").trim();
    if (!sagaId) return NextResponse.json({ error: "缺少 sagaId" }, { status: 400 });

    if (action === "start") {
      const left = cleanNames(body.left);
      const right = cleanNames(body.right);
      if (!left.length || !right.length) {
        return NextResponse.json({ error: "双方都要有至少一个有名字的参与者" }, { status: 400 });
      }
      const startHp = Math.max(10, Math.min(100, Math.round(Number(body.hpPercent) || 60)));
      const hp: Record<string, number> = {};
      const maxHp: Record<string, number> = {};
      for (const n of [...left, ...right]) {
        hp[n] = startHp;
        maxHp[n] = 100;
      }
      const now = Date.now();
      // 正文里已经写出来的这一场，作为第一轮开场白接进来；不重新打一遍
      const opening = typeof body.openingNarrative === "string"
        ? body.openingNarrative.trim().slice(0, 3000)
        : "";
      const battle: BattleRecord = {
        id: `b_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        sagaId,
        title: String(body.title || "").trim().slice(0, 60) || `${left[0]} vs ${right[0]}`,
        mode: body.mode === "spar" ? "spar" : "battle",
        left,
        right,
        hp,
        maxHp,
        rounds: opening ? [{ index: 1, moves: [], narration: opening, events: [] }] : [],
        status: "active",
        // 战斗卡跟着触发它的正文轮次走，不再全堆在正文末尾
        ...(Number.isFinite(Number(body.triggerRound)) ? { triggerRound: Math.max(0, Math.round(Number(body.triggerRound))) } : {}),
        ...(typeof body.sessionId === "string" && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await saveBattle(sagaId, battle);
      return NextResponse.json({ ok: true, battle });
    }

    if (action === "stop") {
      const battle = await getBattle(sagaId, String(body.battleId || ""));
      if (!battle) return NextResponse.json({ error: "战斗不存在" }, { status: 404 });
      if (battle.status !== "active") return NextResponse.json({ ok: true, battle });

      // 先推演「收手」这一轮——战斗过程必须留在上下文里，不能点一下就凭空消失
      let stopRound: { narration: string; result: string } | null = null;
      let warned = false;
      try {
        stopRound = await runStopNarration(sagaId, battle);
      } catch {
        warned = true;
      }
      if (stopRound) {
        const round: BattleRound = {
          index: battle.rounds.length + 1,
          moves: [],
          narration: stopRound.narration,
          events: ["停手"],
        };
        battle.rounds.push(round);
      }
      battle.status = "exited";
      battle.result = stopRound?.result || battle.result || String(body.result || "").trim() || "双方停手，未分胜负";
      battle.outcome = "draw";
      battle.updatedAt = Date.now();
      await saveBattle(sagaId, battle);
      await syncBattleNarrative(battle).catch(() => 0);
      return NextResponse.json({ ok: true, battle, warned });
    }

    if (action !== "turn") {
      return NextResponse.json({ error: "未知 action" }, { status: 400 });
    }

    const battle = await getBattle(sagaId, String(body.battleId || ""));
    if (!battle) return NextResponse.json({ error: "战斗不存在" }, { status: 404 });
    if (battle.status !== "active") return NextResponse.json({ ok: true, battle });

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: { title: true, characterSheets: true, projectId: true },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
    const sheets = (saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets))
      ? (saga.characterSheets as Sheet)
      : {};
    let synopsis = "";
    if (saga.projectId) {
      const proj = await prisma.project.findUnique({ where: { id: saga.projectId }, select: { synopsis: true } }).catch(() => null);
      synopsis = (proj?.synopsis || "").slice(0, 600);
    }
    const lastState = await prisma.gameState.findFirst({
      where: { session: { sagaId } },
      orderBy: { createdAt: "desc" },
      select: { narrative: true },
    }).catch(() => null);
    const recent = (lastState?.narrative || "").slice(-700);

    const sheetText = [
      ...battle.left.map((n) => sheetBrief(n, sheets)),
      ...battle.right.map((n) => sheetBrief(n, sheets)),
    ].join("\n");
    const hpText = [...battle.left, ...battle.right].map((n) => `${n}：${battle.hp[n] ?? 0}/${battle.maxHp[n] ?? 100}`).join("；");
    const lastRound = battle.rounds.length ? battle.rounds[battle.rounds.length - 1] : null;
    const lastText = lastRound
      ? `第${lastRound.index}轮：${lastRound.narration.slice(0, 500)}`
      : "（战斗刚开始，尚未交锋）";

    const system = `你是小说里的战斗推演器。写的是真实发生在故事世界里的战斗/切磋，不是游戏面板或数值模拟。
输出必须是严格 JSON，不要 markdown 代码块，不要解释。`;

    const prompt = `【作品】${saga.title || "未命名世界"}${synopsis ? `\n【世界】${synopsis}` : ""}
${recent ? `【最近正文（只作处境参考）】\n${recent}\n` : ""}
【本轮是第 ${battle.rounds.length + 1} 轮交锋】
左方：${battle.left.join("、")}
右方：${battle.right.join("、")}
当前体力：${hpText}
上一轮：${lastText}

【角色档案】
${sheetText}

【境界裁决（必须遵守；不得写成以弱胜强的五五开）】
${battleRealmRules(battle, sheets) || "双方境界无法纳入同一体系，按角色档案与当前伤势合理推演，不凭空判定悬殊。"}

【本场性质】
${battle.mode === "spar"
  ? "切磋/试招：点到为止。禁止写刺咽喉、废丹田、断肢、击杀等致命或永久伤残；招式命中写成衣角、手腕、肩头、小腿等非致命部位的受制、踉跄、认输或裁判叫停。体力代表“继续比试的能力”，归零只表示力竭/认输，不表示重伤濒死。"
  : "生死交锋：可以写杀伤，但仍须遵守境界差距与当前伤势，禁止无视实力差反复让弱者压着强者打。"}

【推演规则】
1. 一轮里双方各自出手一次（可以是一个招式、一件物品或一次连击），招式必须优先从角色卡的「本事 / 兵刃 / 招式」里取材；档案没有的就写临场发挥/临时招式，不要凭空给绝世神功。
2. 招式要有名字和来源感（功法/武器/物品/身法），写出动作过程与命中/格挡/闪避，再给体力变化。伤害 0-35；允许吸血、越战越勇、召唤领域、护体、毒、暗器等机制。
   每一招必须给 tier：critical_success（大成功/暴击，20-35 伤害）、success（成功，8-19）、partial（勉强命中/被卸力，1-7）、fail（未命中/被挡，0）、critical_fail（弄巧成拙/露出破绽，0，且对方可能因此得势）。
3. 体力变化要讲因果；没打中就是 0。受伤、消耗、被压制都要在正文里看得见。
4. 允许意外：环境变化、旁观者惊呼/劝和/被误伤、第三方突袭。突袭的新人放进 newParticipants（必须是有名字的人），不要写进 moves。
5. 不要擅自写死结局：通常保持 active，由系统在数轮后按场面收束；只有一方全部体力归零、或玩家明确收手，才返回 status=finished。切磋中即使一方明显吃力，也不要写死亡、残废或失去意识。
6. narration 是这一轮的小说正文，2-5 段，有画面感；不要把数值直接写进正文，不要让角色说出「体力」「HP」这种词。
7. 不要让角色做玩家没有授权的大决定；这是推演，不是替玩家写结局。

【只输出这个 JSON】
{
  "moves": [
    { "actor": "角色名", "side": "left", "move": "招式/物品名", "moveType": "skill|item|weapon|other", "text": "动作描写", "damage": 0, "tier": "critical_success|success|partial|fail|critical_fail", "effect": "可选：吸血/越战越勇/领域等" }
  ],
  "narration": "本轮交锋正文（2-5段）",
  "events": ["意外或旁观者反应，可空"],
  "hp": { "角色名": 55 },
  "status": "active|finished",
  "result": "finished 时的一句结果，否则空字符串",
  "newParticipants": [ { "name": "有名字的新突袭者", "side": "left|right", "reason": "为什么出手" } ]
}`;

    const raw = await completeText(system, withBattleStyle(prompt, await battleStyleBlock(battle.sessionId)), { maxTokens: 1800, temperature: 0.85, json: true });
    let parsed: any;
    try {
      parsed = JSON.parse(stripJson(raw));
    } catch {
      return NextResponse.json({ error: "战斗推演返回格式异常，请再试一轮" }, { status: 502 });
    }

    const moves: BattleMove[] = (Array.isArray(parsed.moves) ? parsed.moves : [])
      .map((m: any): BattleMove | null => {
        const actor = String(m?.actor || "").trim();
        const side: BattleSide = m?.side === "right" ? "right" : "left";
        if (!actor || ![...battle.left, ...battle.right].includes(actor)) return null;
        const damage = Math.max(0, Math.min(35, Math.round(Number(m?.damage) || 0)));
        const validTiers = ["critical_success", "success", "partial", "fail", "critical_fail"];
        const tier = validTiers.includes(String(m?.tier))
          ? (m.tier as BattleMove["tier"])
          : damage >= 20 ? "critical_success" : damage >= 8 ? "success" : damage > 0 ? "partial" : "fail";
        return {
          actor,
          side,
          move: String(m?.move || "出手").slice(0, 40),
          moveType: ["skill", "item", "weapon", "other"].includes(m?.moveType) ? m.moveType : "other",
          text: String(m?.text || "").slice(0, 500),
          damage,
          tier,
          effect: typeof m?.effect === "string" ? m.effect.slice(0, 80) : undefined,
        };
      })
      .filter(Boolean) as BattleMove[];

    const newcomers: BattleNewcomer[] = (Array.isArray(parsed.newParticipants) ? parsed.newParticipants : [])
      .map((n: any): BattleNewcomer | null => {
        const name = String(n?.name || "").trim();
        if (!name || !looksLikePersonName(name)) return null;
        return { name, side: n?.side === "right" ? "right" : "left", reason: String(n?.reason || "").slice(0, 120) };
      })
      .filter(Boolean) as BattleNewcomer[];

    for (const n of newcomers) {
      if ([...battle.left, ...battle.right].includes(n.name)) continue;
      const side = n.side === "right" ? battle.right : battle.left;
      side.push(n.name);
      battle.hp[n.name] = 60;
      battle.maxHp[n.name] = 100;
    }

    const hpPatch = parsed?.hp && typeof parsed.hp === "object" ? parsed.hp : {};
    for (const name of [...battle.left, ...battle.right]) {
      const max = battle.maxHp[name] ?? 100;
      if (typeof hpPatch[name] === "number") {
        // 切磋的体力是“还能不能继续比试”，不是血肉生命值；最低保留 1，
        // 由下面的回合数/明确认输收束，避免模型把归零写成重伤死亡。
        const next = clampHp(hpPatch[name], max);
        battle.hp[name] = battle.mode === "spar" && next <= 0 ? 1 : next;
      } else {
        // 模型没给这一位的新体力：按对方命中的伤害反推，保证体力会动
        const incoming = moves
          .filter((m) => (m.side === "left" ? battle.right : battle.left).includes(name))
          .reduce((sum, m) => sum + (m.damage || 0), 0);
        if (incoming > 0) {
          const next = clampHp((battle.hp[name] ?? 0) - incoming, max);
          battle.hp[name] = battle.mode === "spar" && next <= 0 ? 1 : next;
        }
      }
    }

    const round: BattleRound = {
      index: battle.rounds.length + 1,
      moves,
      narration: String(parsed.narration || "").slice(0, 2200),
      events: (Array.isArray(parsed.events) ? parsed.events : []).map((e: any) => String(e).slice(0, 200)).filter(Boolean),
    };
    battle.rounds.push(round);

    const leftAlive = sideAlive(battle, "left");
    const rightAlive = sideAlive(battle, "right");
    if (!leftAlive || !rightAlive) {
      battle.status = "finished";
      battle.outcome = !rightAlive && !leftAlive ? "draw" : !rightAlive ? "left" : "right";
      battle.result = !rightAlive && !leftAlive
        ? "两败俱伤，双方同时倒下"
        : !rightAlive
          ? `${battle.left.join("、")}获胜`
          : `${battle.right.join("、")}获胜`;
    } else if (parsed.status === "finished") {
      battle.status = "finished";
      battle.result = String(parsed.result || "").slice(0, 160) || "战斗结束";
      // 模型只给一句结果，不能可靠解析胜方；没有系统优势证据时按言和处理，
      // 至少不会把“周恒险胜沈砚”机械判成左方获胜。
      battle.outcome = "draw";
    } else if (battle.mode === "spar" && round.index >= 6) {
      // 自动切磋不能无限烧 token，也不该把玩家拖进十几轮的重复缠斗。
      // 6 轮（含开场）后按当前优势收束；这不是生死判决，只是比试结果。
      const score = (side: BattleSide) => (side === "left" ? battle.left : battle.right)
        .reduce((sum, n) => sum + (battle.hp[n] ?? 0), 0);
      const leftScore = score("left");
      const rightScore = score("right");
      battle.status = "finished";
      battle.outcome = leftScore === rightScore ? "draw" : leftScore > rightScore ? "left" : "right";
      battle.result = leftScore === rightScore
        ? "双方点到为止，握手言和"
        : leftScore > rightScore
          ? `${battle.left.join("、")}略占上风，切磋到此为止`
          : `${battle.right.join("、")}略占上风，切磋到此为止`;
      battle.rounds[battle.rounds.length - 1].events = [
        ...(battle.rounds[battle.rounds.length - 1].events || []),
        "六轮切磋已过，双方收势停手",
      ];
    }
    battle.updatedAt = Date.now();
    await saveBattle(sagaId, battle);
    await syncBattleNarrative(battle).catch(() => 0);
    return NextResponse.json({ ok: true, battle, round });
  } catch (e) {
    console.error("[game/battle] 推演失败:", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "战斗推演失败" }, { status: 500 });
  }
}
