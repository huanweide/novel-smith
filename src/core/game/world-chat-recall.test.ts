import { describe, expect, it } from "vitest";
import { memoFromDelta } from "./world-chat";
import { buildChatRecallBlock, buildUndercurrentsBlock } from "./world-chat-recall";
import { activeHeat, activeMood, applyChatDelta, normalizeMoods, setMood } from "./chat-delta";
import { lastKnownPlaceOf } from "./world-memory";
import { runSocialRound } from "./world-social-round";
import { deriveDrives } from "./world-drive";
import { normalizeThreads } from "./world-inbox";

describe("Phase 1: memoFromDelta & buildChatRecallBlock", () => {
  it("memoFromDelta 三态：无有效增量返回 null / 闲聊返回 minor / 约定或大变动返回 notable", () => {
    expect(memoFromDelta({ speaker: "林舟", viewer: "主角", round: 3, delta: { mood: "平静" }, toward: 0 })).toBeNull();

    const minor = memoFromDelta({
      speaker: "林舟",
      viewer: "主角",
      round: 4,
      threadId: "t1",
      delta: { toward: 2, share: { line: "今天风大" } },
      toward: 2,
    });
    expect(minor?.weight).toBe("minor");
    expect(minor?.fact).toContain("今天风大");

    const notable = memoFromDelta({
      speaker: "林舟",
      viewer: "主角",
      round: 5,
      threadId: "t1",
      delta: { promise: { what: "三日后渡口见", dueRound: 8 }, toward: -6 },
      toward: -6,
    });
    expect(notable?.weight).toBe("notable");
    expect(notable?.fact).toContain("三日后渡口见");
  });

  it("buildChatRecallBlock 遵守 <=400 字硬预算且优先保留未了约定与共同经历", () => {
    const longEvents = Array.from({ length: 12 }, (_, i) => ({
      id: `ev-${i}`,
      line: `第${i}件很长的传音对话内容_${"长".repeat(40)}`,
      kind: "talk" as const,
      who: [`角色${i % 4}`, "主角"],
      knownBy: [`角色${i % 4}`, "主角"],
      round: i + 1,
      weight: "notable" as const,
    }));
    const block = buildChatRecallBlock({
      events: longEvents,
      promises: [
        {
          id: "p1",
          by: "角色0",
          to: "主角",
          what: "渡口交付密信",
          madeRound: 2,
          dueRound: 6,
          status: "open",
          condition: {},
          knownBy: ["角色0", "主角"],
        },
      ],
      memos: [
        { id: "m1", npc: "角色1", threadId: "t1", round: 5, fact: "提及北境异动", weight: "notable" },
      ],
      names: ["角色0", "角色1", "角色2", "角色3"],
      playerName: "主角",
      round: 5,
    });
    expect(block.length).toBeLessThanOrEqual(480);
    expect(block).toContain("未了约定");
    expect(block).toContain("渡口交付密信");
  });

  it("刚聊完的 thread 对话（含 minor memo）立刻被主剧情召回，且同主题重复约定就地更新防堆叠", () => {
    const recalled = buildChatRecallBlock({
      threads: [
        {
          id: "t-zhou",
          kind: "dm",
          with: "周捕头",
          members: ["主角", "周捕头"],
          topic: "借刀",
          intent: "chat",
          status: "open",
          openedRound: 1,
          lastRound: 1,
          turns: 1,
          resolved: false,
          messages: [
            { id: "m1", from: "主角", round: 1, text: "渡口见，把你的青锋剑借我防身", by: "player" },
            { id: "m2", from: "周捕头", round: 1, text: "你要剑防身，我便给你。", by: "npc" },
          ],
        },
      ],
      memos: [
        { id: "memo-1", npc: "周捕头", threadId: "t-zhou", round: 1, fact: "与主角谈话：态度+2", weight: "minor" },
      ],
      names: ["周捕头"],
      playerName: "主角",
      round: 1,
    });
    expect(recalled).toContain("【刚聊完】");
    expect(recalled).toContain("周捕头");
    expect(recalled).toContain("青锋剑");

    const r1 = applyChatDelta({
      delta: { mood: "警惕", toward: 1, promise: { what: "带人前往城西矿道口", dueRound: 5 } },
      speaker: "周捕头",
      viewer: "主角",
      round: 1,
      seed: 1,
    });
    const r2 = applyChatDelta({
      delta: { mood: "警惕", toward: 1, promise: { what: "带人前往城西矿道口查探", dueRound: 6 } },
      speaker: "周捕头",
      viewer: "主角",
      round: 2,
      seed: 1,
      promises: r1.promises,
    });
    expect(r2.promises).toHaveLength(1);
    expect(r2.promises[0].what).toBe("带人前往城西矿道口查探");
    expect(r2.promises[0].dueRound).toBe(6);
  });

  it("彻底禁模板进气泡：talk 进 pendingInbound、不听自己事件、旧模板过滤、resolve_promise 自然反悔", () => {
    const drives = deriveDrives({
      people: ["周捕头", "主角"],
      playerName: "主角",
      events: [{ text: "周捕头在矿道闭门不出，谁也不见", place: "矿道", round: 2 }],
      round: 3,
      seed: 1,
    });
    expect(drives.find((d) => d.actor === "周捕头" && d.motive === "curiosity")).toBeUndefined();

    const sr = runSocialRound({
      round: 3,
      seed: 1,
      playerName: "主角",
      here: "城西",
      people: ["周捕头"],
      placeOf: () => "城西",
      links: [{ id: "主角|周捕头", a: "主角", b: "周捕头", status: "accepted", requestedBy: "主角", round: 1, ticket: "传音符" }],
      events: [{ text: "城西渡口今夜戒严", place: "城西", round: 3 }],
    });
    expect(sr.threads).toHaveLength(0);
    expect(sr.pendingInbound?.some((x) => x.from === "周捕头" && !x.delivered)).toBe(true);

    const cleaned = normalizeThreads([
      {
        id: "t1",
        kind: "dm",
        with: "周捕头",
        messages: [
          { id: "1", from: "周捕头", round: 1, text: "渡口西头见", by: "npc" },
          { id: "2", from: "周捕头", round: 3, text: "听说了「周捕头在矿道闭门不出」，想弄明白", by: "npc" },
        ],
      },
    ]);
    expect(cleaned[0].messages).toHaveLength(1);
    expect(cleaned[0].messages[0].text).toBe("渡口西头见");

    const p1 = applyChatDelta({
      delta: { mood: "警惕", toward: 1, promise: { what: "借青锋剑防身", dueRound: 5 } },
      speaker: "周捕头",
      viewer: "主角",
      round: 1,
      seed: 1,
    });
    const p2 = applyChatDelta({
      delta: { mood: "冷淡", toward: -1, resolve_promise: { what: "青锋剑", status: "cancelled" } },
      speaker: "周捕头",
      viewer: "主角",
      round: 2,
      seed: 1,
      promises: p1.promises,
    });
    expect(p2.promises[0].status).toBe("broken");
  });
});

