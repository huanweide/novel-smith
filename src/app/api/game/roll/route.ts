/**
 * POST /api/game/roll —— 事件裁决（两段式第一段）
 *
 * 判的不是「这一下动作顺不顺」，而是**整件事的走向**：
 * 检定官先复述这件事（谁想让谁做什么、阻力在哪），再决定这一轮值不值得投骰。
 * 必成/必败/纯流程 → skipped，正文直接推进；有真实不确定性才出骰子。
 *
 * 上下文与正文模型看齐：章纲、本章已发生、最近几轮行动、在场人、地点、关系、角色卡。
 * 不生成叙事、不更新 rollStats（正式行动确认时才落）——支持前端重骰。
 *
 * 入参：{ sagaId, sessionId?, actionType, actionText, target?, isReroll?, forcedD100? }
 * forcedD100 = 玩家按停时前端已掷出的点数；服务端只裁定成功率与结论，绝不重掷。
 * 返回：{ ok, skipped?, d100, tier, label, successRate, reasons, eventGist, stages, stakes, rerollsLeft, rerollMax }
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { arbitrateRoll, computeAdjustments, judgeRoll, pickD100, type RollStats } from "@/core/game/roll-arbiter";
import { sheetBrief } from "@/core/game/background-leverage";

/** 难度档 → 重骰上限（easy=Infinity 序列化用 -1 表示） */
function rerollMaxOf(difficulty: string, custom: number | null): number {
  if (difficulty === "easy") return -1; // 无限
  if (difficulty === "real") return 0;
  return custom ?? 3; // hard 默认 3
}

/** 日常推进不需要事件的骰子：只走路/观察/休息/空过 */
const NO_ROLL_TYPES = new Set(["option", "observe", "rest", "pass"]);

