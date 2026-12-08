import { describe, expect, it } from "vitest";
import { recordAcquaintResult, requestGuard } from "./world-contacts";
import { applyChatDelta } from "./chat-delta";
import { applyNpcMessages, capNpcMessages, parseRelayBatchAnswer } from "./world-relay";
import { deriveDrives } from "./world-drive";
import { runSocialRound } from "./world-social-round";

describe("Phase 3: stranger gate, acquaint cooldown & NPC relay", () => {
  it("recordAcquaintResult 拒绝后进入冷却，冷却期满允许再试；通过后变为 accepted", () => {
    const refused = recordAcquaintResult([], {
      from: "主角",
      to: "沈青",
      accept: false,
      round: 4,
      cooldownRounds: 3,
    });
    expect(refused.link.status).toBe("refused");
    expect(refused.link.cooldownUntil).toBe(7);

    const blocked = requestGuard(refused.links, { from: "主角", to: "沈青", round: 5 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("冷却");

    const allowedAgain = requestGuard(refused.links, { from: "主角", to: "沈青", round: 7 });
    expect(allowedAgain.allowed).toBe(true);

    const accepted = recordAcquaintResult(refused.links, {
      from: "主角",
      to: "沈青",
      accept: true,
      round: 7,
    });
    expect(accepted.link.status).toBe("accepted");
    expect(accepted.link.cooldownUntil).toBeUndefined();
  });

  it("capNpcMessages 限流每人每拍 <=2 条且过滤泛称；applyNpcMessages 写 heard 与 rumor 事件", () => {
    const capped = capNpcMessages(
      [
        { from: "林舟", to: "甲", what: "第一条", round: 5 },
        { from: "林舟", to: "乙", what: "第二条", round: 5 },
        { from: "林舟", to: "丙", what: "第三条超限", round: 5 },
        { from: "店小二", to: "甲", what: "泛称不发", round: 5 },
      ],
      2
    );
    expect(capped).toHaveLength(2);

    const applied = applyNpcMessages({ messages: capped, round: 5, seed: 1 });
    expect(applied.heard).toHaveLength(1);
    expect(applied.heard[0].name).toBe("林舟");
    expect(applied.events).toHaveLength(2);
    expect(applied.events[0].kind).toBe("rumor");
    expect(applied.events[0].knownBy).toEqual(["林舟", "甲"]);
  });

  it("parseRelayBatchAnswer 容错解析围栏 JSON", () => {
    const msgs = parseRelayBatchAnswer('```json\n[{"from":"苏绾","to":"苏父","what":"那人狂妄得很"}]\n```', 6);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].to).toBe("苏父");
  });

  it("NPC 主动向玩家递帖每拍全图 <=2 个", () => {
    const res = runSocialRound({
      round: 2,
      seed: 1,
      playerName: "主角",
      here: "客栈",
      people: ["甲某", "乙某", "丙某", "丁某"],
      placeOf: () => "客栈",
      bonds: [
        { a: "甲某", b: "主角", bond: "ally" },
        { a: "乙某", b: "主角", bond: "ally" },
        { a: "丙某", b: "主角", bond: "ally" },
        { a: "丁某", b: "主角", bond: "ally" },
      ],
      budget: { perNpcPerRound: 1, globalPerRound: 6, perKindPerRound: 4 },
    });
    const befriends = res.towardPlayer.filter((t) => t.verb === "befriend");
    expect(befriends.length).toBeLessThanOrEqual(2);
  });
});

describe("Phase 4: confide & rumor-driven drives", () => {
  it("chat-delta confide 校验泛称并产出 confides", () => {
    const r = applyChatDelta({
      delta: {
        mood: "愤恨",
        toward: -6,
        confide: [
          { name: "苏父", what: "主角当众羞辱了我" },
          { name: "店小二", what: "泛称应被拒" },
        ],
      },
      speaker: "苏绾",
      viewer: "主角",
      round: 8,
      seed: 1,
    });
    expect(r.confides).toEqual([{ to: "苏父", what: "主角当众羞辱了我" }]);
    expect(r.rejected.some((x) => x.item.startsWith("confide:店小二"))).toBe(true);
  });

  it("deriveDrives 读取 rumor 事件为知情者派生提防/问责动机", () => {
    const drives = deriveDrives({
      people: ["苏父", "路人甲", "主角"],
      playerName: "主角",
      npcEvents: [
        {
          id: "ev-rumor-1",
          line: "苏绾托人带话给苏父：「主角当众羞辱了我」",
          kind: "rumor",
          who: ["苏绾", "苏父"],
          knownBy: ["苏绾", "苏父"],
          round: 8,
          weight: "notable",
        },
      ],
      round: 9,
      seed: 1,
    });
    const dadDrive = drives.find((d) => d.actor === "苏父");
    expect(dadDrive).toBeDefined();
    expect(dadDrive?.target).toBe("主角");
    expect(dadDrive?.reason).toContain("听说");
    expect(drives.find((d) => d.actor === "路人甲")).toBeUndefined();
  });
});
