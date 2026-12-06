/**
 * 服务端场景加载 —— 意图盘接口与行动判定共用同一份"处境"
 *
 * 为什么要共用：界面说"能送"，后端判定说"你身上没有"，是最伤信任的一类矛盾。
 * 两条链路只要各算一次，就一定会漂。这里只留一个入口。
 *
 * 失败策略：任何异常都返回一个"判不出"的空场景（basis="none"），
 * 上层据此放行——判定层不能成为新的故障点。
 */

import { prisma } from "@/lib/prisma";
import { buildScene, isGenericName, namesOf, type SceneBundle, type SceneThread } from "@/core/game/scene";
import { buildSagaMap, type SagaMap } from "@/core/game/saga-map";
import { causalityOnly, parseExtensions } from "@/core/game/session-extensions";
import { mergeSeeds } from "@/core/game/causality-ledger";
import type { NarrativeMode } from "@/core/game/jev";
/**
 * 书名 / 卷名不是地方——判据的正本在 core/game/place-ledger（所有地名写入都要过那道闸），
 * 这里只是转出来给本文件用。
 */
import { BOOKISH_PLACE_NAME as BOOKISH_NAME } from "@/core/game/place-ledger";

export interface LoadedScene {
  /**
   * 这一局认得的全部地名（世界书地理 + 走过的 + 玩家说过的）。
   *
   * 单独给出来是为了「去某地」那道闸：`scene.reachable` 只算「此刻附近」，
   * 于是站在临江渡说「连夜去虞城」会被判成「一天之内到不了虞城」而 409 ——
   * 三十里路、明明知道那个地方，却被拦住（2026-11-30 真跑连续两轮撞上）。
   * 用户判据：「远近只决定该写多长，远近从不拒绝」。
   */
  knownPlaces: string[];
  scene: SceneBundle;
  map: SagaMap;
  mode: NarrativeMode;
  playerName: string | null;
}

/** 已知地点可能是 string[] / {name}[] / { 名字: ... } 映射，三种都吃 */
export function placeNames(raw: unknown): string[] {
  if (Array.isArray(raw)) return namesOf(raw);
  if (raw && typeof raw === "object") return Object.keys(raw as Record<string, unknown>);
  return [];
}

const EMPTY: LoadedScene = {
  knownPlaces: [],
  scene: { present: [], knownElsewhere: [], items: [], places: [], threads: [], basis: "none" },
  map: {
    cols: 1,
    rows: 1,
    cells: [null],
    unplaced: [],
    relations: [],
    stats: { places: 0, people: 0, placed: 0, unplaced: 0 },
  },
  mode: "first",
  playerName: null,
};