export async function POST(req: Request) {
  try {
    const { sagaId, sessionId, actionType, actionText, target, isReroll, forcedD100 } = await req.json();
    if (!sagaId) return NextResponse.json({ error: "缺少 sagaId" }, { status: 400 });
    if (NO_ROLL_TYPES.has(actionType || "")) {
      return NextResponse.json({ ok: true, skipped: true, reason: "日常推进不检定" });
    }

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      select: {
        rollMode: true, rollDifficulty: true, rollStats: true,
        playAsName: true, characterSheets: true, relations: true, gameTime: true,
      },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
    if (saga.rollMode !== "tabletop") {
      return NextResponse.json({ ok: true, skipped: true, reason: "自由叙事模式不掷骰" });
    }

    const stats: RollStats = (saga.rollStats as any) || { winStreak: 0, loseStreak: 0, lastKey: "", repeatCount: 0, rerollsLeft: null };
    const rerollMax = rerollMaxOf(saga.rollDifficulty, null);

    // 重骰：消耗次数（real 拒绝；easy 无限）
    let rerollsLeft = stats.rerollsLeft ?? (rerollMax === -1 ? -1 : rerollMax);
    if (isReroll) {
      if (rerollMax === 0) {
        return NextResponse.json({ error: "真实模式不能重骰——骰出什么就是什么，这才是真实" }, { status: 400 });
      }
      if (rerollMax !== -1) {
        if (rerollsLeft <= 0) {
          return NextResponse.json({ error: "重骰次数已用完" }, { status: 400 });
        }
        rerollsLeft -= 1;
        await prisma.gameSaga.update({
          where: { id: sagaId },
          data: { rollStats: { ...stats, rerollsLeft } as any },
        });
      }
    }

    // ── 与正文模型同等的信息：章纲 / 本章已发生 / 最近几轮行动 / 在场人 / 地点 ──
    const session = sessionId
      ? await prisma.gameSession.findUnique({
          where: { id: sessionId },
          select: { sagaId: true, sagaChapterId: true, extensions: true },
        }).catch(() => null)
      : null;
    const chapterId = session && session.sagaId === sagaId ? session.sagaChapterId : null;
    const [chapter, archived, recentStates] = await Promise.all([
      chapterId
        ? prisma.gameSagaChapter.findUnique({
            where: { id: chapterId },
            select: { title: true, outline: true, digest: true },
          }).catch(() => null)
        : Promise.resolve(null),
      prisma.gameSagaChapter.findMany({
        where: { sagaId, status: "archived", digest: { not: "" } },
        orderBy: { index: "desc" },
        take: 2,
        select: { index: true, title: true, digest: true },
      }).catch(() => []),
      sessionId
        ? prisma.gameState.findMany({
            where: { sessionId },
            orderBy: { round: "desc" },
            take: 3,
            select: { round: true, playerAction: true, narrative: true, entities: true, items: true },
          }).catch(() => [])
        : Promise.resolve([]),
    ]);
    const latestState = recentStates[0] || null;

    // ── 目标：显式传入优先；否则从行动文本 / 在场实体里认出角色卡上的人 ──
    const sheets = (saga.characterSheets && typeof saga.characterSheets === "object" && !Array.isArray(saga.characterSheets))
      ? (saga.characterSheets as Record<string, any>)
      : {};
    const meName = String(saga.playAsName || "").trim();
    const otherNames = Object.keys(sheets).filter((n) => n && n !== meName);
    let targetName = String(target || "").trim();
    if (!targetName) {
      const hits = otherNames.filter((n) => (actionText || "").includes(n)).sort((a, b) => b.length - a.length);
      targetName = hits[0] || "";
    }
    if (!targetName) {
      const entities = Array.isArray(latestState?.entities) ? (latestState!.entities as any[]) : [];
      const inScene = entities
        .map((e) => String(e?.name || ""))
        .filter((n) => n && n !== meName && otherNames.includes(n));
      targetName = inScene.find((n) => (actionText || "").includes(n)) || "";
    }

    const meSheet = meName ? sheets[meName] : null;
    const targetSheet = targetName ? sheets[targetName] : null;
    // 角色卡缺失时不写「普通人的水准」——那正是用户反对的默认值；让检定官按事件判断
    const personaBrief = sheetBrief(meSheet);
    const targetBrief = sheetBrief(targetSheet);

    const entityRows = Array.isArray(latestState?.entities) ? (latestState!.entities as any[]) : [];
    const sceneNames = entityRows
      .map((e) => `${String(e?.name || "")}${e?.type ? `（${e.type}）` : ""}`)
      .filter(Boolean)
      .slice(0, 10)
      .join("、");
    let place = "";
    try {
      const ext = session?.extensions && typeof session.extensions === "object"
        ? session.extensions as any
        : typeof session?.extensions === "string" ? JSON.parse(session.extensions) : {};
      place = String(ext?.places?.current || "");
    } catch { /* 坏扩展态当空 */ }
    if (!place) {
      place = String((meSheet as any)?.status?.location || "");
    }
    const sceneBrief = [
      place ? `地点：${place}` : "",
      saga.gameTime ? `游戏内时间：${saga.gameTime}` : "",
      sceneNames ? `上一刻在场：${sceneNames}` : "",
    ].filter(Boolean).join("；");

    const chapterBrief = [
      chapter ? `本章：${chapter.title}` : "",
      chapter?.outline ? `章纲：${chapter.outline.slice(0, 500)}` : "",
      chapter?.digest ? `本章已发生：${chapter.digest.slice(0, 400)}` : "",
      ...(archived as any[]).map((c) => `前情·第${c.index}章 ${c.title}：${String(c.digest || "").slice(0, 160)}`),
    ].filter(Boolean).join("\n");

    const recentActions = recentStates
      .slice()
      .reverse()
      .map((s) => `第${s.round}轮玩家意图：${String(s.playerAction || "").slice(0, 120)}`)
      .join("\n");

    const itemRows = Array.isArray(latestState?.items) ? (latestState!.items as any[]) : [];
    const itemsBrief = itemRows
      .filter((i) => {
        const owner = String(i?.owner || "主角");
        return owner === (meName || "主角") || owner === "主角";
      })
      .slice(0, 10)
      .map((i) => String(i?.name || ""))
      .filter(Boolean)
      .join("、");

    // 检定官裁定（重复行动的 fingerprint 用原始行动文本）
    const actionKey = `${actionType || "custom"}|${(actionText || "").slice(0, 40)}|${targetName}`;
    const adjustments = computeAdjustments(
      { ...stats, rerollsLeft: undefined } as any,
      actionKey,
    );
    const relationLevel = targetName
      ? Number((saga.relations as any)?.[targetName]?.level ?? 0)
      : 0;

    const verdict = await arbitrateRoll({
      actionText: actionText || "",
      actionType: actionType || "custom",
      target: targetName || undefined,
      personaBrief,
      backgroundBrief: personaBrief,
      targetBrief,
      sceneBrief,
      chapterBrief,
      recentActions: [
        recentActions,
        relationLevel ? `与${targetName}的关系值：${relationLevel}` : "",
      ].filter(Boolean).join("\n"),
      // 事件判断需要前因：最近一段正文放宽到 800 字，避免只看到半句话就裁难度
      recentNarrative: String(latestState?.narrative || "").slice(-800),
      itemsBrief,
      adjustments,
    });

    // 必成/必败/纯流程：不出骰子，让正文直接推进。
    // 重骰例外——已经投过的事件不能因为重问一次裁决官就变成「不用投」。
    if (!isReroll && !verdict.shouldRoll) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: verdict.note || "此事无需检定",
        eventGist: verdict.eventGist,
        stages: verdict.stages,
        stakes: verdict.stakes,
        note: verdict.note,
      });
    }

    // 成功率与事件性上下限都在检定官内部完成（它读的是完整事件，不是身份分类表）
    const finalRate = verdict.finalRate;
    // 玩家按停时点数已在前台落定，这里必须沿用；否则屏幕上显示的点数与成败判定不是同一次。
    const d100 = pickD100(forcedD100);
    const judged = judgeRoll(d100, finalRate);

    return NextResponse.json({
      ok: true,
      d100,
      tier: judged.key,
      label: judged.label,
      successRate: finalRate,
      reasons: verdict.reasons.slice(0, 8),
      note: verdict.note,
      eventGist: verdict.eventGist,
      stages: verdict.stages,
      stakes: verdict.stakes,
      rerollsLeft,
      rerollMax,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "掷骰失败" }, { status: 500 });
  }
}
