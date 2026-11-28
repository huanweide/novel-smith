/**
 * GET  /api/game/saga/[sagaId]/narrative  → 叙事账本（故事线 / 伏笔 / 世界卡 / 世界线 / 阶段）
 * PATCH /api/game/saga/[sagaId]/narrative → 玩家手动编辑
 *
 * 存储：复用 `saga.causality` 的信封（零迁移）。写入必须「读旧 → 合并 → 写回」，
 * 否则会冲掉因果种子或账本。见 docs/internal/游戏本叙事系统移植-决策表.md。
 *
 * PATCH 接受的 action（全部走白名单，不开放整账本覆盖）：
 *   { action:"approveCard",       id }                       确认世界卡（之后才进提示词）
 *   { action:"patchCard",         id, patch }               改分类/深度/正文/启停
 *   { action:"setCommitment",     id, status, reason? }     手动收/作废伏笔
 *   { action:"addClue",           lineId, tag?, content }   往某条线记一条线索
 *   { action:"completeLine",      lineId }                  标记完结（自动回填要素）
 *   { action:"createLine",        title, type, description?, parentId? }  新建故事线
 *   { action:"switchLineType",    lineId, type }            主线/支线互换（清要素残留）
 *   { action:"addCard",           title, category?, content?, depth? }  手动建世界卡（默认已确认）
 *   { action:"importMaterials" }                          从小说项目/建本快照再导一次素材（只补空白）
 *   { action:"bulkApprove" }                              一键确认全部待审卡
 *   { action:"deleteCard",        id }                    删掉一张世界卡
 *   { action:"addCommitment",     description, priority?, closureConditions? }  手动埋伏笔
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  normalizeLedger,
  readNarrative,
  writeEnvelope,
  envelopeSeeds,
} from "@/core/game/narrative/ledger";
import { ALL_WORLD_CATEGORIES, patchCard, registerCard, suggestCategory } from "@/core/game/narrative/worldcard";
import { createCommitment, setCommitmentStatus } from "@/core/game/narrative/foreshadow";
import { addClue, completeLine, createLine, switchLineType } from "@/core/game/narrative/storyline";
import { stageOf } from "@/core/game/narrative/worldline";
import { narrativeSummary } from "@/core/game/narrative/context";
import { NARRATIVE_CAPS } from "@/core/game/narrative/types";
import { cardsFromMaterials, mergeMaterials } from "@/core/game/materials";
import { MATERIAL_TABLE_CATEGORIES, materialsForSaga } from "@/lib/materials";
import { collectThreads } from "@/core/game/session-threads";
import { parseExtensions } from "@/core/game/session-extensions";
import type { NarrativeLedger, SagaCommitmentStatus, SagaLineType, SagaWorldCard } from "@/core/game/narrative/types";

type Params = { params: Promise<{ sagaId: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: {
      causality: true,
      relations: true,
      playAsName: true,
      projectId: true,
      sourceSnapshot: true,
      chapters: { select: { index: true } },
    },
  });
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
  const ledger = readNarrative(saga.causality);
  const totalChapters = Math.max(1, saga.chapters.length || 1);
  const chapterIndex = Math.max(0, ...saga.chapters.map((c) => c.index || 0));

  /**
   * 本程线索（2026-11-27）：这一程到底留下了什么。
   *
   * 玩家跑四轮，背包 0、关系 0、什么也没留下——不是真的没留下，
   * 是**没有人给他算过**。这里只做统计，不编内容：没有就返回空，界面也不显示。
   */
  const session = await prisma.gameSession.findFirst({
    where: { sagaId },
    orderBy: { createdAt: "desc" },
    select: { id: true, extensions: true, currentRound: true },
  });
  const lastState = session
    ? await prisma.gameState.findFirst({
        where: { sessionId: session.id },
        orderBy: { round: "desc" },
        select: { items: true },
      })
    : null;
  const ext = parseExtensions(session?.extensions);
  /**
   * `saga.relations` 是**对象**（`{ [人名]: { level, reason } }`），不是数组。
   * 直接丢给 `collectThreads` 会在 `.filter` 上炸（真机：一有关系就 500）。
   * 这里转成它要的 `{ a, b, level }` —— a 是玩家，b 是对方。
   */
  const relObj = (saga.relations && typeof saga.relations === "object" ? saga.relations : {}) as Record<string, any>;
  const playerName = saga.playAsName || "主角";
  const relArr = Object.entries(relObj).map(([other, v]) => ({
    a: playerName,
    b: other,
    level: Number((v as any)?.level ?? 0) || 0,
  }));
  const threads = collectThreads({
    items: (lastState?.items as any[]) || [],
    relations: relArr,
    places: (ext as any)?.places,
    events: (ext as any)?.worldEvents,
    playerName,
    sinceRound: 1,
  });

  /**
   * 素材搬进来了没有（2026-11-28）。
   *
   * 老存档的账本里只有游玩中自动登记的零星几张卡，作者写的一整本设定还没搬。
   * 引擎那边已经做了兜底（没搬过就现场合并，不会掉设定），但**界面得说清楚**，
   * 否则玩家看到 7 条、实际注入了 19 条——他改哪条都改不到看不见的那 12 条。
   * 这里只数个数（count，不拉正文），用来在面板顶上放一句「还有 N 条没搬」。
   */
  const seeded = (ledger.worldCards || []).some((c) => c.source === "import");
  let seedable = 0;
  if (!seeded) {
    if (saga.projectId) {
      try {
        const [loreN, tableN] = await Promise.all([
          prisma.lorebookEntry.count({
            where: { projectId: saga.projectId, reviewStatus: "approved", enabled: true },
          }),
          prisma.loreTable.count({
            where: { projectId: saga.projectId, category: { in: MATERIAL_TABLE_CATEGORIES } },
          }),
        ]);
        seedable = loreN + tableN;
      } catch {
        seedable = 0; // 查不到就不提示，别让一个提示把整页拖垮
      }
    } else {
      try {
        const snap = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {};
        seedable = Array.isArray(snap?.lore) ? snap.lore.length : 0;
      } catch {
        seedable = 0;
      }
    }
  }

  return NextResponse.json({
    ok: true,
    ledger,
    /** 素材搬过没有：false = 上面那张卡池还不完整 */
    seeded,
    /** 还能搬进来多少条（世界书条数 + 表格张数），给面板一句提示用 */
    seedable,
    stage: stageOf(chapterIndex, totalChapters),
    summary: narrativeSummary(ledger),
    // 因果种子与账本同住一个信封：界面要分「埋着的 / 已经回响」，就得拿到原始种子。
    // 只读不写——这里不合并、不改 triggered，交给消费方 splitCausality 分组。
    causality: envelopeSeeds(saga.causality),
    /** 本程线索：物品 / 关系 / 地方 / 大事（没有就是空的，界面不显示） */
    threads,
    /**
     * 此刻在哪（2026-11-28）：世界页的召回预览要把"处境"拼进票据，
     * 否则只拿玩家手写的一句话去算，常驻卡看起来比实际少，玩家会以为预览在骗人。
     */
    here: (ext as any)?.places?.current || "",
  });
}

