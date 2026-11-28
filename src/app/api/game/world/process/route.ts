/**
 * POST /api/game/world/process —— 展开一件已发生的事的全过程（2026-11-25）
 *
 * 用户定调：NPC 主动行动默认只给有逻辑的结果（零模型、省 token）；
 * 玩家点「详细展开」才让 LLM 复现全程，写进记录＝亲历者记忆。
 * 不展开就不推演——这个接口只在用户主动点的时候被调用一次。
 *
 * 铁律：复现不是重判。结果的成败由 caller 传入（已是既成事实），
 * 模型只写"怎么走到这一步"，并在末尾写谁记住了什么（信息差）。
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyError } from "@/lib/api-error";
import { parseExtensions, mergeExtensions } from "@/core/game/session-extensions";
import { appendEvent, kindOfSocialVerb } from "@/core/game/world-memory";
import { buildExpandPrompt, parseExpandedProcess, summarizeOutcome, type ActionOutcome } from "@/core/game/action-process";
import { completeText } from "@/core/llm/client";

export const maxDuration = 120;

function parseOutcome(raw: unknown): ActionOutcome | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const actor = typeof o.actor === "string" ? o.actor.trim() : "";
  const verb = typeof o.verb === "string" ? o.verb.trim() : "";
  const result = typeof o.result === "string" ? o.result.trim() : "";
  const round = typeof o.round === "number" && Number.isFinite(o.round) ? o.round : 0;
  if (!actor || !verb || !result || !round) return null;
  return {
    actor, verb, result, round,
    target: typeof o.target === "string" ? o.target.trim() : "",
    reason: typeof o.reason === "string" ? o.reason.trim() : undefined,
  };
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) return NextResponse.json({ error: "缺少 sessionId" }, { status: 400 });
    const outcome = parseOutcome(body.outcome);
    if (!outcome) return NextResponse.json({ error: "缺少可复现的结果（actor/verb/result/round）" }, { status: 400 });

    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId }, select: { extensions: true, sagaId: true },
    });
    if (!session) return NextResponse.json({ error: "游戏会话不存在" }, { status: 404 });
    const ext = parseExtensions(session.extensions);

    // 上下文：在场者 + 相关人档案 + 世界观（都从 caller/已有数据取，不编）
    const briefs = Array.isArray(body.briefs)
      ? body.briefs.filter((x: unknown) => typeof x === "string" && x.trim()).slice(0, 4)
      : [];
    const present = Array.isArray(body.present)
      ? body.present.filter((x: unknown) => typeof x === "string" && x.trim()).slice(0, 6)
      : [];
    let synopsis = "";
    if (session.sagaId) {
      try {
        const saga = await prisma.gameSaga.findUnique({ where: { id: session.sagaId }, select: { projectId: true } });
        if (saga?.projectId) {
          const proj = await prisma.project.findUnique({ where: { id: saga.projectId }, select: { synopsis: true } });
          synopsis = proj?.synopsis || "";
        }
      } catch { /* 世界观拿不到不影响复现 */ }
    }

    const prompt = buildExpandPrompt({ outcome, present, briefs, synopsis });
    let expanded = null;
    try {
      const raw = await completeText(
        "你在复现已经发生的事，按五段写全程，不要重新裁判结果。",
        prompt,
        { temperature: 0.85, maxTokens: 700 },
      );
      expanded = parseExpandedProcess(raw);
    } catch {
      expanded = null;
    }
    if (!expanded) {
      return NextResponse.json({ error: "这一次没能复现出过程——结果仍有效，可稍后再展开" }, { status: 502 });
    }

    // 写进亲历者记忆：一行客观记录（不是把五段全文塞进每人的记忆）
    const who = [outcome.actor, outcome.target].filter(Boolean);
    if (who.length) {
      const mapped = kindOfSocialVerb(outcome.verb);
      const events = appendEvent(ext.npcEvents, {
        line: expanded.text.slice(0, 160),
        kind: mapped.kind,
        who,
        round: outcome.round,
        weight: mapped.weight,
        // 只有当事人与在场者知道——不把信息差抹平
        knownBy: Array.from(new Set([...who, ...present])),
      });
      const next = mergeExtensions(session.extensions, { npcEvents: events });
      await prisma.gameSession.update({ where: { id: sessionId }, data: { extensions: next as any } });
    }

    return NextResponse.json({
      ok: true,
      outcome,
      summary: summarizeOutcome(outcome),
      stages: expanded.stages,
      text: expanded.text,
      stored: who.length > 0,
    });
  } catch (error: unknown) {
    const c = classifyError(error);
    return NextResponse.json({ error: c.error, hint: c.hint }, { status: c.status || 500 });
  }
}
