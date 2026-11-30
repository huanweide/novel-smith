import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LEFT_TABS, entityTypeLabel, isSceneEntity } from "./constants";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/**
 * 章节游戏页左栏（2026-11-29 清理）。
 *
 * 这一页长期有两个静默故障，症状一样：列表永远空、标签永远是兜底值。
 * 根因不是样式也不是数据没写，而是**判据用了中文，数据是英文**：
 * 实体入库前 type 已被转成 character/location/faction/…，
 * 页面却按「角色」「势力」过滤 —— 一个都匹配不上。
 * 所以这些断言钉的是「判据必须中英都认」，不是某一版文案。
 */
describe("章节游戏页左栏", () => {
  it("只剩情节与角色两栏，势力已归世界卡板块", () => {
    expect(LEFT_TABS.map((t) => t.key)).toEqual(["plot", "characters"]);
    // 先摊成 string[] 再比：直接比字面量会被 TS 判为"无交集"（TS2367）而挡下构建
    const labels: string[] = LEFT_TABS.map((t) => t.label);
    expect(labels).not.toContain("势力");
  });

  it("页面不再有势力渲染块，也不再按中文 type 过滤", () => {
    const page = read("src/app/workspace/[projectId]/game/[nodeId]/page.tsx");
    expect(page).not.toContain('leftTab === "factions"');
    expect(page).not.toContain("涉及势力");
    // 旧判据：e.type === "角色" —— 实体入库是英文，这一句让整栏恒空
    expect(page).not.toContain('e.type === "角色"');
    expect(page).toContain('e.type === "character"');
  });

  it("实体类型标签中英都认（模型写中文、引擎存英文）", () => {
    expect(entityTypeLabel("character")).toBe("角色");
    expect(entityTypeLabel("角色")).toBe("角色");
    expect(entityTypeLabel("faction")).toBe("势力");
    expect(entityTypeLabel("势力")).toBe("势力");
    expect(entityTypeLabel("location")).toBe("地点");
    expect(entityTypeLabel("technique")).toBe("功法");
    // 认不出来的才退成「实体」，不能把有类型的也吞成兜底
    expect(entityTypeLabel("")).toBe("实体");
    expect(entityTypeLabel("something-new")).toBe("实体");
  });

  it("行动目标候选中英都认，抽象设定不算", () => {
    expect(isSceneEntity("character")).toBe(true);
    expect(isSceneEntity("角色")).toBe(true);
    expect(isSceneEntity("faction")).toBe(true);
    expect(isSceneEntity("location")).toBe(true);
    expect(isSceneEntity("technique")).toBe(false);
    expect(isSceneEntity("功法")).toBe(false);
    expect(isSceneEntity("")).toBe(false);
  });

  it("两处调用都走共享判据，不许再就地写一份", () => {
    const page = read("src/app/workspace/[projectId]/game/[nodeId]/page.tsx");
    const hook = read("src/components/game/page/useGamePage.ts");
    expect(page).toContain("isSceneEntity(");
    expect(page).toContain("entityTypeLabel(");
    expect(hook).toContain("entityTypeLabel(");
    // 旧的就地三元链已删
    expect(hook).not.toContain('ne.type === "角色" ? "角色"');
  });
});
