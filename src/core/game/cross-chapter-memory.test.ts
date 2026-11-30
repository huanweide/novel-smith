import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inheritCrossChapterMemory, parseExtensions, serializeExtensions } from "./session-extensions";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 跨章记忆（2026-11-26 用户："记忆一致，是同一个人"）。
 * 此前一章一个新会话，extensions 从零开始——换章后人不认人。
 */
describe("跨章记忆继承", () => {
  it("人物经历/约定/听闻/心情/传音关系/说话方式都带过去", () => {
    const raw = serializeExtensions({
      ...parseExtensions(null),
      npcEvents: [
        { id: "e1", line: "老黄替他挡了一刀", kind: "fight", who: ["老黄"], round: 3, weight: "notable", knownBy: ["老黄"] },
      ],
      promises: [
        { id: "p1", what: "酉时前回府", by: "老黄", to: "沈观澜", madeRound: 2, status: "open", condition: { round: 4 } },
        { id: "p2", what: "旧事", by: "老黄", to: "沈观澜", madeRound: 1, status: "broken" },
      ] as any,
      heard: [{ name: "黄老九", role: "码头管账", from: ["老黄"], firstRound: 2, lastRound: 5, mentions: 3 }],
      moods: [{ name: "老黄", mood: "沉", round: 5, ttl: 3 }] as any,
      links: [{ a: "沈观澜", b: "老黄", status: "accepted", since: 1 }] as any,
      threads: [{ id: "t1", kind: "dm", with: "老黄", status: "open" }] as any,
      voicePrompt: "都说得短",
      places: { current: "醉仙楼", known: ["醉仙楼"], visits: {} },
      worldEvents: [{ id: "w1", tick: 0, round: 2, scope: "local", place: "", text: "码头封了", importance: "major", knownBy: [], source: "x" }] as any,
    } as any);

    const got = inheritCrossChapterMemory(raw);
    expect(got.npcEvents).toHaveLength(1);
    // 只带还开着的约定，已作废的不带（免得模型翻旧账）
    expect(got.promises).toHaveLength(1);
    expect(got.promises![0].id).toBe("p1");
    expect(got.heard).toHaveLength(1);
    expect(got.moods).toHaveLength(1);
    expect(got.links).toHaveLength(1);
    expect(got.threads).toHaveLength(1);
    expect(got.voicePrompt).toBe("都说得短");
    expect(got.worldEvents).toHaveLength(1);
    // 地点账不跨章（新章可能已经换了地方）
    expect((got as any).places).toBeUndefined();
  });

  it("上限截断：经历最多 80 条，取最近的", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      id: `e${i}`, line: `第${i}件事`, kind: "meet", who: ["老黄"], round: i, weight: "minor", knownBy: ["老黄"],
    }));
    const got = inheritCrossChapterMemory(serializeExtensions({ ...parseExtensions(null), npcEvents: many } as any));
    expect(got.npcEvents).toHaveLength(80);
    expect(got.npcEvents![0].id).toBe("e40"); // 保留最后 80 条
  });

  it("空/坏数据不崩，返回空壳", () => {
    expect(() => inheritCrossChapterMemory(null)).not.toThrow();
    const got = inheritCrossChapterMemory("坏字符串");
    expect(got.npcEvents).toEqual([]);
    expect(got.links).toEqual([]);
  });

  it("接线：ensureSagaSession 建新会话时真的写入继承来的 extensions", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("inheritCrossChapterMemory(prev.extensions)");
    expect(engine).toContain("...(carried ? { extensions: carried as any } : {})");
    // 只从同游戏本上一个会话取，不跨游戏本；取最近几个里第一个有 extensions 的
    expect(engine).toMatch(/where: \{ sagaId \},[\s\S]{0,80}take: 5/);
    expect(engine).toMatch(/\.find\(\(s\) => s\.extensions\)/);
  });
});
