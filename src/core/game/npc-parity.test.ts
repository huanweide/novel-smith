import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SOCIAL_VERBS, SOCIAL_VERB_LIST } from "./world-social";
import { LIVE_VERBS } from "./world-live";
import { AGENDA_KINDS, AGENDA_LABEL } from "./world-agents";
import { BASE_VERBS } from "./verbs";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * NPC = 玩家（2026-11-27 用户口径）。
 *
 * 用户原话：「npc 等同于玩家，npc 拥有玩家一样的接口、一样的能力、一样的事情，
 * 所以根本不需要多做。npc = 玩家。npc 自然可以做任何事情，偷窃杀人都很正常。」
 *
 * 当时的实情：玩家有 kill/steal（BASE_VERBS + 自由输入），NPC 的动作表里一个都没有；
 * 更要命的是引擎里有一句 `.filter((e) => e.actor === playerName)` ——
 * NPC 起的跨轮动作**结算不到自己头上**，他下杀手、送礼、结交，全停在计划里。
 * 「NPC 和玩家用同一套接口」于是只剩一句口号。
 *
 * 这组断言钉的是"同权"这件事本身，不是某个功能：
 *   · 同一张动作表（玩家的手 = NPC 的手）；
 *   · 同一个结算入口（PendingAction → advanceActions）；
 *   · 同一个后果（markDead，玩家杀与 NPC 杀没有两套）。
 */
describe("NPC 与玩家同权：动作表", () => {
  it("「下手」是共用动词——玩家面板与 NPC 自主都能选", () => {
    expect(SOCIAL_VERBS.kill).toBeTruthy();
    expect(SOCIAL_VERBS.kill.actionKind).toBe("kill");
    expect(SOCIAL_VERB_LIST.some((v) => v.id === "kill")).toBe(true);
    expect(LIVE_VERBS).toContain("kill");
  });

  it("玩家侧本来就有 kill / steal（自由模式的手）", () => {
    expect(Object.keys(BASE_VERBS)).toEqual(expect.arrayContaining(["kill", "steal"]));
  });

  it("NPC 议程里也有「要命」，不是只有玩家能起杀心", () => {
    expect(AGENDA_KINDS).toContain("kill");
    expect(AGENDA_LABEL.kill).toBe("要命");
  });
});

describe("NPC 与玩家同权：结算", () => {
  const engine = read("src/core/game/game-engine.ts");

  it("不再把 NPC 的动作过滤掉（原来的 .filter(actor === playerName) 是断点）", () => {
    expect(engine).not.toContain(
      'settledSince(extBefore.actions || [], mergedActions || []).filter((e) => e.actor === playerName)'
    );
    // 保留玩家那一路（扣物/写"你"的行），另外分出一路给 NPC
    expect(engine).toContain("const settledActs = settledAll.filter((e) => e.actor === playerName);");
    expect(engine).toContain("for (const e of settledAll) {");
  });

  it("NPC 杀人走同一个 markDead，事件只记在凶手名下（玩家不知道）", () => {
    expect(engine).toContain("const npcKilled: Array<{ by: string; victim: string; place: string }> = [];");
    // 死人这件事走同一个 markDead（2026-11-27 夜：名单可能来自前传快照，卡还不存在，所以兜一层 { name }）
    expect(engine).toMatch(/sheetsMap\[k\.victim\] = markDead\(sheetsMap\[k\.victim\]/);
    expect(engine).toContain("knownBy: [k.by] as string[]");
  });

  it("名单上的人先有卡——卡是地基，他的行动才有地方写", () => {
    // 真机踩到：角色卡接口的名单是**当场合成**的，库里常常只有玩家一张，
    // 于是全世界只有玩家在过日子。所以名单要连前传快照一起读，并且真建卡。
    expect(engine).toContain("sourceSnapshot: true");
    expect(engine).toContain("if (!sheetsMap[who]) {");
    expect(engine).toContain("const roster: Record<string, Record<string, any>> = { ...sheetsMap };");
  });

  it("NPC 的跨轮动作也进同一张 PendingAction 表（议程接口里起手）", () => {
    const route = read("src/app/api/game/world/thread/route.ts");
    expect(route).toContain('if (a.kind === "kill" && a.target && a.target !== me)');
    expect(route).toContain('kind: "kill",');
    expect(route).toContain("npcActions");
  });
});
