/**
 * 游戏本（Saga）—— 详情 / 更新 / 删除
 *
 * GET    /api/game/saga/[sagaId]：详情（含章节列表，含每章会话状态）
 * PATCH  /api/game/saga/[sagaId]：{ title?, playAsCharacterId?, playAsName?, rollMode? }
 * DELETE /api/game/saga/[sagaId]：删除游戏本（级联删章节与会话；不可逆）
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getApprovedCharacters } from "@/lib/approved-cards";
import { looksLikePersonName } from "@/core/game/character-admission";
import { causalityOnly } from "@/core/game/session-extensions";
import { normalizeWorldSettings } from "@/core/game/npc-line";
import { readNarrative } from "@/core/game/narrative/ledger";
import { narrativeSummary } from "@/core/game/narrative/context";
import { ensureImportedCards } from "@/lib/saga-card-pool";

type Params = { params: Promise<{ sagaId: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    include: {
      chapters: {
        orderBy: { index: "asc" },
        // 取**最近一局**（重开过一章时，旧会话的轮次不该冒充当前进度）。
        // updatedAt 给前端判断"最后玩的是哪一章"——按轮次排会选错（详见页面 1065 行注释）。
        include: {
          sessions: {
            orderBy: { createdAt: "desc" },
            select: { id: true, status: true, currentRound: true, totalWords: true, updatedAt: true },
          },
        },
      },
    },
  });
  if (!saga) return NextResponse.json({ error: "游戏本不存在" }, { status: 404 });

  /**
   * 世界卡补搬（2026-11-30）。
   *
   * 用户：「世界卡 包括物品都需要有对应，不能乱，**世界卡不是一堆吗**」。
   * 真机数据：13 个游戏本里 12 个账本 0 卡，其中一个的素材快照有 107 条世界书。
   * 素材在、卡不在 → 下面对 `cardIndex` 只读账本，于是点任何名字都命中不了，
   * 每次点都变成"新建一张空卡"，越点越乱。
   *
   * 这里补一次（幂等、只增不减、写前重读）。已经有 import 卡的本一次查询都不多花。
   */
  {
    const ledgerNow = readNarrative((saga as any).causality);
    /**
     * 判据要包含"分类修复"（2026-11-30）：补搬先上线、分类后修，
     * 中间那批卡已经进库且全是 custom。只看 `added/filled` 会漏掉这一步，
     * 于是接口继续返回「自定义 107」——修了等于没修。
     */
    const needsWork =
      !ledgerNow.worldCards.some((c) => c.source === "import") ||
      ledgerNow.worldCards.some((c) => c.source === "import" && c.category === "custom");
    if (needsWork) {
      const ensured = await ensureImportedCards(sagaId);
      if (ensured.added || ensured.filled || ensured.recategorized) {
        const fresh = await prisma.gameSaga.findUnique({
          where: { id: sagaId },
          select: { causality: true },
        });
        if (fresh) (saga as any).causality = fresh.causality;
      }
    }
  }

  let snapshot: any = {};
  try { snapshot = saga.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : {}; } catch { /* 忽略 */ }

  /**
   * 主角是谁必须唯一且落库（2026-11-28 用户：「没有明确主角是谁，导致主角能交互自己」）。
   *
   * 病根：老存档的 playAsName 可能是 null，界面就退回占位串「主角」——
   * 于是「主角」既是玩家、又出现在场景角色列表里，还能对自己对话。
   * 这里按证据补一次，顺序是：角色卡上的 isPlayer → 卡名 → 前传快照里 role=主角/玩家的人。
   * 推断出来**写回库**，不是只改展示——引擎按 playAsName 结算物品归属与好感，
   * 只在界面上补一个名字，等于什么都没修。
   */
  let playAsName = saga.playAsName;
  if (!playAsName) {
    try {
      const sheets = (saga.characterSheets || {}) as Record<string, any>;
      const fromSheet =
        Object.entries(sheets).find(([, s]: any) => s?.isPlayer)?.[0]
        || Object.values(sheets).find((s: any) => s?.isPlayer && s?.name)?.name
        || "";
      const fromSnapshot = (Array.isArray(snapshot.characters) ? snapshot.characters : [])
        .find((c: any) => /主角|玩家|protagonist/i.test(String(c?.role || "")))?.name || "";
      const picked = String(fromSheet || fromSnapshot || "").trim();
      if (picked) {
        playAsName = picked;
        await prisma.gameSaga.update({ where: { id: sagaId }, data: { playAsName: picked } });
      }
    } catch { /* 推断失败就照旧返回，不能因为补名字把详情接口打挂 */ }
  }

  // 扮演候选（P0-3）：派生本取项目角色卡现值；从零新建用前传快照角色
  let playAsCandidates: Array<{ id: string | null; name: string; role: string; brief: string }> = [];
  // 热点名候选（P1 万物可交互）：项目全部角色卡名（含待审——正文人名必须可点，不随审批状态掉链子）
  let hotspotNames: string[] = [];
  if (saga.projectId) {
    const chars = await getApprovedCharacters(prisma, saga.projectId, { take: 30 });
    playAsCandidates = chars.map((c: any) => ({
      id: c.id ?? null,
      name: c.name,
      role: c.role || "",
      brief: (c.background || "").slice(0, 80),
    }));
    const allChars = await prisma.characterCard.findMany({
      where: { projectId: saga.projectId },
      select: { name: true },
      take: 60,
    });
    hotspotNames = allChars.map((c: any) => c.name).filter(Boolean);
  } else if (Array.isArray(snapshot.characters)) {
    /**
     * 改名残留清理（2026-12-05 真机：改完出现两个同名同人）：
     * 旧版本只改 characterSheets，没改快照；于是旧名从 snapshot 又长回来。
     * 现在改名会同步快照，这里再做一道显示层兜底——与当前扮演者背景相同、
     * 名字不同、且同样是「玩家扮演」的旧快照，不再作为候选出现。
     */
    const savedSheets = (saga.characterSheets || {}) as Record<string, any>;
    const playerBg = String(savedSheets[saga.playAsName || ""]?.background || "").slice(0, 80);
    playAsCandidates = snapshot.characters
      .filter((c: any) => looksLikePersonName(String(c?.name || "")))
      .filter((c: any) => !(
        playerBg
        && c.name !== saga.playAsName
        && String(c.background || "").slice(0, 80) === playerBg
      ))
      .map((c: any) => ({
        id: null,
        name: c.name,
        role: c.role || "",
        brief: (c.background || "").slice(0, 80),
      }));
    hotspotNames = snapshot.characters
      .filter((c: any) => looksLikePersonName(String(c?.name || "")))
      .filter((c: any) => !(
        playerBg
        && c.name !== saga.playAsName
        && String(c.background || "").slice(0, 80) === playerBg
      ))
      .map((c: any) => c.name)
      .filter(Boolean);
  }

  return NextResponse.json({
    ok: true,
    saga: {
      id: saga.id,
      title: saga.title,
      projectId: saga.projectId,
      sourceBookName: snapshot.bookName || null,
      synopsis: snapshot.synopsis || "",
      loreEntries: Array.isArray(snapshot.lore)
        ? snapshot.lore.map((l: any) => ({
            title: l.title || "",
            content: l.content || "",
            // 分类与触发词要给界面用（世界面板按类分组、地点靠 keys 认名），别再这里削掉
            ...(l.category ? { category: l.category } : {}),
            ...(Array.isArray(l.keys) && l.keys.length ? { keys: l.keys } : {}),
          }))
        : [],
      hotspotNames,
      playAsCharacterId: saga.playAsCharacterId,
      playAsName,
      // 叙事视点：first 第二人称亲历 | third 第三人称小说镜头 | god 群像上帝/GM
      narrativeMode: (saga as any).narrativeMode || "first",
      // 群像制开关（2026-12-02 真机：GET 白名单漏了这个字段——PATCH 明明成功、
      // load() 拉回来永远是 undefined，按钮点了永远「群像」两个字的空响应）
      ensemble: !!(saga as any).ensemble,
      // 暗线账本：仅上帝/GM 视角对玩家公开真相；其他视角永远只见表层（空数组）
      secretLedger: ((saga as any).narrativeMode || "first") === "god"
        ? (() => { try { return JSON.parse(saga.secretLedger || "[]"); } catch { return []; } })()
        : [],
      // 是否已有可编辑角色卡档案（前端据此在首次进入时弹一次「确认你的角色」）
      hasCharacterSheets: !!saga.characterSheets && Object.keys(saga.characterSheets as object).length > 0,
      // 右栏体力/精神读当前扮演者的档案；没有档案或没有数值时为 null，
      // 前端显示“—”，不再用写死的 82/64 假装实时状态。
      myVitals: (() => {
        try {
          const viewer = playAsName || "";
          const status = viewer ? (saga.characterSheets as any)?.[viewer]?.status : null;
          return {
            hp: typeof status?.hp === "number" ? status.hp : null,
            spirit: typeof status?.spirit === "number" ? status.spirit : null,
            injury: typeof status?.injury === "string" ? status.injury : "",
          };
        } catch {
          return { hp: null, spirit: null, injury: "" };
        }
      })(),
      // 别名定向索引（2026-11-26）：正文点到「老黄」时，只有卡上显式写了 aliases
      // 或「人称老黄」才定向到黄老九；没有证据就原样返回走语义降级，绝不靠字猜。
      // 只吐定向需要的四个字段，不把整张档案塞进详情响应。
      sheetAliases: (() => {
        try {
          const sheets = (saga.characterSheets || {}) as Record<string, any>;
          return Object.values(sheets)
            .filter((s: any) => s && s.name)
            .map((s: any) => ({ name: s.name, aliases: s.aliases, background: s.background, notes: s.notes }));
        } catch { return []; }
      })(),
      // 换人闸门（2026-11-26）：主角是否已死。只认引擎写下的 dead 标记——
      // 引擎仅在正文明写 RESULT|丧命 且动词 kill 时才写，不从文字或骰面猜。
      protagonistDead: (() => {
        try {
          const sheets = (saga.characterSheets || {}) as Record<string, any>;
          const viewer = saga.playAsName || "";
          return !!viewer && !!sheets[viewer]?.dead;
        } catch { return false; }
      })(),
      rollMode: saga.rollMode,
      /** 世界开关（含章名风格）：目录抽屉里那一行"章名 古典/白描/悬念"读的就是它 */
      worldSettings: normalizeWorldSettings((saga as any).worldSettings),
      // 好感账：人物卡要显示"他对你什么态度"。此前该字段只被 saga-map 读去上色，界面从不显示。
      relations: (() => { try { return JSON.parse((saga as any).relations || "{}"); } catch { return {}; } })(),
      // 因果脉络（伏笔系统）：跨章持久化的种子库，玩家可见"种下的因 / 已了的果"。
      // 此前该字段只被引擎写入、提示词读取，前端从不展示——这正是游戏模式"抄小说系统伏笔"的落地点。
      causality: (() => {
        try {
          const raw = (saga as any).causality;
          if (!raw) return [];
          return causalityOnly(raw).map((s: any) => ({
            id: s.id,
            type: s.type,
            subject: s.subject,
            description: s.description,
            plantedRound: s.plantedRound,
            triggered: !!s.triggered,
            triggeredRound: s.triggeredRound ?? null,
          }));
        } catch {
          return [];
        }
      })(),
      /**
       * 叙事账本（故事线/伏笔/世界卡/世界线）：主接口只带摘要，详情走 /narrative 按需拉，
       * 避免每轮 load() 把整本账本塞进主响应。
       *
       * 顺带多给一条 `cardIndex`（2026-11-30 用户：「点开是物品就开物品卡，是势力就开势力卡」）：
       * 正文里点一个名字，前端要知道它是人是地是物是势，才能开对那张卡。
       * 之前没有这份索引，一律当人——于是「镇武司」开出来是人物面板。
       *
       * **必须带 `keys`（触发词）**：世界卡不是一张表，是一堆卡，
       * 而正文里出现的名字常常不在标题里、只写在触发词里——
       * 「照夜刀」属于「逆刃刀魂（金手指）」，「临江渡」属于「九域三十六州地理」。
       * 只给标题，这两个都找不到，于是每次点都新建一张重复卡（用户：「不能乱」）。
       * 仍然不带 `content`：主响应每轮都拉，正文会翻十倍；触发词短，八个封顶。
       */
      ...(() => {
        const ledger = readNarrative((saga as any).causality);
        return {
          narrative: {
            summary: narrativeSummary(ledger),
            hasLedger: !!ledger.storylines.length,
          },
          cardIndex: ledger.worldCards
            .map((c) => ({
              title: String(c.title || "").trim(),
              category: String(c.category || ""),
              keys: (Array.isArray(c.keys) ? c.keys : [])
                .map((k: unknown) => String(k || "").trim().slice(0, 24))
                .filter(Boolean)
                .slice(0, 8),
              /**
               * 物品改名后要靠别名找回同一张卡（「神龙剑」的旧名是「裹布的剑」），
               * 物品栏也要靠它把背包里的名字对到词条上。只给最近几个，短的。
               */
              ...(Array.isArray(c.aliases) && c.aliases.length
                ? { aliases: c.aliases.map((a: unknown) => String(a || "").trim().slice(0, 24)).filter(Boolean) }
                : {}),
              /** 有图才给版本号：物品栏/详情据此决定显示图还是占位 */
              ...(Number(c.avatarVersion || 0) > 0 ? { avatarVersion: Number(c.avatarVersion) } : {}),
              /** 物品卡的真 id：图片接口按它取文件，不靠标题（改名不失效） */
              ...(c.category === "item" ? { cardId: String(c.id || "") } : {}),
            }))
            .filter((c) => c.title && c.category),
        };
      })(),
      playAsCandidates,
      chapters: saga.chapters.map((c) => ({
        id: c.id,
        index: c.index,
        title: c.title,
        outline: c.outline,
        /**
         * 章纲（2026-11-30）：章节收束后由后台总结写入，是「这一章实际发生了什么」。
         * 计划（outline）与实况（digest）是两件事，不能混用同一个字段。
         * 回看页据此显示，没写好的章不给空壳。
         */
        digest: c.digest,
        status: c.status,
        wordCount: (c.content || "").length,
        sessionId: c.sessions[0]?.id ?? null,
        sessionStatus: c.sessions[0]?.status ?? null,
        sessionRound: c.sessions[0]?.currentRound ?? 0,
        sessionWords: c.sessions[0]?.totalWords ?? 0,
        /** 最后一局的更新时间：进本时按它选"接着玩哪一章"，不按轮次多寡 */
        sessionUpdatedAt: c.sessions[0]?.updatedAt ?? null,
      })),
    },
  });
}

