/**
 * 表外变更在扩展态里能不能活下来（2026-11-30）。
 *
 * 这一栏的作用只有一个：把「填表没有的」从抽取那一拍送到章纲那一刻。
 * 中间隔着一次落库与数次读回，任何一次丢掉都让用户那句「总结章纲」落空。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { parseExtensions, serializeExtensions, mergeExtensions } from "./session-extensions";

describe("overflow：落库与读回", () => {
  it("写得进、读得回", () => {
    const ext = serializeExtensions({
      causality: [],
      declaredFacts: [],
      goals: [],
      overflow: [{ round: 3, kind: "person", who: "沈观澜", field: "心境", to: "开始怀疑师父" }],
    });
    const back = parseExtensions(ext);
    expect(back.overflow).toHaveLength(1);
    expect(back.overflow![0]).toMatchObject({ round: 3, who: "沈观澜", field: "心境" });
  });

  it("缺 who 或 to 的条目丢掉——留着只会让章纲读到一句空白", () => {
    const back = parseExtensions({
      overflow: [
        { round: 3, who: "", field: "心境", to: "变了" },
        { round: 3, who: "沈观澜", field: "心境", to: "" },
        { round: 3, who: "沈观澜", field: "心境", to: "真的变了" },
      ],
    });
    expect(back.overflow).toHaveLength(1);
    expect(back.overflow![0].to).toBe("真的变了");
  });

  it("上限 30 条，留最近的", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ round: i, kind: "person", who: `人${i}`, field: "心境", to: "变了" }));
    const back = parseExtensions({ overflow: many });
    expect(back.overflow).toHaveLength(30);
    expect(back.overflow![29].who).toBe("人39");
  });

  it("老存档没有这一栏也不报错（parseExtensions(null) 仍是空三件套）", () => {
    expect(parseExtensions(null).overflow).toBeUndefined();
  });

  it("并发写：只补自己的键，别人的 overflow 不被吞", () => {
    const old = serializeExtensions({
      causality: [],
      declaredFacts: [],
      goals: [],
      overflow: [{ round: 1, kind: "person", who: "甲", field: "心境", to: "变了" }],
    });
    const merged = mergeExtensions(old, { worldLog: ["有人来了"] });
    expect(merged.overflow).toHaveLength(1);
    expect(merged.worldLog).toContain("有人来了");
  });
});

/**
 * 接线守卫：这条链一断，前两个文件测的东西全是死的。
 *
 * 真实事故：`semanticOverflow` 声明在 `if (session.sagaId)` 块内，
 * 落库在块外——push 进了一个块外看不见的数组，"填表没有的进章纲"从未生效。
 * 类型检查报「找不到这个名字」才露出来，测试当时全绿。
 */
describe("接线：抽取 → 落库 → 章纲", () => {
  const engine = readFileSync(join(__dirname, "game-engine.ts"), "utf8");

  it("抽取把表外的变更攒起来，并分流势力", () => {
    expect(engine).toContain("for (const c of out.overflow) {");
    expect(engine).toContain("semanticFactionChanges.push(c)");
    expect(engine).toContain("semanticOverflow.push(c)");
  });

  it("攒起来的真的落库了（不是攒在一个没人读的数组里）", () => {
    expect(engine).toContain("...(semanticOverflow.length");
    expect(engine).toContain("...(rawExt.overflow || []),");
  });

  it("章纲写之前读回这一栏", () => {
    expect(engine).toContain("parseExtensions(sess?.extensions).overflow");
    expect(engine).toContain("sagaChapterId: chapterId");
  });

  it("势力变更走账本写回，而不是只记在 memory 里", () => {
    expect(engine).toContain("applyFactionChanges({");
    expect(engine).toContain("ledgerForSync = { ...ledgerForSync, worldCards: fac.cards }");
  });

  it("势力名录来自账本，不再留空", () => {
    expect(engine).toContain('turnLedger.worldCards');
    expect(engine).toContain('.filter((c) => c.category === "faction")');
  });
});
