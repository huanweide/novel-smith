/**
 * 世界素材的读通道（服务端）
 *
 * 「素材」＝作者已经写好的世界书条目 + 结构化表格行。它们是游戏本世界卡的原料。
 *
 * 为什么要收成一个入口（2026-11-28）：
 *   建本时要用它继承，引擎兜底要用它现场构造，面板上「再导一次」还要用它。
 *   三处各写一份查询，迟早漂成三种口径——比如建本带 category、引擎不带，
 *   于是同一条设定在界面上是"地理"、在提示词里是"自定义"。
 */

import { prisma } from "@/lib/prisma";
import { getApprovedLore } from "@/lib/approved-cards";
import type { MaterialBundle, MaterialTable } from "@/core/game/materials";

/** 表格的哪些类值得变成世界卡（属性表/时间线表是填表引擎的算草纸，不是世界） */
export const MATERIAL_TABLE_CATEGORIES = ["person", "place", "item", "faction", "creature"];

/** 继承上限：世界书 400 条、表格 30 张（够一本长篇用，又不会把一局拖成分钟级） */
export const MATERIAL_LORE_TAKE = 400;
export const MATERIAL_TABLE_TAKE = 30;

/**
 * 从小说项目读整库素材。
 *
 * 只读 approved + enabled：待审卡和禁用条目不该进游戏本——那等于绕过作者自己的闸门。
 */
export async function loadProjectMaterials(projectId: string): Promise<MaterialBundle> {
  if (!projectId) return { lore: [], tables: [] };
  const [lore, tables] = await Promise.all([
    getApprovedLore(prisma, projectId, {
      take: MATERIAL_LORE_TAKE,
      // insertionOrder 语义是"越大越靠前"，与小说侧取用一致
      orderBy: [{ insertionOrder: "desc" }, { title: "asc" }],
      select: { title: true, content: true, category: true, keys: true, depth: true, insertionOrder: true },
    }),
    prisma.loreTable.findMany({
      where: { projectId, category: { in: MATERIAL_TABLE_CATEGORIES } },
      take: MATERIAL_TABLE_TAKE,
      select: { name: true, key: true, category: true, columns: true, rows: true },
    }),
  ]);
  return {
    lore: lore as unknown as MaterialBundle["lore"],
    tables: tables as unknown as MaterialTable[],
  };
}

/**
 * 从游戏本自带的 `sourceSnapshot` 读素材。
 *
 * 从零新建 / 探讨模式建的本没有 projectId，素材只在快照里。
 * 快照的 lore 是建本那一刻冻结的——这正是我们要的：游戏本是独立创作空间，
 * 小说项目后来改了，不该隔着屏幕把玩家正在玩的世界改掉。
 */
export function snapshotMaterials(snapshot: unknown): MaterialBundle {
  const snap = snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>) : {};
  const lore = Array.isArray(snap.lore) ? (snap.lore as MaterialBundle["lore"]) : [];
  const tables = Array.isArray(snap.tables) ? (snap.tables as MaterialTable[]) : [];
  return { lore, tables };
}

/**
 * 项目优先、快照兜底——建本时的统一取法。
 * 派生本用项目现值（那一刻的最新状态），独立本用快照。
 */
export async function materialsForSaga(source: {
  projectId?: string | null;
  snapshot?: unknown;
}): Promise<MaterialBundle> {
  if (source.projectId) {
    const fromProject = await loadProjectMaterials(source.projectId);
    if ((fromProject.lore?.length || 0) > 0 || (fromProject.tables?.length || 0) > 0) return fromProject;
  }
  return snapshotMaterials(source.snapshot);
}
