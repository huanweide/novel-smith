/**
 * 游戏本（Saga）—— 列表与创建
 *
 * POST /api/game/saga
 *  - { mode: "derive", projectId, title? }：以小说项目为前传派生游戏本（快照冻结）
 *  - { mode: "fresh", title }：从零新建游戏本（独立存在，无小说项目）
 *
 * GET /api/game/saga?projectId=xxx（可选过滤）
 *  - 返回游戏本列表（含章节计数）
 *
 * 游戏本定位：自足的创作空间（F6 终版）。派生不污染小说项目任何数据；
 * 游玩全程不回写小说；回流是显式的「导出到小说」动作（另行路由）。
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getApprovedCharacters, getApprovedLore } from "@/lib/approved-cards";
import { loadProjectMaterials } from "@/lib/materials";
import { cardsFromMaterials } from "@/core/game/materials";
import { chainFromLoreTitles } from "@/core/game/geo-chain";
import { seedLedgerFromCards } from "@/core/game/narrative/ledger";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const mode = body.mode === "fresh" ? "fresh" : body.mode === "explore" ? "explore" : "derive";

    // ── 探讨模式创建（推荐路径）：世界观/角色/势力/力量体系/地图/情节都从探讨成果来 ──
    // 与「小说项目」同一套前置创作流程，只是产出物是游戏本（第一视角自由叙事的舞台）。
    if (mode === "explore") {
      const title = (body.title || "").trim();
      if (!title) return NextResponse.json({ error: "缺少游戏本名称" }, { status: 400 });
      const characters = Array.isArray(body.characters) ? body.characters : [];
      const lore = Array.isArray(body.lore) ? body.lore : [];
      const snapshot = {
        bookName: title,
        synopsis: (body.synopsis || "").trim(),
        /**
         * 前置地理骨架（2026-11-28）：「东荒 › 天神州 › 天临城」。
         * 存在建本这一刻，开局第一次打开地图就已经是三层——
         * 不靠玩家走到、也不靠正文恰好提到，才补出上一层。
         * 原样存（字符串/二维数组都收），解析放到用的时候：格式以后能升级，快照不用重写。
         */
        ...(body.geoChain ? { geoChain: body.geoChain } : {}),
        characters: characters.map((c: any) => ({
          name: c.name || "",
          role: c.role || "主角",
          currentStatus: "alive",
          background: c.background || "",
          // 关系要进快照（2026-11-27 真机）：丢了这条，"他和谁有仇"在建本那一刻就没了，
          // 有仇的人一辈子不会起心——世界安静得像没人。
          ...(Array.isArray(c.relations) && c.relations.length ? { relations: c.relations } : {}),
        })),
        // 世界书不能只存标题正文：地点兜底靠 category=geography + keys，
        // 丢了这两样，独立游戏本里「此刻在哪」永远建立不起来（探索/据点整层废掉）
        lore: lore.map((l: any) => ({
          title: l.title || "",
          content: l.content || "",
          ...(l.category ? { category: l.category } : {}),
          ...(Array.isArray(l.keys) && l.keys.length ? { keys: l.keys } : {}),
          ...(typeof l.depth === "number" ? { depth: l.depth } : {}),
          ...(typeof l.insertionOrder === "number" ? { insertionOrder: l.insertionOrder } : {}),
        })),
        derivedAt: new Date().toISOString(),
      };
      const saga = await prisma.gameSaga.create({
        data: {
          title,
          projectId: null,
          sourceSnapshot: JSON.stringify(snapshot),
          // 探讨时若指定了主角名，直接作为扮演视角
          playAsName: (body.playAsName || "").trim() || null,
          // 叙事体制（2026-12-01）：群像制=无固定主角，playAsName 是可空可换的镜头位
          ensemble: body.ensemble === true,
          rollMode: body.rollMode === "free" ? "free" : "tabletop",
          // 探讨成果里的世界书，就是这一本的世界素材池——开局就能在「世界」里看见
          causality: seedLedgerFromCards(cardsFromMaterials({ lore }).cards) as any,
        },
      });
      // 首章：章纲来自探讨的「情节脉络」，开场即有方向
      await prisma.gameSagaChapter.create({
        data: {
          sagaId: saga.id,
          index: 1,
          title: (body.chapterTitle || "").trim() || "第一章",
          outline: (body.outline || "").trim() || null,
        },
      });
      return NextResponse.json({ ok: true, saga });
    }

    // ── 从零新建（快捷路径，保留但 UI 不再主推）──
    if (mode === "fresh") {
      const title = (body.title || "").trim();
      if (!title) return NextResponse.json({ error: "缺少游戏本名称" }, { status: 400 });
      // 世界观前置：从零新建时用户输入的一句话/几句话设定，喂给开场 prompt
      const synopsis = (body.synopsis || "").trim();
      const saga = await prisma.gameSaga.create({
        data: {
          title,
          projectId: null,
          sourceSnapshot: JSON.stringify({
            bookName: title,
            synopsis,
            derivedAt: new Date().toISOString(),
          }),
        },
      });
      // 首章自动建
      await prisma.gameSagaChapter.create({
        data: { sagaId: saga.id, index: 1, title: "第一章" },
      });
      return NextResponse.json({ ok: true, saga });
    }

    // ── 以小说项目为前传派生 ──
    const { projectId } = body;
    if (!projectId) return NextResponse.json({ error: "缺少 projectId" }, { status: 400 });
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: {
        storyNodes: {
          where: { deletedAt: null, type: { not: "volume" } },
          orderBy: { order: "asc" },
          select: { id: true, title: true, content: true, outline: true },
        },
      },
    });
    if (!project) return NextResponse.json({ error: "小说项目不存在" }, { status: 404 });

    // 前传快照：书名/总纲/全部章节正文/角色卡/世界书（冻结为那一刻的世界线）
    const [characters, lore, materials] = await Promise.all([
      getApprovedCharacters(prisma, projectId, { take: 50 }),
      getApprovedLore(prisma, projectId, { take: 50 }),
      // 世界素材池取全量（世界书 400 + 结构化表格 30 张），比快照的 50 条宽得多：
      // 快照只服务地名库和人物，真正影响每一轮怎么写的是这批卡
      loadProjectMaterials(projectId),
    ]);
    const seeded = cardsFromMaterials(materials).cards;
    /**
     * 派生本的前置地理骨架：从项目里 geography 条目的**标题**按层推。
     * 只在"每层恰好一个"时才串（东荒/天神州/天临城）——
     * 同一层有两个就说明这世界是多枝的，硬串成一条线是在编。
     */
    const derivedChain = chainFromLoreTitles(
      (materials.lore || []).filter((l) => String(l.category || "") === "geography").map((l) => l.title),
    );
    const snapshot = {
      bookName: project.name,
      synopsis: project.synopsis || "",
      chapters: project.storyNodes.map((n) => ({ id: n.id, title: n.title, content: n.content || "" })),
      characters: characters.map((c: any) => ({
        name: c.name, role: c.role, currentStatus: c.currentStatus, background: c.background || "",
        // 同 explore：关系是"他为什么会动"的唯一动机来源，不能在快照里丢
        ...(Array.isArray(c.relations) && c.relations.length ? { relations: c.relations } : {}),
      })),
      // 同上：派生快照也保留 category / keys，项目被删后游戏本自己还认得地名
      lore: lore.map((l: any) => ({
        title: l.title, content: l.content,
        ...(l.category ? { category: l.category } : {}),
        ...(Array.isArray(l.keys) && l.keys.length ? { keys: l.keys } : {}),
        ...(typeof l.depth === "number" ? { depth: l.depth } : {}),
      })),
      // 前置地理骨架（见 explore 分支同一段注释）：派生本从项目标题推，推不出就空着
      ...(derivedChain.length ? { geoChain: derivedChain } : {}),
      derivedAt: new Date().toISOString(),
    };

    const saga = await prisma.gameSaga.create({
      data: {
        projectId,
        title: (body.title || "").trim() || `游戏本 · ${project.name}`,
        sourceSnapshot: JSON.stringify(snapshot),
        // 整库继承：世界书条目 + 结构化表格行，建本那一刻全部变成这张世界卡池。
        // 玩家进游戏先看到"这个世界已经有什么"，而不是一张要他填的空表。
        causality: seedLedgerFromCards(seeded) as any,
      },
    });
    /**
     * 章节入册（2026-12-12 用户反馈「导入后进游戏只有一章空的」）。
     *
     * 原来这里只建一个空的「第一章」，导入的几十章只躺在 sourceSnapshot 里当快照——
     * 玩家进游戏看到一章、点不进去、以为导入失败。现在把项目里**导入来的正文**
     * 按原顺序搬成前史章节（archived，可回看，不挤占进行中的那一章），
     * 再把开局章排在它们之后（active）。
     *
     * 为什么不搬用户自己写的章：那些是小说模式的进行中内容，游戏本从「读过的前史」
     * 往后走才成立；把自己刚写的搬进来会变成"游戏里又写一遍"。
     */
    const importedChapters = await prisma.storyNode
      .findMany({
        where: { projectId, deletedAt: null, source: "imported", type: "chapter", wordCount: { gt: 0 } },
        orderBy: { order: "asc" },
        select: { title: true, content: true },
      })
      .catch(() => [] as Array<{ title: string; content: string | null }>);

    if (importedChapters.length > 0) {
      await prisma.gameSagaChapter.createMany({
        data: importedChapters.map((n, i) => ({
          sagaId: saga.id,
          index: i + 1,
          title: (n.title || `第${i + 1}章`).slice(0, 200),
          outline: (n.content || "").slice(0, 200) || null,
          content: n.content || "",
          // 前史：能回看、能当素材，但不是"正在进行的那一章"
          status: "archived",
        })),
      });
    }
    // 开局章排在导入内容之后；没有导入内容时就是第一章
    await prisma.gameSagaChapter.create({
      data: {
        sagaId: saga.id,
        index: importedChapters.length + 1,
        title: importedChapters.length > 0 ? `第${importedChapters.length + 1}章` : "第一章",
      },
    });

    return NextResponse.json({
      ok: true,
      saga: { ...saga, importedChapterCount: importedChapters.length },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "创建游戏本失败" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const sagas = await prisma.gameSaga.findMany({
      where: projectId ? { projectId } : {},
      orderBy: { updatedAt: "desc" },
      include: {
        chapters: {
          orderBy: { index: "asc" },
          // 列表页要显示"玩到第几章、多少字、几轮"——只取每章最近一局，别把历史会话全拖出来
          include: {
            sessions: {
              orderBy: { createdAt: "desc" },
              take: 1,
              select: { currentRound: true, totalWords: true, updatedAt: true },
            },
          },
        },
      },
    });
    return NextResponse.json({
      ok: true,
      sagas: sagas.map((s) => {
        // 「玩到第几章」＝有进度的章里 index 最大的那个（不是章节总数：第 3 章建了没玩不算）
        const played = s.chapters
          .map((c) => ({ index: c.index, sess: c.sessions[0] }))
          .filter((x) => x.sess && (x.sess.currentRound || 0) > 0)
          .sort((a, b) => b.index - a.index)[0];
        const words = s.chapters.reduce(
          (sum, c) =>
            sum + (c.status === "archived" ? (c.content || "").length : c.sessions[0]?.totalWords || 0),
          0
        );
        return {
          id: s.id,
          title: s.title,
          projectId: s.projectId,
          status: s.status,
          playAsName: s.playAsName,
          rollMode: s.rollMode,
          chapterCount: s.chapters.length,
          activeChapterId: s.chapters.find((c) => c.status === "active")?.id ?? null,
          /** 玩到第几章（没有进度时 null） */
          playedChapterIndex: played?.index ?? null,
          playedRound: played?.sess?.currentRound ?? 0,
          playedWords: words,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        };
      }),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "加载游戏本失败" }, { status: 500 });
  }
}
