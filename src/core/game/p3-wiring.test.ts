/**
 * P3 接线判别测试（2026-11-23）
 *
 * P3 最容易变成"文档里有、玩起来没有"的一段。四段都钉住：
 *   ① 地点资产能穿过 extensions 的读写与合并（否则探了等于没探）
 *   ② 探索必须"在场"，且写库走 mergeExtensions（否则聊天期间的记录会被吞）
 *   ③ 正文每轮不生资产（零模型：世界的内容是"打听到的"，不是每轮变出来的）
 *   ④ 长期记忆总结与 live 二选一（一次推进 ≤2 次模型调用）
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mergeExtensions, parseExtensions, serializeExtensions } from "./session-extensions";
import { buildMemorySummaryPrompt, cleanMemoryText, shouldSummarize, type NpcEvent } from "./world-memory";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("① 地点资产能穿过 extensions", () => {
  const asset = { name: "落星涧", kind: "secret", danger: 2, progress: 1, origin: "generated", createdRound: 3 };

  it("写进去读得出来", () => {
    const ext = parseExtensions(JSON.stringify({ placeAssets: [asset] }));
    expect(ext.placeAssets).toHaveLength(1);
    expect(ext.placeAssets![0].name).toBe("落星涧");
  });

  it("序列化不丢", () => {
    const out = serializeExtensions(parseExtensions(JSON.stringify({ placeAssets: [asset] })));
    expect(out.placeAssets?.[0].progress).toBe(1);
  });

  it("合并（写前重读）不会把资产冲掉", () => {
    const base = JSON.stringify({ placeAssets: [asset], places: { current: "清河山", known: ["清河山"], visits: {} } });
    const next = mergeExtensions(base, { places: { current: "渡口", known: ["渡口"], visits: {} } });
    expect(parseExtensions(next).placeAssets).toHaveLength(1);
  });

  it("老存档没有这一栏也照常解析（不带空数组）", () => {
    expect(parseExtensions(JSON.stringify({})).placeAssets).toBeUndefined();
  });
});

describe("② 探索必须在场 + 写库走合并", () => {
  const route = read("src/app/api/game/world/place/route.ts");

  it("用 isAt 判在场（附近那处也算，离得远就不算）", () => {
    expect(route).toContain("isAt(");
  });

  it("写库前重读（聊天期间的经历不会被吞）", () => {
    expect(route).toContain("mergeExtensions(latest");
    expect(route).toContain("findUnique");
  });

  it("拿不到东西要说清（carried 字段）", () => {
    expect(route).toContain("carried");
  });
});

describe("③ 正文每轮不生资产（零模型）", () => {
  const engine = read("src/core/game/game-engine.ts");
  const tick = read("src/app/api/game/world/tick/route.ts");

  it("引擎与推演都不调生成", () => {
    expect(engine).not.toContain("makeSecretPlace");
    expect(tick).not.toContain("makeSecretPlace");
  });

  it("生成只发生在玩家点「打听一处」那一下", () => {
    const route = read("src/app/api/game/world/place/route.ts");
    expect(route).toContain('action === "discover"');
  });
});

describe("④ 长期记忆：惰性、有闸门", () => {
  const social = read("src/app/api/game/world/social/route.ts");

  it("与 live 二选一（一次推进 ≤2 次模型调用）", () => {
    expect(social).toContain("if (!liveActs.length)");
    expect(social).toContain("buildMemorySummaryPrompt");
  });

  it("攒够才写：3 条 notable 起", () => {
    const ev = (round: number, weight: "minor" | "notable"): NpcEvent => ({
      id: `e${round}${weight}`, line: `第${round}轮的事`, kind: "talk",
      who: ["苏绾"], knownBy: ["苏绾"], round, weight,
    });
    const fourNotable = [ev(1, "notable"), ev(2, "notable"), ev(3, "notable"), ev(4, "notable"), ev(5, "notable")];
    expect(shouldSummarize({ events: fourNotable, name: "苏绾" }).yes).toBe(true);
    // 只有 2 条 notable → 不够 Tier 2
    const two = [ev(1, "notable"), ev(2, "notable"), ev(3, "minor")];
    expect(shouldSummarize({ events: two, name: "苏绾" }).yes).toBe(false);
  });

  it("已经总结过的不会每拍重写（距上次不足 3 条就不写）", () => {
    const evs: NpcEvent[] = Array.from({ length: 5 }, (_, i) => ({
      id: `e${i}`, line: "事", kind: "talk", who: ["苏绾"], knownBy: ["苏绾"], round: i, weight: "notable",
    }));
    expect(shouldSummarize({ events: evs, name: "苏绾", lastSummarizedAt: 3 }).yes).toBe(false);
    expect(shouldSummarize({ events: evs, name: "苏绾", lastSummarizedAt: 1 }).yes).toBe(true);
  });
});

describe("⑤ 提示词与清洗", () => {
  const evs: NpcEvent[] = [
    { id: "a", line: "苏绾应下：带个人来渡口接应", kind: "promise", who: ["苏绾", "林舟"], knownBy: ["苏绾", "林舟"], round: 4, weight: "notable" },
    { id: "b", line: "苏绾递话给林舟", kind: "talk", who: ["苏绾"], knownBy: ["苏绾"], round: 5, weight: "minor" },
  ];

  it("只喂 notable 且与她有关的（不给杂事，防跑题）", () => {
    const p = buildMemorySummaryPrompt({ name: "苏绾", events: evs });
    expect(p).toContain("渡口接应");
    expect(p).not.toContain("递话给林舟");   // minor 不进
    expect(p).toContain("第一人称");
  });

  it("有旧记忆就接着写，不是推倒重写", () => {
    const p = buildMemorySummaryPrompt({ name: "苏绾", events: evs, previous: "我记得他答应过一件事" });
    expect(p).toContain("接着这段写");
    expect(p).toContain("我记得他答应过一件事");
  });

  it("清掉模型加的包装（引号/前缀/轮次标注）", () => {
    expect(cleanMemoryText('「我记得他说三日后在渡口见。」')).toBe("我记得他说三日后在渡口见。");
    expect(cleanMemoryText("记忆：那天下雨（第 4 轮）")).toBe("那天下雨");
    expect(cleanMemoryText("```\n他在渡口等我\n```")).toBe("他在渡口等我");
  });
});

describe("⑥ 面板只有一个入口（不花哨）", () => {
  const panel = read("src/components/game/saga/SagaMapPanel.tsx");

  it("地图页多一块「这儿有什么」，没有新面板", () => {
    expect(panel).toContain("PlaceContent");
    expect(panel).toContain("这儿有什么");
    expect(panel).toContain("打听一处");
  });

  it("动作只有两个：往里走 / 占下来", () => {
    expect(panel).toContain("往里走");
    expect(panel).toContain("占下来");
  });
});

describe("⑦ 据点结算接在「推进一拍」上（零模型）", () => {
  const social = read("src/app/api/game/world/social/route.ts");

  it("step 里跑 settleProduction", () => {
    expect(social).toContain("settleProduction(");
  });

  it("结算结果会写回 extensions（否则每次推进都白算）", () => {
    expect(social).toContain("...(placeAssets ? { placeAssets } : {})");
  });

  it("产出进经历流，且只有据点主人知道", () => {
    expect(social).toContain("knownBy: [p.owner]");
  });
});
