import { describe, it, expect } from "vitest";
import { buildWorldBrief, renderBrief } from "./world-brief";

/**
 * 野心内核 F6 判别测试：有界世界简报。
 * 判据：排序固定、每行带可引用 id、预算是硬的、超预算丢弃不截半句。
 */

const full = {
  clock: "叙事里提过：五百年前",
  facts: [
    { text: "账册留给了林振山", round: 3 },
    { text: "父亲坠桥存疑", round: 1 },
  ],
  threads: [
    { title: "渡口这边的事", stage: "growing" as const, evidenceRounds: [2, 5] },
    { title: "酒馆这边的事", stage: "seed" as const, evidenceRounds: [1] },
  ],
  relations: [
    { a: "苏绾", b: "陈伯", level: 3 },
    { a: "林舟", b: "赌坊", level: -8 },
  ],
  events: [
    { text: "北渡口的钟声提前响了", tick: 4 },
    { text: "酒馆里起了争执", tick: 2 },
  ],
  budgetChars: 4000,
};

describe("buildWorldBrief 排序（固定优先序）", () => {
  it("时钟 → 事实（新轮优先）→ 线（growing 先）→ 关系（|level| 大先）→ 事件（新拍先）", () => {
    const b = buildWorldBrief(full);
    const kinds = b.lines.map((l) => l.kind);
    expect(kinds).toEqual(["clock", "fact", "fact", "thread", "thread", "relation", "relation", "event", "event"]);
    expect(b.lines[1].text).toContain("账册"); // round 3 在 round 1 前
    expect(b.lines[3].text).toContain("渡口"); // growing 先
    expect(b.lines[5].text).toContain("林舟"); // |−8| > |3|
    expect(b.lines[7].text).toContain("钟声"); // tick 4 在 tick 2 前
  });

  it("每行 id 可引用且按类计数：F-1、T-1、R-1、E-1、C-1", () => {
    const b = buildWorldBrief(full);
    expect(b.lines[0].id).toBe("C-1");
    expect(b.lines[1].id).toBe("F-1");
    expect(b.lines[3].id).toBe("T-1");
    expect(b.lines[5].id).toBe("R-1");
    expect(b.lines[7].id).toBe("E-1");
    expect(b.lines[1].ref).toBe("round 3");
  });

  it("预算是硬的：超预算整行丢弃计 dropped，不截半句", () => {
    const b = buildWorldBrief({ ...full, budgetChars: 120 });
    expect(b.dropped).toBeGreaterThan(0);
    expect(b.usedChars).toBeLessThanOrEqual(120);
    for (const l of b.lines) {
      expect(l.text.endsWith("…")).toBe(false); // 不截半句
      expect(l.text.length).toBeGreaterThan(0);
    }
  });

  it("renderBrief 每行带可引用锚", () => {
    const text = renderBrief(buildWorldBrief(full));
    expect(text).toMatch(/^\[C-1\] /);
    expect(text).toContain("（round 3）");
    expect(text.split("\n").length).toBe(buildWorldBrief(full).lines.length);
  });
});
