import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pickEntitiesForCards } from "./entity-cards";
import type { GameEntity } from "./types";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const ent = (name: string, type: string, description = ""): GameEntity => ({
  name,
  type,
  description,
});

/**
 * 实体回流（2026-11-27）：小说章节游戏里新出现的人/势力/地点 → 小说资产（待审）。
 *
 * 此前 AI 编出的新人物只活在 gameState.entities，退出这局就查无此人——
 * 游戏本（saga）有 SagaWorldCard 账本，node 路径没有，同一条链在这里分叉。
 */
describe("实体回流 · 拣选判据", () => {
  it("人物有名有姓才建卡，岗位泛称不建", () => {
    const picks = pickEntitiesForCards([
      ent("裴无咎", "character", "镇武司缉捕"),
      ent("店小二", "character"),
      ent("老者", "character"),
    ]);
    expect(picks.map((p) => p.name)).toEqual(["裴无咎"]);
    expect(picks[0].target).toBe("character");
  });

  it("地点/势力/功法/生物进世界书，分类按实体类型确定映射", () => {
    const picks = pickEntitiesForCards([
      ent("临江渡", "location"),
      ent("归墟社", "faction"),
      ent("太玄经", "technique"),
      ent("青鳞蛟", "creature"),
    ]);
    expect(picks.map((p) => `${p.target}:${p.category}:${p.name}`)).toEqual([
      "lore:geography:临江渡",
      "lore:faction:归墟社",
      "lore:technique:太玄经",
      "lore:creature:青鳞蛟",
    ]);
  });

  it("泛称地名不建卡，「一处山谷」不是一个地方", () => {
    const picks = pickEntitiesForCards([
      ent("一处山谷", "location"),
      ent("某地", "location"),
      ent("那片林子", "location"),
      ent("断魂涧", "location"),
    ]);
    expect(picks.map((p) => p.name)).toEqual(["断魂涧"]);
  });

  it("物品不在这里处理（已有 ensureItemLorebooks），other 太模糊也不建", () => {
    const picks = pickEntitiesForCards([
      ent("照夜刀", "item"),
      ent("那件事", "other"),
    ]);
    expect(picks).toEqual([]);
  });

  it("同名只建一次，先出现的先建", () => {
    const picks = pickEntitiesForCards([
      ent("裴无咎", "character", "第一次出现"),
      ent("裴无咎", "character", "第二次出现"),
    ]);
    expect(picks).toHaveLength(1);
    expect(picks[0].content).toBe("第一次出现");
  });

  it("超长名字不建（多半是一句话被当成名字）", () => {
    const picks = pickEntitiesForCards([ent("那个穿黑衣拿刀站在门口的年轻人", "character")]);
    expect(picks).toEqual([]);
  });

  it("接线：node 路径落库时调它，且一律 pending、失败不阻断本轮", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("if (!session.sagaId && newEntities.length > 0)");
    expect(engine).toContain("await ensureEntityCards(session.projectId, newEntities as GameEntity[])");
    // 游戏本有自己的账本，不许双写
    expect(engine).not.toContain("ensureEntityCards(session.projectId, newEntities);\n  }\n  if (session.sagaId)");

    const mod = read("src/core/game/entity-cards.ts");
    expect(mod).toContain('reviewStatus: "pending"');
    expect(mod).toContain("shouldAdmitCard(name)");
    expect(mod).toContain("isGenericName(name)");
    // 世界书词条必须是触发式（depth 3），不许默认常驻霸占上下文
    expect(mod).toContain("depth: 3");
  });
});

describe("实体回流 · 落库去重", () => {
  it("同名已存在的资产不重复建（查重建表而非逐条查库）", () => {
    const mod = read("src/core/game/entity-cards.ts");
    // 人物按 name 一次查全、世界书按 title 一次查全——循环内不查库
    expect(mod).toContain("prisma.characterCard.findMany");
    expect(mod).toContain("prisma.lorebookEntry.findMany");
    expect(mod).toContain("hasChar.has(p.name)");
    expect(mod).toContain("hasLore.has(k)");
  });
});