export async function loadScene(sessionId: string, opts: { focus?: string } = {}): Promise<LoadedScene> {
  /**
   * 浏览焦点（2026-11-28）：`undefined` = 没指定（地图自己落在当前所在那一层）；
   * `""` = 玩家明确要看最外面那一层。两者不能合成一个值——合了就没法"点世界名回外层"。
   */
  const focus = typeof opts.focus === "string" ? opts.focus.trim() : undefined;
  if (!sessionId) return EMPTY;
  try {
    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        projectId: true,
        extensions: true,
        saga: {
          select: {
            projectId: true,
            narrativeMode: true,
            playAsName: true,
            gameTime: true,
            knownLocations: true,
            characterSheets: true,
            // 玩家在「伏」里手记的因写在游戏本总账，不在本章 extensions。
            causality: true,
            sourceSnapshot: true,
            relations: true,
          },
        },
      },
    });
    if (!session) return EMPTY;

    // 最近八轮：人名未必每轮重提（回看一手），地点更是常常连续几轮不提（回溯取最后一次）
    const states = await prisma.gameState.findMany({
      where: { sessionId },
      orderBy: { round: "desc" },
      take: 8,
      select: { narrative: true, entities: true, items: true, playerAction: true },
    });
    const latest = states[0];
    const prev = states[1];

    const saga = session.saga;
    const ext = parseExtensions(session.extensions);
    /**
     * 前传快照只解析**一次**（2026-11-28 自查）。
     *
     * 派生本的快照里装着全部章节正文（几 MB）。这里原来有三处各自 `JSON.parse`
     * ——地名库一次、人名一次、世界名一次——同一份大字符串一局解析三遍。
     * 这里只留一个入口，任何新加的字段都从 `snap` 上取。
     */
    let snap: any = null;
    try {
      snap = saga?.sourceSnapshot ? JSON.parse(saga.sourceSnapshot) : null;
    } catch {
      snap = null; // 坏快照当空，不影响其它数据
    }

    // 人名库 / 地名库：模型不肯吐 NE| 时，这是唯一可靠的来源。
    // 人物卡与世界书（category=geography）都是玩家自己写下的世界，用它们不叫"编"。
    const projectId = session.projectId || saga?.projectId || null;
    let cardNames: string[] = [];
    let lorePlaces: string[] = [];
    /**
     * 地方的分量（2026-11-28）：地图只画"有分量"的地方，判据要用到「这条世界书写了多少字」。
     * 标题一样、正文空着的条目＝玩家只起了个名，不该占地图一格（"小医馆、小家不统计"）。
     * 正文本身也留着：嵌套地图靠它判归属（"临江渡在天临城北门外"→ 渡口挂在城下）。
     */
    const placeMeta: Record<string, { loreChars: number; content?: string }> = {};
    if (projectId) {
      try {
        const [cards, lore] = await Promise.all([
          prisma.characterCard.findMany({ where: { projectId }, select: { name: true }, take: 40 }),
          prisma.lorebookEntry.findMany({
            where: { projectId, category: "geography" },
            select: { title: true, content: true },
            take: 60,
          }),
        ]);
        cardNames = namesOf(cards);
        lorePlaces = namesOf(lore.map((l) => ({ name: l.title }))).filter((t) => !BOOKISH_NAME.test(t));
        for (const l of lore) {
          const t = String(l.title || "").trim();
          if (!t) continue;
          placeMeta[t] = {
            loreChars: String(l.content || "").length,
            // 截 300 字够判"提到了哪个更大的地方"，再多是浪费内存
            content: String(l.content || "").slice(0, 300),
          };
        }
      } catch {
        // 查不到就当没有——不能因为素材缺失让整局点不动
      }
    }
    // 派生本的地方常写在前传快照里（没有 projectId 也一样要用）
    try {
      for (const l of Array.isArray(snap?.lore) ? snap.lore : []) {
        const t = String(l?.title || "").trim();
        if (!t) continue;
        const chars = String(l?.content || "").length;
        placeMeta[t] = {
          loreChars: Math.max(chars, placeMeta[t]?.loreChars ?? 0),
          content: placeMeta[t]?.content || String(l?.content || "").slice(0, 300),
        };
        if (String(l?.category || "") === "geography" && !BOOKISH_NAME.test(t) && !lorePlaces.includes(t)) lorePlaces.push(t);
      }
    } catch {
      // 快照坏了就算了，不影响其它数据
    }

    const sheetNames =
      saga?.characterSheets && typeof saga.characterSheets === "object"
        ? Object.keys(saga.characterSheets as Record<string, unknown>)
        : [];
    const snapNames: string[] = namesOf(snap?.characters);

    // 只把未了因果放进「可追的事」。自由目标在下方「想去的方向」单独管理，
    // 两处都出一张牌会重复占位置，而且目标的完成/删除只能在目标区操作。
    // 必须与提示词同口径合并 saga 总账和本章种子，否则手记的因在「自」里没有追查牌。
    const threads: SceneThread[] = mergeSeeds(causalityOnly(saga?.causality), ext.causality)
      .filter((s) => !s.triggered)
      .map((s) => ({ text: s.description || s.subject, subject: s.subject, risk: true }));

    /**
     * 书名 / 卷名不是地方（2026-11-28 真机）：世界书里写着「九域三十六州地理」，
     * 它被引擎当成地点写进了 extensions.places，于是地图第一格成了"一本书"，
     * 在场四个人全挤在书里。以这些字结尾的一律不当地点。
     */
    const BOOKISH = BOOKISH_NAME;

    // 玩家点地图格子 / 随口说过的地方，都记在 extensions.places 里。
    // 合并进地名库，下一轮地图就会长出这个格子（G6「你说出的地方会留下来」）。
    const knownPlaces = Array.from(new Set([
      ...placeNames(saga?.knownLocations),
      ...lorePlaces,
      ...(ext.places?.known || []),
    ])).filter((t) => t && !BOOKISH.test(t));

    // 地点唯一化：**结构化位置优先**。否则玩家点格子真的去了鬼市，
    // 地图却按正文回溯还画在东市，左栏和右栏会当着玩家的面打架。
    // 没有结构化位置时，才退回「从最近八轮正文/行动里回溯」这条老路。
    let placeHint = (ext.places?.current || "").trim();
    if (placeHint && BOOKISH.test(placeHint)) placeHint = "";
    for (const st of placeHint ? [] : states) {
      const act = st.playerAction || "";
      const actHit = knownPlaces.find((p) => p && act.includes(p));
      if (actHit) {
        placeHint = actHit;
        break;
      }
      const nar = st.narrative || "";
      const narHit = knownPlaces.find((p) => p && nar.includes(p));
      if (narHit) {
        placeHint = narHit;
        break;
      }
    }

    const scene = buildScene({
      narrative: latest?.narrative || "",
      prevNarrative: prev?.narrative || "",
      actionText: latest?.playerAction || "",
      entities: latest?.entities,
      items: latest?.items,
      characterNames: [...sheetNames, ...snapNames, ...cardNames],
      knownPlaces,
      placeHint: placeHint || undefined,
      threads,
      time: saga?.gameTime || undefined,
      playerName: saga?.playAsName || "",
    });

    // ── 地图：位置来自人物档案（status.location），关系来自 saga.relations ──
    // 两个兜底，都能说出依据，不是猜：
    //   · 正文里在场的人 → 就在"当前地点"（他这一场戏就在这儿）；
    //   · 档案里没记位置、正文里也没出现 → 行踪不明，不硬塞。
    const sheets =
      saga?.characterSheets && typeof saga.characterSheets === "object"
        ? (saga.characterSheets as Record<string, { status?: { location?: string } }>)
        : {};
    const relations =
      saga?.relations && typeof saga.relations === "object"
        ? (saga.relations as Record<string, { level?: number; reason?: string }>)
        : {};

    const presentSet = new Set(scene.present);
    const here = scene.place || "";

    const peopleFromSheets = Object.entries(sheets)
      .filter(([name]) => !isGenericName(name))
      .map(([name, sheet]) => {
        const recorded = typeof sheet?.status?.location === "string" ? sheet.status.location.trim() : "";
        return {
          name,
          place: recorded || (presentSet.has(name) ? here : ""),
          level: typeof relations[name]?.level === "number" ? relations[name].level : undefined,
        };
      });
    const sheetNameSet = new Set(peopleFromSheets.map((p) => p.name));
    const peopleFromCards = cardNames
      .filter((n) => !sheetNameSet.has(n) && !isGenericName(n))
      .map((name) => ({ name, place: presentSet.has(name) ? here : "" }));

    const map = buildSagaMap({
      places: scene.places.map((p) => p.name), // 已去重、保持世界书原序
      currentPlace: scene.place,
      playerName: saga?.playAsName || "",
      people: [...peopleFromSheets, ...peopleFromCards],
      relations,
      /* 传了就按"分量"过滤：只写过一行、又没人待、又不是当前所在的地方不上图。
         被挡下的进 map.unshown，面板底下列一行备查，不静默消失。 */
      placeMeta,
      // 嵌套（2026-11-28）：显式归属 → 字面包含 → 世界书正文里提到，三层证据都在 buildSagaMap 里
      placeParents: ext.places?.parents || null,
      focus: focus,
      // 面包屑最外面那层：世界的名字（书名），让人能从"天临城"一路点到"这本书"
      worldName: String(snap?.bookName || "").trim(),
      maxCols: 2,
      /* 一层里的地方可能超过六处（一座城里十几家店很正常）；
         嵌套视图靠滚动，不再靠"只画六格" */
      maxCells: 12,
    });

    return {
      knownPlaces,
      scene,
      map,
      mode: ((saga?.narrativeMode || "first") as NarrativeMode) || "first",
      playerName: saga?.playAsName || null,
    };
  } catch {
    return EMPTY;
  }
}
