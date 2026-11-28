/**
 * 实体回流：小说章节游戏（node 路径）里新出现的人/势力/地点 → 小说资产（待审）。
 *
 * ## 为什么需要这个（2026-11-27）
 *
 * 同一个「游戏模式」有两条路：
 *   · **游戏本（saga）**：新实体 / 新物品 / 传闻 → `SagaWorldCard` + 角色卡，有自己的账本；
 *   · **小说章节游戏（node）**：AI 编出的新人物只活在 `gameState.entities` 里。
 *
 * 后者的后果是「一条链分叉」：玩家在章节游戏里遇见了「裴无咎」，退出这局就查无此人——
 * 小说角色的名录里没有他、世界书里没有他、下一章的游戏里他也不存在。
 * 作者想把他写进正文，得自己重新打一遍名字。
 *
 * ## 口径（三道闸门，宁可少建不可错建）
 *
 * 1. **只建「有名字的东西」**：人物走 `shouldAdmitCard`（挡「店小二」这类岗位泛称），
 *    其余要求 2–16 字且不是泛称。没名字的「一处山谷」不建卡——那不是一个地方，那是一句话。
 * 2. **一律 pending**：`reviewStatus: "pending"`，作者在小说界面的「待确认」里点一下才算数。
 *    AI 随口一句名词不许悄悄变成世界设定。
 * 3. **按类型分流**：人物 → `CharacterCard`（小说侧的角色资产）；地点/势力/功法/生物 →
 *    `LorebookEntry`（世界书）。物品不在这里处理，它有自己的 `ensureItemLorebooks`。
 *
 * 去重靠「同名已存在就跳过」，不靠调用方保证——同一局里同一人反复出现是常态。
 */

import { prisma } from "@/lib/prisma";
import { isGenericName, shouldAdmitCard } from "./character-admission";
import { isNameablePlace } from "./world-places";
import type { GameEntity } from "./types";

/** 实体 type → 世界书 category（只映射 LoreCategory 里确实有的四类，不猜） */
const LORE_TYPE_MAP: Record<string, string> = {
  location: "geography",
  faction: "faction",
  technique: "technique",
  creature: "creature",
};

export interface EntityCardPick {
  name: string;
  /** character=建人物卡；lore=建世界书词条 */
  target: "character" | "lore";
  /** 仅 target==="lore" 时有值 */
  category?: string;
  content: string;
}

/**
 * 哪些实体值得回流（纯判据，单测锁死）。
 * 顺序保持输入顺序：先出现的先建，后面的重复名字自然被去重掉。
 */
export function pickEntitiesForCards(entities: GameEntity[]): EntityCardPick[] {
  const out: EntityCardPick[] = [];
  const seen = new Set<string>();
  for (const e of entities || []) {
    const name = (e?.name || "").trim();
    if (!name) continue;
    // 长度闸门：12 字以上基本是"一句话被当成了名字"（中文人名 2–4 字，
    // 宗门/功法名也很少超过 10 字）。与 world-places 的地名上限同口径。
    if (name.length < 2 || name.length > 12) continue;
    const key = name;
    if (seen.has(key)) continue;

    const desc = (e?.description || "").trim();

    if (e.type === "character") {
      if (!shouldAdmitCard(name)) continue;
      seen.add(key);
      out.push({ name, target: "character", content: desc });
      continue;
    }

    const category = LORE_TYPE_MAP[e.type];
    if (!category) continue; // item 走 ensureItemLorebooks；other 太模糊，不建
    if (isGenericName(name)) continue;
    // 地名另有闸门：「一处山谷」「那片林子」是一个句子，不是一个地点
    if (e.type === "location" && !isNameablePlace(name)) continue;

    seen.add(key);
    out.push({ name, target: "lore", category, content: desc });
  }
  return out;
}

/**
 * 落库：已存在的同名资产跳过，其余一律 pending。
 * 返回实际新建的条数与名字，供日志/测试观察（失败不影响本轮游戏）。
 */
export async function ensureEntityCards(
  projectId: string,
  entities: GameEntity[],
): Promise<{ created: number; names: string[] }> {
  const picks = pickEntitiesForCards(entities);
  if (picks.length === 0) return { created: 0, names: [] };

  const [chars, lore] = await Promise.all([
    prisma.characterCard.findMany({
      where: { projectId, name: { in: picks.filter((p) => p.target === "character").map((p) => p.name) } },
      select: { name: true },
    }),
    prisma.lorebookEntry.findMany({
      where: {
        projectId,
        title: { in: picks.filter((p) => p.target === "lore").map((p) => p.name) },
      },
      select: { title: true, category: true },
    }),
  ]);
  const hasChar = new Set(chars.map((c) => c.name));
  const hasLore = new Set(lore.map((l) => `${l.category}|${l.title}`));

  const names: string[] = [];
  for (const p of picks) {
    if (p.target === "character") {
      if (hasChar.has(p.name)) continue;
      await prisma.characterCard.create({
        data: {
          projectId,
          name: p.name,
          role: "supporting",
          background: p.content.slice(0, 400),
          reviewStatus: "pending",
        },
      });
      hasChar.add(p.name);
      names.push(p.name);
    } else {
      const k = `${p.category}|${p.name}`;
      if (hasLore.has(k)) continue;
      await prisma.lorebookEntry.create({
        data: {
          projectId,
          title: p.name,
          category: p.category!,
          keys: [p.name],
          content: p.content ? p.content.slice(0, 300) : `[游戏内出现] ${p.name}`,
          insertionOrder: 60,
          depth: 3, // 触发式：正文提到才注入，与小说正文 recall 同口径
          enabled: true,
          relatedEntryIds: [],
          reviewStatus: "pending",
        },
      });
      hasLore.add(k);
      names.push(p.name);
    }
  }
  return { created: names.length, names };
}
