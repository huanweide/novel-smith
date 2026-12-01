import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { effectiveNarrativeMode } from "./ensemble";

/**
 * 叙事体制（2026-12-01 用户令）：群像制=多视角，无固定主角。
 *
 * 用户原话要点：
 *  - 「现在重点是应该也支持第三人称扮演」——third 不能只是换人称的 first，得是能换镜头的体制；
 *  - 「右侧标个人会不会导致比较误会」——群像里给一个人标「锁定」就是误导；
 *  - 「多主角中途主角死了，此身固定也不好」——换镜头不该被死亡闸门垄断；
 *  - 「群像重点是多视角，不一定框定主角所见所想的写法，比如多反派视角等」。
 *
 * 兼容策略：字段不换（playAsName），语义升级为「当前镜头位的人」——
 * 引擎 32 个消费点跟着走；老本默认主角制，零迁移。
 */
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf-8");

describe("群像制档位映射：effectiveNarrativeMode", () => {
  it("主角制（老本默认）：三档原样，行为零变化", () => {
    expect(effectiveNarrativeMode("first", false, "沈砚")).toBe("first");
    expect(effectiveNarrativeMode("third", false, "沈砚")).toBe("third");
    expect(effectiveNarrativeMode("god", false, null)).toBe("god");
    // ensemble 缺省（老库字段不存在）= 主角制
    expect(effectiveNarrativeMode("first", undefined, "沈砚")).toBe("first");
  });

  it("群像 + 沉浸 → 小说：一人称没有「此身」可代入，按小说镜头演", () => {
    expect(effectiveNarrativeMode("first", true, "沈砚")).toBe("third");
    expect(effectiveNarrativeMode("first", true, null)).toBe("god");
  });

  it("群像 + 小说：有跟随的人 → third；没有 → god 兜底（不许对着空主角名硬写）", () => {
    expect(effectiveNarrativeMode("third", true, "沈砚")).toBe("third");
    expect(effectiveNarrativeMode("third", true, "")).toBe("god");
    expect(effectiveNarrativeMode("third", true, null)).toBe("god");
    expect(effectiveNarrativeMode("third", true, "   ")).toBe("god");
  });

  it("群像 + 上帝：原样", () => {
    expect(effectiveNarrativeMode("god", true, null)).toBe("god");
  });
});

describe("群像制接线（源码级防回流）", () => {
  const engine = read("src/core/game/game-engine.ts");
  const prompts = read("src/core/game/game-prompts.ts");
  const patchRoute = read("src/app/api/game/saga/[sagaId]/route.ts");
  const createRoute = read("src/app/api/game/saga/route.ts");
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const schema = read("prisma/schema.prisma");

  it("引擎两处 ctx 组装都走 effectiveNarrativeMode（开场与回合同一条映射，不许分叉）", () => {
    expect(engine).toContain("import { effectiveNarrativeMode } from \"./ensemble\"");
    expect(engine.match(/effectiveNarrativeMode\(/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("群像 + 小说 = 多视角口径：不框定「只写 TA 感知」，镜头可切到反派与暗处", () => {
    expect(prompts).toContain("群像多视角口径（第三人称）");
    expect(prompts).toContain("包括反派与远方的线");
  });

  it("PATCH 接受 ensemble；创建接受 ensemble；schema 有字段且默认 false（老本零迁移）", () => {
    expect(patchRoute).toContain("typeof body.ensemble === \"boolean\"");
    expect(createRoute).toContain("ensemble: body.ensemble === true");
    expect(schema).toContain("ensemble          Boolean  @default(false)");
  });

  it("UI：群像制收起「沉浸」、换「跟随」选择器；主角制的死亡闸门与「锁定」标法原样保留", () => {
    expect(page).toContain("saga.ensemble ? [] : [{ v: \"first\"");
    expect(page).toContain("镜头：群像（不固定跟随）");
    expect(page).toContain("setCameraPerson");
    // 主角制的锁定闸门不许被顺手删掉——两条体制并存，不是替换
    expect(page).toContain("扮演：${saga.playAsName || \"主角\"}（在世·锁定）");
  });
});
