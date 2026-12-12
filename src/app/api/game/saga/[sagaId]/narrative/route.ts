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
import { createCommitment, plantFromSeeds, setCommitmentStatus } from "@/core/game/narrative/foreshadow";
import { closeSeedManually, makeManualSeed } from "@/core/game/causality-ledger";
import type { CausalitySeed } from "@/core/game/types";
import { addClue, completeLine, createLine, mergeLineDetail, switchLineType } from "@/core/game/narrative/storyline";
import { draftLineDetail, draftStorylines } from "@/core/game/narrative/draft";
import { stageOf } from "@/core/game/narrative/worldline";
import { upsertHistoryEvent, buildRuleDirectorAdvice, ingestChapterHistory } from "@/core/game/world-history";
import { generateDirectorAdvice } from "@/core/game/story-director";
import { normalizeWorldSettings } from "@/core/game/npc-line";
import { narrativeSummary } from "@/core/game/narrative/context";
import { NARRATIVE_CAPS } from "@/core/game/narrative/types";
import { cardsFromMaterials, mergeMaterials } from "@/core/game/materials";
import { MATERIAL_TABLE_CATEGORIES, materialsForSaga } from "@/lib/materials";
import { collectThreads } from "@/core/game/session-threads";
import { parseExtensions } from "@/core/game/session-extensions";
import { ensureImportedCards } from "@/lib/saga-card-pool";
import { normalizeAppearance } from "@/core/game/item-cards";
import { playerSafeLedger, playerSafeSeeds } from "@/core/game/narrative/visibility";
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
      narrativeMode: true,
      // 工作台要显示「线的走法」三选一（2026-11-29）
      worldSettings: true,
      chapters: { select: { index: true } },
    },
  });
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
  let ledger = readNarrative(saga.causality);
  /**
   * 世界卡补搬（2026-11-30）：与 GET /saga 同一个函数，同一条判据。
   *
   * 世界工作台读的是这个接口。如果这里不补，玩家点名字进来看到的是
   * 「暂无世界条目」——而点名字那一步明明已经命中了一张卡，两边对不上。
   *
   * 判据含"分类修复"：补搬先上线、分类后修，中间那批卡进库时全是 custom。
   * 只看 added/filled 会漏掉这一步，玩家会继续看到「自定义 107」。
   */
  const needsCardWork =
    !ledger.worldCards.some((c) => c.source === "import") ||
    ledger.worldCards.some((c) => c.source === "import" && c.category === "custom");
  if (needsCardWork) {
    const ensured = await ensureImportedCards(sagaId);
    if (ensured.added || ensured.filled || ensured.recategorized) {
      ledger = { ...ledger, worldCards: ensured.cards };
    }
  }
  const totalChapters = Math.max(1, saga.chapters.length || 1);
  const chapterIndex = Math.max(0, ...saga.chapters.map((c) => Math.max(0, (c.index || 1) - 1)));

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

  /**
   * 暗线只给上帝视角看（2026-11-29）。
   *
   * 与 `secretLedger` 同一条规矩：主角不知道的线，界面上一行字都不该露。
   * 普通视角拿到的是**过滤后的账本**，不是"传过去再藏起来"——
   * 藏在前端等于把剧透发给玩家。
   */
  const isGod = (saga as any).narrativeMode === "god";
  const viewLedger: NarrativeLedger = isGod ? ledger : playerSafeLedger(ledger, { chapterIndex });
  const viewSeeds = isGod ? envelopeSeeds(saga.causality) as any[] : playerSafeSeeds(envelopeSeeds(saga.causality) as any[], ledger);

  return NextResponse.json({
    ok: true,
    ledger: viewLedger,
    /** 是否能看见暗线（界面据此决定要不要解释"标着暗的那几条是什么"） */
    canSeeHidden: isGod,
    /** 素材搬过没有：false = 上面那张卡池还不完整 */
    seeded,
    /** 还能搬进来多少条（世界书条数 + 表格张数），给面板一句提示用 */
    seedable,
    stage: stageOf(chapterIndex, totalChapters),
    summary: narrativeSummary(viewLedger),
    // 因果种子与账本同住一个信封：界面要分「埋着的 / 已经回响」，就得拿到原始种子。
    // 只读不写——这里不合并、不改 triggered，交给消费方 splitCausality 分组。
    causality: viewSeeds,
    /** 本程线索：物品 / 关系 / 地方 / 大事（没有就是空的，界面不显示） */
    threads,
    /**
     * 此刻在哪（2026-11-28）：世界页的召回预览要把"处境"拼进票据，
     * 否则只拿玩家手写的一句话去算，常驻卡看起来比实际少，玩家会以为预览在骗人。
     */
    here: (ext as any)?.places?.current || "",
    /** 线的走法：工作台三选一读它（2026-11-29） */
    lineStyle: normalizeWorldSettings((saga as any).worldSettings).lineStyle,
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
      // 素材池动作要回到源头去读（小说项目 / 建本快照），所以这里多取两列；
      // 起线草稿还要标题 / 主角名 / 章数（2026-11-29）
      select: {
        causality: true,
        projectId: true,
        sourceSnapshot: true,
        title: true,
        playAsName: true,
        narrativeMode: true,
        updatedAt: true,
        chapters: { select: { index: true, title: true, digest: true, content: true } },
      },
    });
    if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

    const ledger = readNarrative(saga.causality);
    // 这是「当前游戏回合」，不是账本修订号。每次整理编年史/改伏笔都 +1 会让导演
    // 误以为主线停滞了好几轮；工作台操作不能推动故事时间。
    const round = Math.max(1, ledger.updatedRound);
    let next: NarrativeLedger = { ...ledger };
    /**
     * 因果种子与账本同住一个信封的两个键（2026-11-29）。
     * 以前这里只读账本、写回时原样塞回旧种子——所以「在工作台记一颗因」没法实现。
     * 现在把种子也提到局部变量里，改完一起写回。
     */
    let seeds = envelopeSeeds(saga.causality) as CausalitySeed[];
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
        /**
         * 外观填表（2026-11-30 用户：「外观可以革新，用填表来更新状态」）。
         * 只认五个键、每个 40 字——外观是给画师的一句话，不是第二段正文。
         */
        if (raw.appearance && typeof raw.appearance === "object") {
          allowed.appearance = normalizeAppearance(raw.appearance);
        }
        /**
         * 在面板上改名也是一次「升级」（2026-11-30）。
         *
         * 用户要的跟踪：「检索的时候不能换个名字或者就是他却不认识」。
         * 引擎自动建卡那条路已经这么做了（`upsertItemCard`），手改这条路不能例外——
         * 否则玩家在界面上把「裹布的剑」改成「神龙剑」，旧名当场消失，
         * 正文里再提到「裹布的剑」就翻不到这一条了。
         */
        const before = next.worldCards.find((c) => c.id === id);
        if (before && before.category === "item" && allowed.title && allowed.title.trim() !== before.title) {
          const oldTitle = before.title;
          allowed.aliases = Array.from(
            new Set([...(before.aliases || []), oldTitle].map((a) => String(a || "").trim()).filter(Boolean))
          )
            .filter((a) => a !== allowed.title!.trim())
            .slice(-6);
          allowed.keys = Array.from(new Set([...(allowed.keys || before.keys || []), allowed.title.trim(), ...allowed.aliases]));
          allowed.avatarVersion = Number(before.avatarVersion || 0) + 1;
        }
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
        const r = createLine(
          next.storylines,
          {
            title,
            type,
            description: body.description,
            parentId: body.parentId,
            // 明线/暗线（2026-11-29）：暗线只有上帝视角看得见
            visibility: body.visibility === "hidden" ? "hidden" : "open",
            origin: body.origin === "ai" ? "ai" : "player",
            // 草稿带来的要素 / 人物 / 脉络（2026-11-29）：只收结构化对象，
            // createLine 内部再按类型过滤一遍，ending 永远不落库
            elements: body.elements && typeof body.elements === "object" ? body.elements : undefined,
            cast: Array.isArray(body.cast) ? body.cast : undefined,
            beats: Array.isArray(body.beats) ? body.beats : undefined,
          },
          round,
        );
        next = { ...next, storylines: r.storylines };
        break;
      }
      /**
       * 起线草稿（2026-11-29）：调一次模型，**不落库**。
       * 学的就是小说模式那条链——先给草稿，玩家挑/改，再走 createLine 落库。
       * 直接写进账本的话，AI 猜的线会立刻开始吃后续事件，玩家连否掉的机会都没有。
       */
      case "draftLines": {
        let synopsis = "";
        try { synopsis = JSON.parse(saga.sourceSnapshot || "{}")?.synopsis || ""; } catch { /* 快照坏了就不给总纲 */ }
        const draftLedger = saga.narrativeMode === "god"
          ? next
          : playerSafeLedger(next, { chapterIndex: Math.max(0, ...saga.chapters.map((c) => c.index - 1)) });
        const drafts = await draftStorylines({
          sagaTitle: saga.title,
          synopsis,
          playerName: saga.playAsName || "",
          chapterIndex: Math.max(0, ...saga.chapters.map((c) => c.index || 0)) - 1,
          round,
          existing: draftLedger.storylines,
          chronicle: draftLedger.chronicle,
          worldTitles: next.worldCards.map((c) => c.title),
          brief: String(body.brief || ""),
          count: Number(body.count) || 3,
        });
        return NextResponse.json({ ok: true, drafts });
      }
      /**
       * 把「只有标题的线」填清楚（2026-11-29 用户：
       * 「有 ai 填充的 ui，能够把故事填充清楚，而不是单独建立个标题」）。
       *
       * 分两步：draftLineDetail 只出内容不落库（玩家能看、能不要）；
       * applyLineDetail 才写回，而且是**补空白**——已有的描述/要素一个字都不动。
       */
      case "draftLineDetail": {
        const lineId = String(body.lineId || "");
        const draftLedger = saga.narrativeMode === "god"
          ? next
          : playerSafeLedger(next, { chapterIndex: Math.max(0, ...saga.chapters.map((c) => c.index - 1)) });
        const line = draftLedger.storylines.find((s) => s.id === lineId);
        if (!line) return NextResponse.json({ error: "这条线不存在" }, { status: 404 });
        let synopsis = "";
        try { synopsis = JSON.parse(saga.sourceSnapshot || "{}")?.synopsis || ""; } catch { /* 坏快照当没有 */ }
        const detail = await draftLineDetail({
          sagaTitle: saga.title,
          synopsis,
          playerName: saga.playAsName || "",
          round,
          line,
          chronicle: draftLedger.chronicle,
          worldTitles: next.worldCards.map((c) => c.title),
          brief: String(body.brief || ""),
        });
        if (!detail) {
          return NextResponse.json({ ok: false, error: "这次没补出来——换个说法再试，或自己写两句" });
        }
        return NextResponse.json({ ok: true, detail });
      }
      case "applyLineDetail": {
        const lineId = String(body.lineId || "");
        const d = body.detail && typeof body.detail === "object" ? body.detail : null;
        if (!d) return NextResponse.json({ error: "缺少要写入的内容" }, { status: 400 });
        const r = mergeLineDetail(
          next.storylines,
          lineId,
          {
            description: typeof d.description === "string" ? d.description : "",
            elements: d.elements && typeof d.elements === "object" ? d.elements : {},
            cast: Array.isArray(d.cast) ? d.cast : [],
            beats: Array.isArray(d.beats) ? d.beats : [],
          },
          round,
        );
        next = { ...next, storylines: r.storylines };
        receipt = { filled: r.filled };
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
      /**
       * 明线 ↔ 暗线（2026-11-29）。
       * 新开的线默认明；玩家写下"这条其实主角不知道"时用它改。
       * 只是记账口径，不动事件、不动要素。
       */
      case "setLineVisibility": {
        const lineId = String(body.lineId || "");
        const visibility = body.visibility === "hidden" ? "hidden" : "open";
        next = {
          ...next,
          storylines: next.storylines.map((s) => (s.id === lineId ? { ...s, visibility } : s)),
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
        /**
         * 触发词（2026-11-29）：`registerCard` 只会把标题当词。
         * 小说侧新建世界书是「标题 + keys 一起给」的，游戏本这里跟上——
         * 否则玩家在工作台填了三个别名，保存后一个都不生效，界面还显示填过。
         * 只补自己这一张，不动别的卡（patchCard 按 id 命中，id 空就不调）。
         */
        const newKeys = Array.isArray(body.keys)
          ? body.keys.map((k: unknown) => String(k || "")).filter(Boolean)
          : [];
        next = {
          ...next,
          worldCards:
            newKeys.length && r.added ? patchCard(r.cards, r.added.id, { keys: newKeys }) : r.cards,
        };
        break;
      }
      case "addCommitment": {
        const r = createCommitment(next.commitments, {
          description: String(body.description || ""),
          priority: body.priority,
          closureConditions: Array.isArray(body.closureConditions) ? body.closureConditions : [],
          round,
          lineId: body.lineId ? String(body.lineId) : undefined,
        });
        next = { ...next, commitments: r.commitments };
        break;
      }
      /**
       * 在工作台记一颗因（2026-11-29）。
       * 用户原话：「因果伏笔也可以在这同步记录，本身就可能是一条线的一个契机」。
       * 双写是硬要求：只写种子不登记伏笔，引擎的兑现判定（detectPayoffs）看不到它，
       * 界面上有、正文里永远不响——那是最难发现的那种假成功。
       */
      case "addSeed": {
        const seed = makeManualSeed(
          {
            type: body.type,
            subject: String(body.subject || ""),
            description: String(body.description || ""),
            lineId: body.lineId ? String(body.lineId) : undefined,
          },
          round,
          seeds.length,
        );
        if (!seed) return NextResponse.json({ error: "写清「因」涉及谁、以及它是什么事" }, { status: 400 });
        seeds = [...seeds, seed];
        const planted = plantFromSeeds(next.commitments, [seed], round);
        next = { ...next, commitments: planted.commitments };
        receipt = { seed };
        break;
      }
      /**
       * 手动标「已了」（2026-11-29）。
       * 记 triggeredBy:"player"——手标可以不演就销账，事后要能看出哪些账是这么销的。
       */
      case "closeSeed": {
        const id = String(body.id || "");
        const r = closeSeedManually(seeds, id, round);
        if (!r.closed) return NextResponse.json({ error: "这颗因已经了了，或不存在" }, { status: 404 });
        seeds = r.seeds;
        // 伏笔账同源销账，否则提示词里还挂着这笔（显示已了、AI 还在还）
        next = {
          ...next,
          commitments: setCommitmentStatus(next.commitments, `cm_seed_${id}`, "fulfilled", round, "玩家在工作台手动标已了"),
        };
        receipt = { closed: r.closed };
        break;
      }
      /**
       * 用一颗因开一条线（2026-11-29）。
       * 这是「因果本身就是一条线的契机」落地的那一步：线名默认取这颗因的 subject，
       * 简述取因的描述，人物取相关实体；开完把 lineId 回写给种子与伏笔。
       * 同名线已存在就只挂靠，不重复建——重复的线会让同一件事在时间轴上出现两遍。
       */
      case "seedToLine": {
        const id = String(body.id || "");
        const seed = seeds.find((s) => s.id === id);
        if (!seed) return NextResponse.json({ error: "这颗因不存在" }, { status: 404 });
        const title = String(body.title || seed.subject || "").trim().slice(0, 60);
        if (!title) return NextResponse.json({ error: "给这条线起个名" }, { status: 400 });
        const existing = next.storylines.find((s) => s.title === title);
        if (existing) {
          seeds = seeds.map((s) => (s.id === id ? { ...s, lineId: existing.id } : s));
          next = {
            ...next,
            commitments: next.commitments.map((c) => (c.linkedSeedId === id ? { ...c, lineId: existing.id } : c)),
          };
          receipt = { lineId: existing.id, reused: true };
          break;
        }
        const r = createLine(
          next.storylines,
          {
            title,
            type: body.type === "main" ? "main" : "side",
            description: seed.description,
            visibility: body.visibility === "hidden" ? "hidden" : "open",
            origin: "player",
            cast: seed.subject ? [seed.subject] : undefined,
          },
          round,
        );
        if (!r.line) return NextResponse.json({ error: "这条线没建成" }, { status: 400 });
        const lineId = r.line.id;
        // 因本身也记进这条线的时间轴：开线那一刻发生过「种下这个因」，不是空的
        const withClue = seed.description
          ? addClue(r.storylines, lineId, round, { tag: seed.type, content: seed.description }).storylines
          : r.storylines;
        seeds = seeds.map((s) => (s.id === id ? { ...s, lineId } : s));
        next = {
          ...next,
          storylines: withClue,
          commitments: next.commitments.map((c) => (c.linkedSeedId === id ? { ...c, lineId } : c)),
        };
        receipt = { lineId, line: r.line };
        break;
      }
      /**
       * 把一颗「还没归线」的因挂到已有线上（2026-11-29）。
       * 与 seedToLine 分开：一个是新建，一个是归入，界面上是两个按钮两件事。
       */
      case "linkSeedToLine": {
        const id = String(body.id || "");
        const lineId = String(body.lineId || "");
        if (!seeds.some((s) => s.id === id)) return NextResponse.json({ error: "这颗因不存在" }, { status: 404 });
        if (!next.storylines.some((s) => s.id === lineId)) return NextResponse.json({ error: "这条线不存在" }, { status: 404 });
        seeds = seeds.map((s) => (s.id === id ? { ...s, lineId } : s));
        next = {
          ...next,
          commitments: next.commitments.map((c) => (c.linkedSeedId === id ? { ...c, lineId } : c)),
        };
        receipt = { lineId };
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
      case "upsertHistory": {
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!title) return NextResponse.json({ error: "给这件大事写个标题" }, { status: 400 });
        const oldEvent = typeof body.id === "string" ? (next.history || []).find((e) => e.id === body.id) : null;
        const event = {
          ...(oldEvent || {}),
          ...(typeof body.id === "string" ? { id: body.id } : {}),
          title,
          detail: typeof body.detail === "string" ? body.detail : "",
          agoYears: body.agoYears === null || body.agoYears === "" ? null : Number(body.agoYears),
          era: typeof body.era === "string" ? body.era : "",
          category: body.category,
          importance: body.importance || oldEvent?.importance,
          chapterIndex: oldEvent?.chapterIndex ?? (Number.isFinite(Number(body.chapterIndex)) ? Number(body.chapterIndex) : undefined),
          day: oldEvent?.day,
          lineId: typeof body.lineId === "string" ? body.lineId : undefined,
          commitmentId: typeof body.commitmentId === "string" ? body.commitmentId : undefined,
          participants: Array.isArray(body.participants) ? body.participants : [],
          // 保留 chapter:<n> / family:<id> 同源键，否则编辑后下次导入会复制一条。
          sourceRef: oldEvent?.sourceRef,
          chapterSummary: oldEvent?.chapterSummary,
          chapterBeats: oldEvent?.chapterBeats,
          source: "player" as const,
        };
        next = { ...next, history: upsertHistoryEvent(next.history || [], event) };
        break;
      }
      case "deleteHistory": {
        const id = String(body.id || "");
        if (!id) return NextResponse.json({ error: "缺少历史事件 id" }, { status: 400 });
        next = { ...next, history: (next.history || []).filter((e) => e.id !== id) };
        break;
      }
      case "importChronicle": {
        let history = next.history || [];
        let touched = 0;
        for (const chapter of saga.chapters) {
          const chapterIndex = Math.max(0, chapter.index - 1);
          // 以数据库里的真实章号/章名/章纲为准。旧 narrative.chronicle 可能有
          // 1 基错位，不能拿它的摘要覆盖真正属于这一章的内容。
          const summary = chapter.digest
            || chapter.content.replace(/\s+/g, " ").slice(-900);
          const result = ingestChapterHistory(history, {
            chapterIndex,
            chapterTitle: chapter.title,
            summary,
          });
          history = result.events;
          if (result.changed) touched += 1;
        }
        next = { ...next, history };
        receipt.imported = touched;
        receipt.total = history.length;
        break;
      }
      case "refreshDirector": {
        const directorChapterIndex = Math.max(0, ...saga.chapters.map((c) => c.index - 1));
        const directorInput = saga.narrativeMode === "god"
          ? next
          : playerSafeLedger(next, { chapterIndex: directorChapterIndex });
        const fallback = buildRuleDirectorAdvice(directorInput, {
          chapterIndex: directorChapterIndex,
          round: next.updatedRound,
        });
        const advice = await generateDirectorAdvice({
          ledger: directorInput,
          chapterIndex: directorChapterIndex,
          round: next.updatedRound,
          playerName: saga.playAsName || "",
          here: typeof body.here === "string" ? body.here : undefined,
          fallback,
        });
        // 模型等待期间玩家可能刚好结束一回合并写入新故事线/家庭账。
        // 不能拿请求开始时的旧快照整份覆盖：重读最新信封，只替换 director。
        const freshSaga = await prisma.gameSaga.findUnique({
          where: { id: sagaId },
          select: { causality: true },
        });
        const freshLedger = readNarrative(freshSaga?.causality);
        const freshSeeds = freshSaga ? envelopeSeeds(freshSaga.causality) as CausalitySeed[] : seeds;
        next = { ...freshLedger, director: advice };
        seeds = freshSeeds;
        break;
      }
      default:
        return NextResponse.json({ error: `未知操作：${action}` }, { status: 400 });
    }

    let clean = normalizeLedger(next);
    // 关键：读旧信封 → 保留因果种子 → 写回，绝不能整列覆盖。
    // 导演模型可能等待几十秒；用 updatedAt 做乐观锁，若期间回合已落库，
    // 以最新账本为底只合并 director，再试一次，避免整份旧快照覆盖新进度。
    let writeRaw = saga.causality;
    let writeSeeds = seeds;
    if (action === "refreshDirector") {
      let expectedUpdatedAt = saga.updatedAt;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const envelope = writeEnvelope(writeRaw, writeSeeds, clean);
        const changed = await prisma.gameSaga.updateMany({
          where: { id: sagaId, updatedAt: expectedUpdatedAt },
          data: { causality: envelope as any },
        });
        if (changed.count > 0) break;
        const latest = await prisma.gameSaga.findUnique({
          where: { id: sagaId },
          select: { causality: true, updatedAt: true },
        });
        if (!latest) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });
        writeRaw = latest.causality;
        writeSeeds = envelopeSeeds(latest.causality) as CausalitySeed[];
        expectedUpdatedAt = latest.updatedAt;
        clean = { ...readNarrative(latest.causality), director: clean.director };
        if (attempt === 2) {
          return NextResponse.json({ error: "剧情刚被新回合更新，请再点一次重新研判", code: "DIRECTOR_CONFLICT" }, { status: 409 });
        }
      }
    } else {
      const envelope = writeEnvelope(writeRaw, writeSeeds, clean);
      await prisma.gameSaga.update({
        where: { id: sagaId },
        data: { causality: envelope as any },
      });
    }

    const responseLedger = saga.narrativeMode === "god"
      ? clean
      : playerSafeLedger(clean, {
          chapterIndex: Math.max(0, ...saga.chapters.map((c) => c.index - 1)),
        });
    const responseSeeds = saga.narrativeMode === "god"
      ? writeSeeds
      : playerSafeSeeds(writeSeeds, clean);
    return NextResponse.json({
      ok: true,
      ledger: responseLedger,
      summary: narrativeSummary(responseLedger),
      causality: responseSeeds,
      ...receipt,
    });
  } catch (e: any) {
    console.error("[game narrative] 更新失败:", e);
    return NextResponse.json({ error: e?.message || "更新叙事账本失败" }, { status: 500 });
  }
}
