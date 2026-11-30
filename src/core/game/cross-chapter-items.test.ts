import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keepInheritableItems } from "./game-engine";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 跨章背包继承（2026-11-27）。
 *
 * 真机：第一章反复写"归字铜牌"，第二章开局身上空空、关系也清零。
 * `inheritCrossChapterMemory` 只搬"属于人和关系"的东西（经历/约定/传闻/传音），
 * 物品存在 `GameState.items`，是另一张表，所以必须单独搬一次。
 */
describe("keepInheritableItems：哪些东西能带进下一章", () => {
  it("正常物品原样保留", () => {
    const raw = [
      { name: "归字铜牌", quantity: 1, category: "quest", owner: "主角" },
      { name: "铜钱", quantity: 30, category: "currency", owner: "主角" },
    ];
    expect(keepInheritableItems(raw)).toHaveLength(2);
  });

  it("没名字 / 空名 / 数量归零的不带（脏存档会让新章背包出现空白行）", () => {
    const raw = [
      { name: "", quantity: 1 },
      { name: "   ", quantity: 2 },
      { quantity: 3 },
      { name: "伤药", quantity: 0 },
      { name: "火折", quantity: -1 },
      { name: "断刀", quantity: 1 },
    ];
    expect(keepInheritableItems(raw).map((i: { name: string }) => i.name)).toEqual(["断刀"]);
  });

  it("旧数据没有 quantity 视为 1（不能因为缺字段就把东西丢了）", () => {
    expect(keepInheritableItems([{ name: "旧铜壶" }])).toHaveLength(1);
  });

  it("非数组一律当空", () => {
    expect(keepInheritableItems(null)).toEqual([]);
    expect(keepInheritableItems("[]")).toEqual([]);
    expect(keepInheritableItems({})).toEqual([]);
  });
});

describe("接线：背包在开局提示词里、也在开局存档里", () => {
  const engine = read("src/core/game/game-engine.ts");

  it("继承的物品先在 ctx 组装前查出来（否则开场那一轮模型不知道身上有什么）", () => {
    const inheritAt = engine.indexOf("const inheritedItems = isSaga");
    const ctxAt = engine.indexOf("const ctx = {");
    expect(inheritAt).toBeGreaterThan(0);
    expect(ctxAt).toBeGreaterThan(inheritAt);
  });

  it("ctx.items 用继承结果，不再是空数组", () => {
    expect(engine).toContain("items: inheritedItems.map((it) => ({");
    expect(engine).not.toContain("items: [] as any[],");
  });

  it("开局存档先放上一章留存的，再并入本轮 gain（同名同归属取本轮的）", () => {
    expect(engine).toContain('initialItems.push({ ...it, source: "上一章留存", acquiredRound: 0 });');
    expect(engine).toContain("if (dup >= 0) initialItems[dup] = row;");
  });

  it("只从已归档的上一章拿，且取最后一轮（用掉的已经不在 items 里）", () => {
    expect(engine).toContain('where: { sagaId, id: { not: currentChapterId }, status: "archived" },');
    expect(engine).toContain('orderBy: { round: "desc" },');
  });
});
