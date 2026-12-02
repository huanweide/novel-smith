/**
 * GET /api/game/map?sessionId=xxx
 *
 * 全屏嵌套地图的数据源（2026-12-02）——**一次请求换回整棵树**：
 * 前端切层不再逐层请求（旧 scene 接口每次 focus 都要一趟），本地随点随渲染。
 *
 * 数据从 loadScene 来（与意图盘/判定层同一入口，口径必须一致）：
 *   · 地名库 = 世界书 geography + knownLocations + places.known（已去重、已滤书名）
 *   · 分量与正文 = placeMeta（世界书 content 前 300 字）
 *   · 当前所在 = 结构化位置优先，回溯只作兜底
 *   · 世界名 = 前传快照 bookName（面包屑最外层）
 *
 * 树由 buildPlaceTree 建（纯函数、零模型）——新地名不管从世界书、正文还是
 * 玩家嘴里来，只要进了地名库就自动归位：字面包含 → 融进子集；包含已知地名 →
 * 成为父集；都攀不上 → 自己立一个根。这就是「新出现的东西智能识别进入」。
 *
 * 地图不画人（2026-11-29 口径）：一张图不该同时当户口册。
 */
import { NextRequest, NextResponse } from "next/server";
import { classifyError } from "@/lib/api-error";
import { loadScene } from "@/lib/game-scene";
import { prisma } from "@/lib/prisma";
import { parseExtensions } from "@/core/game/session-extensions";
import { buildPlaceTree, type PlaceTree } from "@/core/game/place-tree";
import { tierOf, TIER_LABEL } from "@/core/game/place-grammar";
import { isNameablePlace } from "@/core/game/world-places";
import { placeImageEnabled } from "@/core/game/avatar-service";

export interface MapNodeDto {
  name: string;
  /** 0 界 / 1 域 / 2 州 / 3 城 / 4 处 / 5 微 */
  tier: number;
  tierLabel: string;
  parent: string;
  depth: number;
  children: string[];
  /** 世界书正文摘一句（前 80 字），空＝玩家只提过名字 */
  note: string;
  /** 此刻的样子（正文演算写入，比世界书新） */
  brief: string;
  /** 世界书这条写了多少字（有分量与否的参考） */
  loreChars: number;
  /** 地点图版本（0 = 还没画过，前端回退字形占位） */
  avatarVersion: number;
  /** 玩家去过的次数（走动留下的痕迹，块上可标「熟路」） */
  visits: number;
}

/**
 * 地点尾字白名单（map route 局部清洗用）：
 * 末字是「地方词」才信它是地名——中文地名几乎都有这类尾字（城/州/山/门…）。
 * 判不出的不上图（宁可少画，不画句子）。与 place-grammar.tierOf 互补：
 * 那边判「第几层」，这边判「像不像地名」。
 */
const PLACE_NAME_TAIL = /(界|域|洲|郡|城|镇|村|关|堡|寨|门|厅|殿|阁|楼|塔|桥|井|庙|寺|观|窟|洞|谷|林|园|台|崖|涧|坡|渡|坊|巷|街|市|店|铺|馆|斋|居|山|河|湖|海|原|荒|漠|疆|境|区|墓|墙|碑|库|房|堂|院|狱|渊|坑|穴|棚|屋|舍|栈|驿|墟|滩|岛|峰|岭|川|泉|泽|港|湾|矿|场|厂|营|哨|站|座|地|处|所)$/;

export async function GET(req: NextRequest) {
  try {
    const sessionId = req.nextUrl.searchParams.get("sessionId");
    if (!sessionId) {
      return NextResponse.json({ ok: false, error: "缺少 sessionId" }, { status: 400 });
    }

    // 复用 scene 的全部查询与回溯——两个地图入口各算一遍就一定会漂
    const { knownPlaces, scene } = await loadScene(sessionId);
    const session = await prismaSession(sessionId);

    const ext = parseExtensions(session?.extensions);
    const { meta: placeMeta, peopleNames } = await placeMetaOf(sessionId);

    // 地名清洗（展示层自己的闸，不碰引擎词表）：
    //   · 「地理据点 · 长安废墟」剥前缀 → 与正文里的「长安废墟」合流成一个节点；
    //   · 「冥界 下界基岩之下」空格取首段 → 前半是地名、后半是描述，合流进「冥界」；
    //   · 句子碎片拒收：世界书 content 拆条出来的「藏着另一个世界。永远黑暗」
    //    这类东西——句中带标点直接拒；没标点但不像地名（无地点尾字）也拒。
    //   · 人名不当地点（「殷笑」进了地名库的脏数据，地图不画人）。
    const cleaned = new Set<string>();
    for (const raw of knownPlaces) {
      const stripped = raw.replace(/^(?:地理据点|据点)\s*[·:：]?\s*/u, "").trim();
      const name = (stripped.split(/\s+/)[0] || "").trim();
      if (!name || !isNameablePlace(name)) continue;
      if (peopleNames.has(name)) continue;
      // 当前所在不挑尾字：「出生点」这种引擎起的实用名没有地点尾字，但它就是脚下
      if (name === scene.place) {
        cleaned.add(name);
        continue;
      }
      if (/[。！？!?，,]/.test(name)) continue;
      if (!PLACE_NAME_TAIL.test(name)) continue;
      cleaned.add(name);
    }

    const tree: PlaceTree = buildPlaceTree([...cleaned], ext.places?.parents || null, loreTextOf(placeMeta));

    const nodes: Record<string, MapNodeDto> = {};
    for (const name of Object.keys(tree.nodes)) {
      const n = tree.nodes[name];
      const meta = placeMeta[name];
      nodes[name] = {
        name,
        tier: n.tier,
        tierLabel: TIER_LABEL[n.tier],
        parent: n.parent,
        depth: n.depth,
        children: n.children,
        note: (meta?.content || "").slice(0, 80),
        brief: ext.places?.states?.[name]?.brief || "",
        loreChars: meta?.loreChars ?? 0,
        avatarVersion: Number(ext.places?.avatars?.[name] || 0),
        visits: Number(ext.places?.visits?.[name] || 0),
      };
    }

    return NextResponse.json({
      ok: true,
      world: await worldNameOf(sessionId),
      current: scene.place || "",
      address: scene.place ? tree.nodes[scene.place] ? breadcrumbJoin(tree, scene.place) : scene.place : "",
      // 设置里的「地图地点生图」开关：关掉＝前端收起画图按钮（与 POST 的 409 同一把闸）
      imageOn: await placeImageEnabled(),
      nodes,
      roots: tree.roots,
    });
  } catch (err) {
    const { error, status } = classifyError(err);
    return NextResponse.json({ ok: false, error }, { status });
  }
}

