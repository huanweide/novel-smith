import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NARRATIVE_CAPS } from "@/core/game/narrative/types";
import { MAX_IMPORT, RESIDENT_QUOTA } from "@/core/game/materials";

/**
 * 素材池接线（2026-11-28）——防的是**静默失效**。
 *
 * 这个项目反复踩同一类坑：消费端写好了、生产端从来不提供，功能看着在跑其实全空。
 * 世界卡就是最新一例：注入链路（selectByDepthKeys / buildNarrativeContext）一直通，
 * 但账本里从来没被塞过东西，所以玩家打开「世界」看到的永远是一张空表。
 *
 * 这里钉四件事：
 *   ① 建本那一刻就把整库素材搬进账本；
 *   ② 引擎只认账本，不再同时灌项目世界书；
 *   ③ 面板能"再导一次"、能一键确认；
 *   ④ 池子上限能装下整库（不然搬了也白搬）。
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("建本时整库继承", () => {
  const route = read("src/app/api/game/saga/route.ts");
  const ledger = read("src/core/game/narrative/ledger.ts");
  const toSaga = read("src/app/api/dissect/[id]/to-saga/route.ts");

  it("三条创建路径都把素材写进账本", () => {
    // explore（探讨建立）、derive（项目派生）——fresh 从零新建没有素材，不需要
    expect(route).toContain("cardsFromMaterials(");
    expect(route.match(/causality: seedLedgerFromCards\(/g)).toHaveLength(2);
  });

  it("建本只有一条入口：账本模块的 seedLedgerFromCards，路由里不许再私有一份", () => {
    // 2026-12-12 抽出：原来它是 route 里的私有函数，拆书直转游戏本这条新出口
    // 只能抄一遍——抄出来的第二份迟早和第一份不一样（这个项目踩过太多次）。
    expect(route).not.toMatch(/function seedLedger\(/);
    expect(toSaga).toContain("seedLedgerFromCards(");
    // 造信封的那一句只许出现在账本模块里
    expect(ledger).toContain("writeEnvelope(null, [], { ...emptyLedger(), worldCards: cards })");
    expect(route).not.toContain("writeEnvelope(null, [], { ...emptyLedger()");
  });

  it("派生本从项目读全量素材，不是只读快照那 50 条", () => {
    expect(route).toContain("loadProjectMaterials(projectId)");
    expect(route).not.toMatch(/cardsFromMaterials\(\{\s*lore:\s*lore\.map/);
  });

  it("世界卡池走信封，不许直接塞裸对象（因果种子那列要保留形状）", () => {
    expect(ledger).toContain("worldCards: cards");
    expect(ledger).toMatch(/seedLedgerFromCards[\s\S]{0,120}writeEnvelope/);
  });
});

describe("引擎只认账本", () => {
  const engine = read("src/core/game/game-engine.ts");

  it("游戏本路径不再直接取项目世界书", () => {
    expect(engine).not.toMatch(/getApprovedLore\(prisma, saga\.projectId/);
    expect(engine).not.toContain("(snap.lore || []) as any[]");
  });

  it("世界卡池：账本搬过素材就只认账本，没搬过则与素材合并（不掉设定）", () => {
    expect(engine).toContain("async function sagaCardPool(");
    // 判据是"搬过没有"（有没有 import 来源的卡），不是"账本里有几张"——
    // 真机有本子账本里 7 张自动登记的卡，按"非空即只认账本"会让 12 条设定全掉
    expect(engine).toContain('const hasImported = cards.some((c) => c.source === "import");');
    expect(engine).toContain("if (hasImported) return { cards, from: \"ledger\" };");
    expect(engine).toContain("const merged = mergeMaterials(cards, incoming);");
    expect(engine).toContain("materialsForSaga({ projectId: saga?.projectId ?? null, snapshot: snap })");
    // 回合与开局两条路都得用它，否则开局一套、后续另一套
    expect(engine.match(/sagaCardPool\(saga, snap\)/g)?.length).toBe(2);
  });

  it("账本世界卡不重复注入：narrativeContext 跳过世界设定段", () => {
    expect(engine).toContain("skipWorldCards: true");
  });
});

describe("面板动作", () => {
  const api = read("src/app/api/game/saga/[sagaId]/narrative/route.ts");

  it("能再导一次 / 一键确认 / 删卡", () => {
    expect(api).toContain('case "importMaterials"');
    expect(api).toContain('case "bulkApprove"');
    expect(api).toContain('case "deleteCard"');
  });

  it("再导一次是补空白，不是覆盖（玩家改过的正文不能被顶掉）", () => {
    expect(api).toContain("mergeMaterials(next.worldCards, incoming)");
    expect(api).not.toMatch(/worldCards:\s*incoming/);
  });

  it("读素材要回源头：派生本读项目、独立本读快照", () => {
    expect(api).toContain("materialsForSaga({ projectId: saga.projectId, snapshot })");
    // 2026-11-29：PATCH 的 select 扩了（起线草稿要标题/主角/章数），
    // 所以不再钉整行字面量，改钉"三列确实都在 select 里"。
    expect(api).toMatch(/causality:\s*true/);
    expect(api).toMatch(/projectId:\s*true/);
    expect(api).toMatch(/sourceSnapshot:\s*true/);
  });
});

describe("容量", () => {
  it("账本装得下整库：上限不小于单次导入上限", () => {
    expect(NARRATIVE_CAPS.worldCards).toBeGreaterThanOrEqual(MAX_IMPORT);
  });

  it("常驻名额远小于一轮注入上限（不然触发位会被吃光）", () => {
    expect(RESIDENT_QUOTA).toBeLessThan(14);
  });
});