export async function PATCH(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();
    const action = typeof body?.action === "string" ? body.action : "";
    if (!action) return NextResponse.json({ error: "缺少 action" }, { status: 400 });

    const saga = await prisma.gameSaga.findUnique({
      where: { id: sagaId },
      // 素材池动作要回到源头去读（小说项目 / 建本快照），所以这里多取两列
      select: { causality: true, projectId: true, sourceSnapshot: true },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const ledger = readNarrative(saga.causality);
    const round = Math.max(1, ledger.updatedRound + 1);
    let next: NarrativeLedger = { ...ledger, updatedRound: round };
    /**
     * 这次操作自己攒的回执（2026-11-28）：某些动作光返回整本账本看不出"到底做了什么"——
     * 导入素材如果一条都没新增（全是补空白），界面上跟"点了个没反应的按钮"一样。
     */
    let receipt: Record<string, unknown> = {};

    switch (action) {
      case "approveCard": {
        const id = String(body.id || "");
        next = { ...next, worldCards: patchCard(next.worldCards, id, { reviewStatus: "approved" }) };
        break;
      }
      case "patchCard": {
        const id = String(body.id || "");
        const raw = body.patch && typeof body.patch === "object" ? body.patch : {};
        const allowed: Partial<SagaWorldCard> = {};
        if (typeof raw.title === "string") allowed.title = raw.title;
        if (typeof raw.category === "string") allowed.category = raw.category as SagaWorldCard["category"];
        if (typeof raw.content === "string") allowed.content = raw.content;
        if (typeof raw.depth === "number") allowed.depth = raw.depth;
        if (Array.isArray(raw.keys)) allowed.keys = raw.keys.map((k: unknown) => String(k || ""));
        if (typeof raw.enabled === "boolean") allowed.enabled = raw.enabled;
        if (raw.reviewStatus === "pending" || raw.reviewStatus === "approved") allowed.reviewStatus = raw.reviewStatus;
        next = { ...next, worldCards: patchCard(next.worldCards, id, allowed) };
        break;
      }
      case "setCommitment": {
        const id = String(body.id || "");
        const allowed: SagaCommitmentStatus[] = ["pending", "detected", "partially_fulfilled", "fulfilled", "voided"];
        const status = allowed.includes(body.status) ? body.status : null;
        if (!status) return NextResponse.json({ error: "非法伏笔状态" }, { status: 400 });
        next = {
          ...next,
          commitments: setCommitmentStatus(next.commitments, id, status, round, body.reason),
        };
        break;
      }
      case "addClue": {
        const r = addClue(next.storylines, String(body.lineId || ""), round, {
          tag: body.tag,
          content: String(body.content || ""),
        });
        next = { ...next, storylines: r.storylines };
        break;
      }
      case "completeLine": {
        next = { ...next, storylines: completeLine(next.storylines, String(body.lineId || ""), round) };
        break;
      }
      case "createLine": {
        const title = String(body.title || "").trim();
        if (!title) return NextResponse.json({ error: "故事线标题不能为空" }, { status: 400 });
        const type: SagaLineType = body.type === "main" ? "main" : "side";
        const r = createLine(next.storylines, { title, type, description: body.description, parentId: body.parentId }, round);
        next = { ...next, storylines: r.storylines };
        break;
      }
      case "switchLineType": {
        const type: SagaLineType = body.type === "main" ? "main" : "side";
        next = {
          ...next,
          storylines: switchLineType(next.storylines, String(body.lineId || ""), type),
        };
        break;
      }
      case "addCard": {
        const title = String(body.title || "").trim();
        if (title.length < 2) return NextResponse.json({ error: "世界卡名字太短" }, { status: 400 });
        // 玩家手选的分类优先；只有没选（或非法值）时才交给确定性分类器建议。
        // 曾在这里一律用 suggestCategory，导致玩家指定 faction/item 也被塞进 custom。
        const chosen = typeof body.category === "string" ? body.category : "";
        const category = (ALL_WORLD_CATEGORIES as readonly string[]).includes(chosen)
          ? (chosen as SagaWorldCard["category"])
          : suggestCategory(title, body.entityType);
        const r = registerCard(next.worldCards, {
          title,
          // 玩家手填的卡默认已确认（不是 AI 随口名词，无需再审）
          category,
          content: typeof body.content === "string" ? body.content : "",
          depth: typeof body.depth === "number" ? body.depth : 3,
          source: "player",
          round,
          approved: true,
        });
        next = { ...next, worldCards: r.cards };
        break;
      }
      case "addCommitment": {
        const r = createCommitment(next.commitments, {
          description: String(body.description || ""),
          priority: body.priority,
          closureConditions: Array.isArray(body.closureConditions) ? body.closureConditions : [],
          round,
        });
        next = { ...next, commitments: r.commitments };
        break;
      }
      /**
       * 从素材再导一次（2026-11-28）。
       *
       * 用途有两个：① 老存档（素材从没搬过）把整库搬进来；② 派生本在小说项目里新写了设定，
       * 想同步进来。语义是**补空白**不是覆盖——玩家在面板上改过的正文一个字都不会被顶掉。
       */
      case "importMaterials": {
        let snapshot: unknown = {};
        try { snapshot = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {}; } catch { /* 坏快照当空 */ }
        const bundle = await materialsForSaga({ projectId: saga.projectId, snapshot });
        const incoming = cardsFromMaterials(bundle, { round }).cards;
        const merged = mergeMaterials(next.worldCards, incoming);
        next = { ...next, worldCards: merged.cards.slice(-NARRATIVE_CAPS.worldCards) };
        // 回执要说人话：新收几条、补全几条、素材一共几条——不然"点了没反应"和"点成功了"长得一样
        receipt = {
          added: merged.added,
          filled: merged.filled,
          scanned: incoming.length,
        };
        break;
      }
      /** 一键确认全部待审卡：素材继承来的本来就该是已确认，界面别再逼玩家点几十次 */
      case "bulkApprove": {
        next = {
          ...next,
          worldCards: next.worldCards.map((c) => (c.reviewStatus === "pending" ? { ...c, reviewStatus: "approved" } : c)),
        };
        break;
      }
      case "deleteCard": {
        const id = String(body.id || "");
        if (!id) return NextResponse.json({ error: "缺少世界卡 id" }, { status: 400 });
        next = { ...next, worldCards: next.worldCards.filter((c) => c.id !== id) };
        break;
      }
      default:
        return NextResponse.json({ error: `未知操作：${action}` }, { status: 400 });
    }

    const clean = normalizeLedger(next);
    // 关键：读旧信封 → 保留因果种子 → 写回，绝不能整列覆盖
    const envelope = writeEnvelope(saga.causality, envelopeSeeds(saga.causality), clean);
    await prisma.gameSaga.update({
      where: { id: sagaId },
      data: { causality: envelope as any },
    });

    return NextResponse.json({ ok: true, ledger: clean, summary: narrativeSummary(clean), ...receipt });
  } catch (e: any) {
    console.error("[game narrative] 更新失败:", e);
    return NextResponse.json({ error: e?.message || "更新叙事账本失败" }, { status: 500 });
  }
}