// ── 下面是三个小取数助手：只取需要的那一列，不拖整包 ─────────────────────────

async function prismaSession(sessionId: string) {
  return prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: { extensions: true },
  });
}

/**
 * 世界书分量与正文 + 人物名单：与 loadScene 同一套来源（lorebook geography +
 * 前传快照 lore + 人物卡名）。单独再查一遍而不是从 loadScene 带出来：
 * loadScene 的 placeMeta 是内部变量，为它改返回值签名会牵动意图盘与判定层
 * 两个调用方——这里多一次轻查询，换两个入口互不牵连（同一批表，结果一致）。
 */
async function placeMetaOf(sessionId: string): Promise<{
  meta: Record<string, { loreChars: number; content?: string }>;
  peopleNames: Set<string>;
}> {
  const meta: Record<string, { loreChars: number; content?: string }> = {};
  const peopleNames = new Set<string>();
  try {
    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: { projectId: true, saga: { select: { projectId: true, sourceSnapshot: true, characterSheets: true } } },
    });
    const projectId = session?.projectId || session?.saga?.projectId || null;
    // 人物名单：地图不画人——人名混进地名库的脏数据在这里挡掉
    const sheets =
      session?.saga?.characterSheets && typeof session.saga.characterSheets === "object"
        ? Object.keys(session.saga.characterSheets as Record<string, unknown>)
        : [];
    for (const n of sheets) if (n && n.trim()) peopleNames.add(n.trim());
    if (projectId) {
      const [lore, cards] = await Promise.all([
        prisma.lorebookEntry.findMany({
          where: { projectId, category: "geography" },
          select: { title: true, content: true },
          take: 60,
        }),
        prisma.characterCard.findMany({ where: { projectId }, select: { name: true }, take: 40 }),
      ]);
      for (const c of cards) {
        const n = String(c.name || "").trim();
        if (n) peopleNames.add(n);
      }
      for (const l of lore) {
        const t = String(l.title || "").trim();
        if (!t) continue;
        meta[t] = {
          loreChars: String(l.content || "").length,
          content: String(l.content || "").slice(0, 300),
        };
      }
    }
    let snap: any = null;
    try {
      snap = session?.saga?.sourceSnapshot ? JSON.parse(session.saga.sourceSnapshot) : null;
    } catch {
      snap = null;
    }
    for (const l of Array.isArray(snap?.lore) ? snap.lore : []) {
      const t = String(l?.title || "").trim();
      if (!t) continue;
      const chars = String(l?.content || "").length;
      meta[t] = {
        loreChars: Math.max(chars, meta[t]?.loreChars ?? 0),
        content: meta[t]?.content || String(l?.content || "").slice(0, 300),
      };
    }
  } catch {
    /* 查不到就当没有——素材缺失不能让地图打不开 */
  }
  return { meta, peopleNames };
}

function loreTextOf(meta: Record<string, { loreChars: number; content?: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, m] of Object.entries(meta)) {
    if (typeof m?.content === "string" && m.content) out[name] = m.content;
  }
  return out;
}

async function worldNameOf(sessionId: string): Promise<string> {
  try {
    const session = await prisma.gameSession.findUnique({
      where: { id: sessionId },
      select: { saga: { select: { sourceSnapshot: true } } },
    });
    let snap: any = null;
    try {
      snap = session?.saga?.sourceSnapshot ? JSON.parse(session.saga.sourceSnapshot) : null;
    } catch {
      snap = null;
    }
    return String(snap?.bookName || "").trim().slice(0, 40);
  } catch {
    return "";
  }
}

function breadcrumbJoin(tree: PlaceTree, name: string): string {
  const out: string[] = [];
  let cursor = name;
  const guard = new Set<string>();
  while (cursor && tree.nodes[cursor] && !guard.has(cursor)) {
    guard.add(cursor);
    out.unshift(cursor);
    cursor = tree.nodes[cursor].parent;
  }
  return out.join(" › ");
}