export async function PATCH(req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    const body = await req.json();
    const data: any = {};
    if (typeof body.title === "string" && body.title.trim()) data.title = body.title.trim();
    if (typeof body.playAsCharacterId === "string" || body.playAsCharacterId === null) data.playAsCharacterId = body.playAsCharacterId;
    if (typeof body.playAsName === "string" || body.playAsName === null) data.playAsName = body.playAsName;
    if (body.rollMode === "free" || body.rollMode === "tabletop") data.rollMode = body.rollMode;
    // 叙事体制（2026-12-01）：群像制开关。开着时 playAsName 语义=「当前镜头位的人」，
    // 顶栏换跟随走这里，不设死亡闸门、不切章。
    if (typeof body.ensemble === "boolean") data.ensemble = body.ensemble;
    if (body.narrativeMode === "first" || body.narrativeMode === "third" || body.narrativeMode === "god") {
      data.narrativeMode = body.narrativeMode;
    }
    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: "无可更新字段" }, { status: 400 });
    }
    const saga = await prisma.gameSaga.update({ where: { id: sagaId }, data });
    return NextResponse.json({ ok: true, saga });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "更新游戏本失败" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const { sagaId } = await params;
  try {
    await prisma.gameSaga.delete({ where: { id: sagaId } });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "删除游戏本失败" }, { status: 500 });
  }
}
