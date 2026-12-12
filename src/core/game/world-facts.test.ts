/**
 * 世界事实链路的源码契约（防回流）
 *
 * 这些断言在改动前必然红、改动后必须绿。它们锁的是这一轮最容易被人无意改回去的四件事：
 *  ① 推演的**必须落库**——不落库就是"面板里有、正文不知道"（上一轮的真故障）；
 *  ② 事件必须**按知情过滤**后进提示词——不筛就是所有人共享信息，信息差归零；
 *  ③ 提示词必须把它写成**既成事实**——写成"可能/将来"就会被模型当氛围随手改写；
 *  ④ 环境描写必须**收敛**——不然又回到满屏文绉绉的调子。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendEvents, buildAssetIndex, planWorldTick, renderWorldFacts, selectKnownEvents,
  type AssetIndex, type WorldEvent,
} from "./world-events";
import { EMPTY_SIM, deriveIntents } from "./world-sim";

const root = join(process.cwd(), "src");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("推演结果必须落库（不落库 = 世界没发生过）", () => {
  const engine = read("core/game/game-engine.ts");

  it("引擎每轮都调 planWorldTick，并把 sim / worldEvents 写进扩展态", () => {
    expect(engine).toContain("planWorldTick(");
    // 2026-11-17 夜起，sim 要把「社会交互改过的好感」并回去（配对关系账只有一本），
    // 所以写的是 `{ ...tick.sim, relations: social.relations }`——
    // 契约不变（sim 必须来自 tick），只是多了关系账的合并。
    expect(engine).toMatch(/sim:\s*\{\s*\.\.\.tick\.sim/);
    // 2026-11-27：NPC 的杀意结算后也要上簿（knownBy 只有凶手，玩家不知道），
    // 所以写回的是「tick.events + npcKillEvents」——契约不变（仍来自 tick），只是多合并一层。
    expect(engine).toMatch(/worldEvents:\s*npcKillEvents\.length/);
    // 2026-11-27：除了 NPC 杀人，他自己办成的事（摸谁的底）也上簿，所以是合并后一起 append
    expect(engine).toContain("appendEvents(normalizeWorldEvents(tick.events), [...npcKillEvents, ...npcDeedEvents])");
  });

  it("推演不调模型：这一段里不许出现 streamChat / createLLMClient", () => {
    const start = engine.indexOf("世界自动推演");
    const end = engine.indexOf("const updatedItems", start);
    expect(start).toBeGreaterThan(-1);
    const block = engine.slice(start, end > start ? end : start + 3000);
    expect(block).not.toContain("streamChat");
    expect(block).not.toContain("createLLMClient");
  });

  it("面板的「让世界走一步」走服务端同一个入口，不许再在本地 useState 里自算", () => {
    const panel = read("components/game/saga/WorldPushPanel.tsx");
    expect(panel).toContain("/api/game/world/tick");
    expect(panel).not.toContain("tickWorld(sim");
  });

  it("服务端入口与引擎派生同一套 seed（否则两个入口推演出两个世界）", () => {
    const route = read("app/api/game/world/tick/route.ts");
    expect(route).toContain("stableSeed");
    expect(route).toContain("planWorldTick(");
    // 落库是硬的：没有 update 就等于白算
    expect(route).toContain("gameSession.update");
  });
});

describe("信息差：只注入这个人该知道的", () => {
  const engine = read("core/game/game-engine.ts");

  it("提示词注入前必须走 selectKnownEvents 过滤", () => {
    expect(engine).toContain("selectKnownEvents(");
    expect(engine).toContain("renderWorldFacts(");
  });

  it("服务端返回前端前也过滤——不然 UI 一渲染，全世界都知道了", () => {
    const route = read("app/api/game/world/tick/route.ts");
    expect(route).toContain("selectKnownEvents(");
  });

  it("分级在落库前跑过（村口老人不记，宗门覆灭才记）", () => {
    const route = read("app/api/game/world/tick/route.ts");
    expect(route).toContain("normalizeWorldEvents");
    const events = read("core/game/world-events.ts");
    expect(events).toContain("classifyImportance");
  });
});

describe("提示词：既成事实，不是预言", () => {
  const prompts = read("core/game/game-prompts.ts");

  it("有世界事实段，并写明「既成事实，不是预言、不是将来可能」", () => {
    expect(prompts).toContain("worldFactsSection");
    expect(prompts).toContain("既成事实");
    expect(prompts).toContain("不许写成");
  });

  it("三种口径都要写死：亲历 / 此处所见 / 听说，不许混成一种", () => {
    expect(prompts).toContain("亲历");
    expect(prompts).toContain("此处所见");
    expect(prompts).toContain("听说");
  });

  it("不知道的事不许凭空补——这句话必须在那里", () => {
    expect(prompts).toMatch(/没列在这里的事/);
    expect(prompts).toMatch(/不知道/);
  });
});

describe("环境描写收敛（审美疲劳的源头）", () => {
  const prompts = read("core/game/game-prompts.ts");

  it("写景只在四种场合：头回来 / 变了 / 要铺垫 / 事正在发生", () => {
    expect(prompts).toContain("头一回来到某处");
    expect(prompts).toContain("这个地方确实变了");
    expect(prompts).toContain("埋东西");
    expect(prompts).toContain("事正在发生");
  });

  it("禁止重复写同一处景，只写「变了的那一点」", () => {
    expect(prompts).toContain("同一个地方不重复写景");
    expect(prompts).toContain("变了的那一点");
  });

  it("每轮至少有一件事在动——不许整轮只有氛围", () => {
    expect(prompts).toContain("每轮至少有一件事在动");
  });

  it("禁止套句式（空气里弥漫着 / 远处传来 …）", () => {
    expect(prompts).toContain("不许套句式");
    expect(prompts).toContain("空气里弥漫着");
  });
});

describe("推演只从已声明的世界资产生长，不凭空捏", () => {
  const sim = read("core/game/world-sim.ts");

  it("意图池由 deriveIntents 从势力 × 地点派生", () => {
    expect(sim).toContain("export function deriveIntents");
    expect(sim).toContain("INTENT_ACTS");
  });

  it("意图兑现后从池子补——否则世界推几拍就空了", () => {
    expect(sim).toContain("opts.pool");
    expect(sim).toContain("maxIntents");
  });

  it("确定性：禁 Math.random / Date.now（回放要能对上）", () => {
    // 只查代码行：注释里写了「禁 Math.random」是文档，不是用法。
    const codeOf = (src: string) =>
      src
        .split("\n")
        .filter((l) => {
          const t = l.trim();
          return !t.startsWith("*") && !t.startsWith("//") && !t.startsWith("/*");
        })
        .join("\n");
    expect(codeOf(sim)).not.toContain("Math.random");
    expect(codeOf(sim)).not.toContain("Date.now");
    const events = codeOf(read("core/game/world-events.ts"));
    expect(events).not.toContain("Math.random");
    expect(events).not.toContain("Date.now");
  });
});

// ── 端到端：资产 → 推演 → 玩家知情 → 提示词口径 ─────────────────────────────

describe("完整链路：世界自己发生了事，玩家到了那儿就必须知道", () => {
  const assets: AssetIndex = buildAssetIndex({
    entities: [
      { name: "清河宗", type: "faction" },
      { name: "黑风寨", type: "faction" },
      { name: "清河山", type: "location" },
      { name: "苏绾", type: "character" },
    ],
    people: ["苏绾", "林舟"],
    places: ["东市"],
  });

  it("资产索引只收已声明的名字——村口老人不在里面，所以永远升不了格", () => {
    expect(assets.factions).toEqual(["清河宗", "黑风寨"]);
    expect(assets.places).toContain("清河山");
    expect(assets.people).toContain("苏绾");
    expect(assets.people).not.toContain("村口老人");
  });

  it("世界在没人管的时候也能长出东西：意图池从资产生成，tick 有事件", () => {
    const plan = planWorldTick({
      prevSim: EMPTY_SIM,
      prevEvents: [],
      assets,
      round: 3,
      seed: 12345,
      every: 3,
    });
    expect(plan.ticked).toBe(true);
    // 意图池不只是"铺好"，tick 之后拍面上得有活着的意图，世界才不是一次性烟花
    expect(plan.sim.factions.length + plan.sim.consequences.length + plan.fresh.length).toBeGreaterThan(0);
  });

  it("确定性：同输入两次，逐字段全等（可回放核对）", () => {
    const run = () => planWorldTick({ prevSim: EMPTY_SIM, prevEvents: [], assets, round: 3, seed: 999, every: 3 });
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });

  it("没到节奏就不走：第 4 轮（every=3）世界原样不动", () => {
    const plan = planWorldTick({ prevSim: EMPTY_SIM, prevEvents: [], assets, round: 4, seed: 1, every: 3 });
    expect(plan.ticked).toBe(false);
    expect(plan.fresh).toHaveLength(0);
  });

  it("开局没势力也没人物时，不能凭空冒事件（宁可不动，也不编）", () => {
    const plan = planWorldTick({
      prevSim: EMPTY_SIM, prevEvents: [], assets: { factions: [], places: [], people: [] },
      round: 3, seed: 1, every: 3,
    });
    expect(plan.fresh).toHaveLength(0);
  });

  it("玩家走到废墟：正文拿到的口径里既有事实、也有「此处现状」", () => {
    const ravaged: WorldEvent[] = [{
      id: "e1", tick: 2, round: 3, scope: "local", place: "清河山",
      text: "清河宗被黑风寨屠了满门，山门封了", importance: "major",
      knownBy: [], source: "consequence:x",
      effects: [{ path: "place.清河山.status", value: "已成废墟·山门封闭" }],
    }];
    const facts = renderWorldFacts(selectKnownEvents(ravaged, {
      name: "林舟", place: "清河山", acquaintances: ["苏绾"],
    }));
    expect(facts).toContain("此处所见");
    expect(facts).toContain("清河宗被黑风寨屠了满门");
    expect(facts).toContain("清河山 现状：已成废墟·山门封闭");
  });

  it("同一条大事，玩家在别处就一个字都拿不到（信息差不是装饰）", () => {
    const ravaged: WorldEvent[] = [{
      id: "e1", tick: 2, round: 3, scope: "local", place: "清河山",
      text: "清河宗被黑风寨屠了满门", importance: "major", knownBy: [], source: "x",
    }];
    expect(renderWorldFacts(selectKnownEvents(ravaged, {
      name: "林舟", place: "东市", acquaintances: [],
    }))).toBe("");
  });

  it("重复推演不会把同一件事记两遍（事件簿是事实库，不是日志流）", () => {
    const e: WorldEvent = {
      id: "same", tick: 1, round: 1, scope: "local", place: "清河山",
      text: "清河宗被屠了", importance: "major", knownBy: [], source: "x",
    };
    expect(appendEvents([e], [e])).toHaveLength(1);
  });

  it("人物兜底：没有势力时，有名有姓的人也能推动世界（否则空档期永远静止）", () => {
    const intents = deriveIntents({
      factions: [],
      places: ["东市"],
      people: ["苏绾"],
      seed: 7,
    });
    expect(intents).toHaveLength(1);
    expect(intents[0].kind).toBe("person");
    expect(intents[0].faction).toBe("苏绾");
  });

  it("有势力时不再用人物兜底（势力优先，避免一个人抢了整个世界的注意）", () => {
    const intents = deriveIntents({
      factions: ["黑风寨"],
      places: ["清河山", "东市"],
      people: ["苏绾", "陈伯"],
      seed: 7,
    });
    expect(intents.some((i) => i.kind === "faction")).toBe(true);
    expect(intents.some((i) => i.kind === "person")).toBe(false);
  });
});

// ── 提示词级：这段事实真的进到模型眼前了吗 ────────────────────────────────────

import { buildGameSystemPrompt } from "./game-prompts";
import type { GameSessionContext } from "./types";

function baseCtx(patch: Partial<GameSessionContext> = {}): GameSessionContext {
  return {
    bookName: "试验本",
    chapterTitle: "第一章",
    outline: null,
    existingContent: null,
    characters: [],
    worldLore: [],
    previousTurns: [],
    entities: [],
    items: [],
    currentRound: 3,
    totalWords: 900,
    maxWords: 8000,
    plotProgress: 5,
    ...patch,
  };
}

describe("提示词级：推演结果真的到了模型眼前", () => {
  it("有世界事实时，系统提示词里出现独立一段，并写明「既成事实、不是预言」", () => {
    const prompt = buildGameSystemPrompt(baseCtx({
      worldFacts: "### 此处所见（你在这里看见了后果，但没看见事情怎么发生的——不要编过程。）\n- 〔清河山〕清河宗被黑风寨屠了满门\n  · 清河山 现状：已成废墟·山门封闭",
      worldNow: { clock: "", place: "清河山", known: ["清河山"], usedItems: [] },
    }));
    expect(prompt).toContain("这世界已经发生过的事");
    expect(prompt).toContain("既成事实");
    expect(prompt).toContain("清河宗被黑风寨屠了满门");
    expect(prompt).toContain("已成废墟");
    // 不许写成将来——这句话必须在
    expect(prompt).toMatch(/不许写成"将要"/);
  });

  it("没有世界事实时整段不出现（不知道就不给，一个字都不多）", () => {
    const prompt = buildGameSystemPrompt(baseCtx());
    expect(prompt).not.toContain("这世界已经发生过的事");
  });

  it("环境收敛规则进了系统提示词（不再是只写「有推进感」那种空话）", () => {
    const prompt = buildGameSystemPrompt(baseCtx());
    expect(prompt).toContain("头一回来到某处");
    expect(prompt).toContain("同一个地方不重复写景");
    expect(prompt).toContain("每轮至少有一件事在动");
  });
});