describe("Phase 2: anger / silent / lastKnownPlaceOf / grudge routing", () => {
  it("anger 写入 heat 并放宽至 8 轮衰减；silent 给出理由且不吞掉", () => {
    const r = applyChatDelta({
      delta: { mood: "暴怒", toward: -8, anger: 9, silent: "不想再听你废话" },
      speaker: "苏绾",
      viewer: "主角",
      round: 10,
      seed: 1,
    });
    expect(r.anger).toBe(9);
    expect(r.silent).toBe(true);
    expect(r.silentReason).toBe("不想再听你废话");
    expect(r.toward).toBe(-8);
    expect(activeHeat(r.moods, "苏绾", 17)).toBe(9);
    expect(activeMood(r.moods, "苏绾", 17)).toBe("暴怒");
    expect(activeMood(r.moods, "苏绾", 19)).toBe("");

    // 老存档兼容：无 heat 字段
    const legacy = normalizeMoods([{ name: "老黄", mood: "烦躁", round: 5 }]);
    expect(legacy[0]?.heat).toBeUndefined();
    expect(activeMood(legacy, "老黄", 7)).toBe("烦躁");
    expect(activeMood(legacy, "老黄", 9)).toBe("");

    const m2 = setMood(undefined, { name: "A", mood: "冷", round: 1, heat: 3 });
    expect(activeMood(m2, "A", 4)).toBe("冷");
    expect(activeMood(m2, "A", 5)).toBe("");
  });

  it("lastKnownPlaceOf 从 move 事件恢复异地位置", () => {
    const place = lastKnownPlaceOf(
      [
        { id: "e1", line: "苏绾到了青州渡口", kind: "move", who: ["苏绾"], knownBy: ["苏绾"], round: 4, weight: "minor" },
      ],
      "苏绾"
    );
    expect(place).toBe("青州渡口");
  });

  it("grudge 三态分流 + 高压情境候场", () => {
    // ① 同地普通紧张度 -> hostile intent
    const samePlace = runSocialRound({
      round: 5,
      seed: 1,
      playerName: "主角",
      here: "客栈",
      people: ["仇人甲"],
      placeOf: () => "客栈",
      grudges: [{ npc: "仇人甲", heat: 8, round: 5 }],
      worldContext: { inBattle: false, tension: "low" },
    });
    expect(samePlace.intents?.some((i) => i.actor === "仇人甲" && i.kind === "hostile" && !i.staged)).toBe(true);

    // ② 同地大战高压 -> 候场转化而非取消
    const highTension = runSocialRound({
      round: 5,
      seed: 1,
      playerName: "主角",
      here: "客栈",
      people: ["仇人甲"],
      placeOf: () => "客栈",
      grudges: [{ npc: "仇人甲", heat: 8, round: 5 }],
      worldContext: { inBattle: true, tension: "high" },
    });
    expect(highTension.intents?.some((i) => i.actor === "仇人甲" && i.kind === "hostile" && i.staged)).toBe(true);

    // ③ 异地知情 -> 派 travel 赶路
    const remoteInformed = runSocialRound({
      round: 5,
      seed: 1,
      playerName: "主角",
      here: "客栈",
      people: ["仇人乙"],
      placeOf: (n) => (n === "仇人乙" ? "青州" : "客栈"),
      links: [{ id: "主角|仇人乙", a: "主角", b: "仇人乙", status: "accepted", requestedBy: "主角", round: 1, ticket: "传音符" }],
      grudges: [{ npc: "仇人乙", heat: 7, round: 5 }],
    });
    expect(remoteInformed.actions.some((a) => a.actor === "仇人乙" && a.kind === "travel" && a.status === "waiting")).toBe(true);
    expect(remoteInformed.intents?.some((i) => i.actor === "仇人乙" && i.kind === "travel")).toBe(true);

    // ④ 异地不知情 -> 打听下落（防瞬移）
    const remoteBlind = runSocialRound({
      round: 5,
      seed: 1,
      playerName: "主角",
      here: "客栈",
      people: ["仇人丙"],
      placeOf: (n) => (n === "仇人丙" ? "青州" : "客栈"),
      grudges: [{ npc: "仇人丙", heat: 7, round: 5 }],
    });
    expect(remoteBlind.actions.some((a) => a.actor === "仇人丙" && a.kind === "travel")).toBe(false);
    expect(remoteBlind.intents?.some((i) => i.actor === "仇人丙" && i.kind === "inquire")).toBe(true);

    const uc = buildUndercurrentsBlock({ intents: highTension.intents, actions: remoteInformed.actions, round: 5 });
    expect(uc).toContain("候场");
    expect(uc.length).toBeLessThanOrEqual(200);
  });
});
