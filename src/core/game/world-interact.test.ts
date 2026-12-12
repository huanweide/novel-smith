import { describe, expect, it } from "vitest";
import {
  buildInteractSettlePrompt,
  buildInteractTurnPrompt,
  INTERACT_TOPICS,
  normalizeInteractScenes,
  parseInteractSettleAnswer,
  parseInteractTurnAnswer,
} from "./world-interact";
import { parseExtensions, serializeExtensions } from "./session-extensions";

describe("world-interact", () => {
  it("normalizes scenes and clamps caps & relationDelta", () => {
    const raw = [
      null,
      { id: "", with: "周捕头" },
      {
        id: "sc_1",
        with: "周捕头",
        topic: "切磋",
        startedRound: 3,
        status: "settled",
        turns: [
          { id: "t1", by: "player", text: "请周捕头指点两招", round: 3 },
          { id: "t2", by: "npc", text: "拔刀出鞘半寸：你且站稳了。", round: 3 },
          { by: "npc", text: "" },
        ],
        verdict: {
          outcome: "accepted",
          summary: "切磋三合，各有收获",
          npcClosing: "不错，底盘稳了不少。",
          relationDelta: 99,
          bondChange: { kind: "comrade", action: "set" },
          settledAtRound: 3,
          settledBy: "player_confirm",
        },
      },
      // duplicate id ignored
      { id: "sc_1", with: "周捕头", topic: "重复", turns: [] },
    ];
    const scenes = normalizeInteractScenes(raw);
    expect(scenes).toHaveLength(1);
    expect(scenes[0].turns).toHaveLength(2);
    expect(scenes[0].verdict?.relationDelta).toBe(15);
    expect(scenes[0].verdict?.bondChange).toEqual({ kind: "comrade", action: "set" });
  });

  it("keeps old saves compatible in session-extensions", () => {
    const oldExt = parseExtensions(null);
    expect(oldExt.interactScenes).toBeUndefined();
    const serialized = serializeExtensions(oldExt);
    expect("interactScenes" in serialized).toBe(false);
  });

  it("builds turn & settle prompts with process and conditions", () => {
    expect(INTERACT_TOPICS.length).toBeGreaterThanOrEqual(5);
    const turnP = buildInteractTurnPrompt({
      playerName: "沈砚",
      targetName: "周捕头",
      topic: "求取名分",
      coLocated: true,
      place: "城西渡口",
      relationLevel: 12,
      bondLabel: "相识",
      linkStateLabel: "已通",
      personality: "铁面重义",
      turns: [{ id: "t1", by: "player", text: "我想拜入你门下学刀", round: 4 }],
      playerInput: "我愿先替你查清矿道失踪案",
      round: 4,
    });
    expect(turnP.system).toContain("周捕头");
    expect(turnP.user).toContain("城西渡口");
    expect(turnP.user).toContain("我想拜入你门下学刀");

    const settleP = buildInteractSettlePrompt({
      playerName: "沈砚",
      targetName: "周捕头",
      topic: "求取名分",
      coLocated: true,
      relationLevel: 12,
      bondLabel: "相识",
      linkStateLabel: "已通",
      turns: [{ id: "t1", by: "player", text: "我想拜入你门下学刀", round: 4 }],
      round: 4,
      settledBy: "auto_exit",
    });
    expect(settleP.user).toContain("auto_exit");
    expect(settleP.system).toContain("互动过程");
  });

  it("parses fenced JSON turn & settle responses safely", () => {
    const fencedTurn = [
      "```json",
      JSON.stringify({
        reply: "周捕头收刀归鞘，点头道：好，你既有这份胆识，我便认下你这个记名弟子。",
        readyToSettle: true,
        verdict: {
          outcome: "accepted",
          summary: "周捕头答应收你为徒",
          relationDelta: 22,
          bondChange: { kind: "master", action: "set" },
          handoffToStory: "明日卯时到矿道口领第一课",
        },
      }),
      "```",
    ].join("\n");

    const parsedTurn = parseInteractTurnAnswer(fencedTurn, 5);
    expect(parsedTurn.readyToSettle).toBe(true);
    expect(parsedTurn.verdict?.settledBy).toBe("npc_conclude");
    expect(parsedTurn.verdict?.relationDelta).toBe(15);
    expect(parsedTurn.verdict?.bondChange).toEqual({ kind: "master", action: "set" });

    const brokenSettle = parseInteractSettleAnswer("不是JSON", 6, "auto_exit");
    expect(brokenSettle.outcome).toBe("unresolved");
    expect(brokenSettle.settledBy).toBe("auto_exit");
    expect(brokenSettle.settledAtRound).toBe(6);
  });
});
