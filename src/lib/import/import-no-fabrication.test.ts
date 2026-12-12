import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 导入抽卡「不许瞎编」（2026-12-12 用户反馈「解析角色卡完全是错的」）。
 *
 * 病因写得很清楚：旧提示词里明写——
 *   「每个字段都填满」「禁止留空」「没有则根据角色定位推断（主角一般16-25岁，师傅40+）」
 * 模型只能照办：年龄、外貌、隐藏动机全是按套路编的。用户看到的「错」就是这些编出来的字段。
 *
 * 这组用例钉的是**提示词纪律**，不是渲染：
 *   ① 不再要求填满，改为「有据才写、没写就空」；
 *   ② 删掉所有「按角色定位推断」的指令；
 *   ③ 世界卡也要出处（不写查不到出处的设定）；
 *   ④ 落库不许把「未知」当事实写进去；
 *   ⑤ 章节导入时顺带用规则提炼，不必让用户重粘一次。
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("角色抽卡：只抄不编", () => {
  const parse = read("src/app/api/import/parse/route.ts");

  it("系统提示是「抄」不是「编」，且要求留空", () => {
    expect(parse).toContain("禁止推断");
    expect(parse).toContain("留空");
  });

  it("旧的「禁止留空 / 每个字段都填满」必须消失", () => {
    expect(parse).not.toContain("禁止留空");
    expect(parse).not.toContain("每个字段都填满");
    expect(parse).not.toContain("禁止填\"未知\"或留空");
  });

  it("不许再按「主角一般 16-25 岁」这类套路推断年龄外貌", () => {
    // 注意：新提示词里会出现「主角一般16-25岁」字样，但那是**反例**（"禁子按这个推"）。
    // 所以判据是「旧的指令句整句消失」+「出现了禁止句式」，而不是字面不存在。
    expect(parse).not.toContain("没有则根据角色定位推断");
    expect(parse).not.toContain("没描写则根据角色定位推断");
    expect(parse).toContain("禁止按");
  });

  it("hiddenMotives 明确不许猜", () => {
    expect(parse).toMatch(/hiddenMotives\s*=\s*\*\*尤其不许猜\*\*|hiddenMotives 尤其不许猜|尤其不许猜/);
  });

  it("禁止把地名/门派/物品写成角色名", () => {
    expect(parse).toContain("地名");
    expect(parse).toContain("不是人");
  });
});

describe("世界卡：要有出处", () => {
  const parse = read("src/app/api/import/parse/route.ts");
  it("写明查不到出处的不写", () => {
    expect(parse).toContain("查不到出处的设定不要写");
  });
});

describe("落库：不把「未知」写成事实", () => {
  const commit = read("src/app/api/import/commit/route.ts");
  it("年龄 / 性别不再落「未知」", () => {
    expect(commit).not.toContain('|| "未知"');
  });
});

describe("游戏本导入：不必重粘，且用规则提炼", () => {
  const route = read("src/app/api/game/saga/[sagaId]/chapters/import/route.ts");
  it("导入章节时顺带规则提炼（零 LLM）", () => {
    expect(route).toContain("extractAssets(novel.chapters");
    expect(route).toContain("cardsFromMaterials");
    expect(route).toContain("mergeMaterials");
  });

  it("角色只写有据可查的两件事（第几章、提了几次），不填性格外貌", () => {
    expect(route).toContain("正文提及");
    // 角色表里不许出现编造性字段赋值的迹象
    expect(route).not.toMatch(/personality:\s*"[^"]+"/);
  });

  it("小说侧第四档提交也顺带提炼，避免让用户再粘一遍", () => {
    const wizard = read("src/components/editor/ImportWizard.tsx");
    expect(wizard).toContain('form.set("extractAssets", "1")');
  });
});

describe("占位词不许入库（模型仍会写「未知」）", () => {
  const parse = read("src/app/api/import/parse/route.ts");
  it("出口统一清洗 age / gender 的「未知/不详」", () => {
    expect(parse).toContain("cleanPlaceholder");
    expect(parse).toContain("age: cleanPlaceholder(c?.age)");
    expect(parse).toContain("gender: cleanPlaceholder(c?.gender)");
  });
});
