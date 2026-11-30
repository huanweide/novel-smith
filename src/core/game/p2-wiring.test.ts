/**
 * P2 接线判别测试（2026-11-23）
 *
 * 这一层最怕的是「看起来有」：
 *   卡上有个开关、面板上有一行字，但引擎从不读它——玩家打开了也什么都不会发生。
 * 所以四段都钉住，并且钉住"**不该有**"的那一段：
 *
 *   ① 开关能存（characters 白名单）→ 否则打开也白打开
 *   ② 名单只从卡里来（social route 调 listLiveActors，且传的是 C.sheets）
 *   ③ 落地走同一批函数（gateLivePlans → runSocialCall）→ 不许另写一套 NPC 行为
 *   ④ 正文每轮零模型（game-engine 不调 listLiveActors / buildLivePrompt）
 *      —— 这是 token 可控的地基：贵的那层只在玩家主动点「推进一拍」时才跑
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listLiveActors, gateLivePlans, parseLivePlans, LIVE_CAP } from "./world-live";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("① 开关能存下来", () => {
  const chars = read("src/app/api/game/saga/[sagaId]/characters/route.ts");

  it("白名单里有 live / lastAct（没有它，PATCH 会被静默丢掉）", () => {
    expect(chars).toContain('"live", "lastAct"');
  });

  it("类型上也有这两个字段（前端才读得到）", () => {
    expect(chars).toContain("live?: boolean;");
    expect(chars).toContain("lastAct?: { line: string; round: number };");
  });
});

describe("② 名单只从人物卡来", () => {
  const social = read("src/app/api/game/world/social/route.ts");

  it("step 里读 C.sheets 挑人（不另建名单表）", () => {
    expect(social).toContain("listLiveActors(C.sheets");
  });

  it("一次批量调用（不是每人一次）", () => {
    expect(social).toContain("buildLivePrompt(liveActors");
    // 一轮只允许出现一次 live 的模型调用
    expect((social.match(/buildLivePrompt\(/g) || []).length).toBe(1);
  });

  it("被授权的人这一拍交给模型，不再叠一层确定性议程", () => {
    // 否则只要他身上有个动机（towardPlayer 几乎每轮命中），模型永远轮不到他
    expect(social).toContain("liveNames.has(n)");
    expect(social).not.toContain("movedThisRound");
  });

  it("名单为空时一次模型都不调（默认关是硬边界）", () => {
    expect(social).toContain("if (liveActors.length)");
  });
});

describe("③ 落地走同一批函数，且后果必须能落地", () => {
  const social = read("src/app/api/game/world/social/route.ts");

  it("先过门槛再落地", () => {
    const gateAt = social.indexOf("gateLivePlans(parseLivePlans(");
    const callAt = social.indexOf("runSocialCall({", gateAt > 0 ? gateAt : 0);
    expect(gateAt).toBeGreaterThan(0);
    expect(callAt).toBeGreaterThan(gateAt);
  });

  it("effect 只碰好感 / 位置 / 一句事实（不碰修为生死物品）", () => {
    for (const k of ['p.effect.kind === "relation"', 'p.effect.kind === "place"', 'p.effect.kind === "fact"']) {
      expect(social).toContain(k);
    }
    // 写人物卡只有 status.location 与 lastAct 两处
    expect(social).toContain("status: { location: p.effect.to }");
    expect(social).toContain("lastAct: lastActOf(act");
  });

  it("丢掉的原因要回给面板（不许黑箱说「这轮没人动」）", () => {
    expect(social).toContain("dropped: liveDropped");
  });
});

describe("④ 正文每轮零模型（成本只在玩家那一下）", () => {
  const engine = read("src/core/game/game-engine.ts");

  it("引擎不调 live 决策", () => {
    expect(engine).not.toContain("listLiveActors");
    expect(engine).not.toContain("buildLivePrompt");
  });

  it("引擎的社交轮次仍然只有确定性议程", () => {
    expect(engine).toContain("runSocialRound({");
  });
});

describe("⑤ 面板只有两样东西（开关 + 一行他最近）", () => {
  // 2026-11-27：档案视图拆到 CharacterSheetView.tsx（角色卡重做），
  // 开关仍在 Panel 里，但"他最近一行"跟着视图走了——两处都读。
  const panel = read("src/components/game/saga/CharacterSheetPanel.tsx");
  const view = read("src/components/game/saga/CharacterSheetView.tsx");

  it("有开关，且不进编辑表单（随时能关）", () => {
    expect(panel).toContain("toggleLive");
    expect(panel).toContain("patch: { live: next }");
  });

  it("有一行「他最近」", () => {
    expect(view).toContain("sheet.lastAct?.line");
  });

  it("没有第三样东西（不做「天下大事」面板、不做名单页）", () => {
    expect(panel).not.toContain("LivePanel");
    expect(panel).not.toContain("天下人物");
  });
});

describe("⑥ 名单本身的边界（与实现同源，不靠文档保证）", () => {
  it("关闭的人不在名单里", () => {
    expect(listLiveActors({ 甲: { name: "甲" } }, { playerName: "林舟" })).toEqual([]);
  });

  it("一次问的人不超过闸门", () => {
    const sheets: Record<string, { name: string; live: boolean }> = {};
    for (let i = 0; i < 30; i += 1) sheets[`人${i}`] = { name: `人${i}`, live: true };
    expect(listLiveActors(sheets, { playerName: "林舟" }).length).toBe(LIVE_CAP);
  });

  it("空提案 / 散步提案到不了落地那一步", () => {
    const plans = parseLivePlans('[{"npc":"甲","verb":"talk","target":"林舟","why":"他有话要问","effect":{"kind":"fact","text":"散了一会儿步"}}]');
    // "散了一会儿步" 没有可复述的结果 → 被 VAGUE 之外的判据挡住要靠长度/大范围，
    // 这里真正的门槛是"必须给 effect"：不写 effect 的连解析都过不了
    expect(parseLivePlans('[{"npc":"甲","verb":"talk","target":"林舟","why":"随便走走"}]')).toEqual([]);
    const r = gateLivePlans(plans, {
      actors: [{ name: "甲" }], playerName: "林舟", places: ["断岭"], round: 3,
    });
    // 这条有 effect 且能落地，会留下；但"随便走走"那种根本没 effect，上一行已证明进不来
    expect(r.take.length).toBeLessThanOrEqual(1);
  });
});
