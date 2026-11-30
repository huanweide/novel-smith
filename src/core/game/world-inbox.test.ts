import { describe, expect, it } from "vitest";
import {
  AGENDA_LABEL, DEFAULT_AGENT_BUDGET, deriveAgendas, describeAgenda,
  isInboundToPlayer, normalizeBudget, planAgentRound, type NpcAgenda,
} from "./world-agents";
import {
  MAX_EXCHANGES_PER_THREAD, advanceThreads, appendNpcReply, describeThread, inboundThread,
  normalizeThreads, openThread, pushOutgoing, skipReply, speakingAvailability,
  type RemoteThread,
} from "./world-inbox";

// ── 一、配额：用户点名「不能全部执行，比如一回合全在偷东西」 ────────────────

describe("NPC 议程配额：一回合干不了那么多事", () => {
  const agendas: NpcAgenda[] = [
    { id: "a1", npc: "苏绾", kind: "meet", target: "林舟", place: "东市", dueRound: 4, status: "intent", reason: "有事要说" },
    { id: "a2", npc: "苏绾", kind: "scheme", target: "陈伯", place: "东市", dueRound: 4, status: "intent", reason: "旧账" },
    { id: "a3", npc: "陈伯", kind: "scheme", target: "苏绾", place: "东市", dueRound: 4, status: "intent", reason: "旧账" },
    { id: "a4", npc: "阿七", kind: "gift", target: "苏绾", place: "码头", dueRound: 4, status: "intent", reason: "欠人情" },
  ];

  it("默认：一个 NPC 一回合只推进一件", () => {
    const r = planAgentRound({ agendas, round: 4 });
    expect(r.act.filter((a) => a.npc === "苏绾")).toHaveLength(1);
  });

  it("同类动作一回合最多一件：不许「一回合全在偷东西」", () => {
    const two: NpcAgenda[] = [
      { id: "s1", npc: "苏绾", kind: "scheme", target: "陈伯", place: "东市", dueRound: 4, status: "intent", reason: "旧账" },
      { id: "s2", npc: "阿七", kind: "scheme", target: "陈伯", place: "码头", dueRound: 4, status: "intent", reason: "旧账" },
    ];
    const r = planAgentRound({ agendas: two, round: 4 });
    expect(r.act.filter((a) => a.kind === "scheme")).toHaveLength(1);
    expect(r.notes.some((n) => n.includes("额度用完了"))).toBe(true);
  });

  it("全场一回合上限 3：人再多也只动三件", () => {
    const kinds = ["meet", "scheme", "chat", "admire", "ally", "gift", "travel", "trade"] as const;
    const many: NpcAgenda[] = kinds.map((k, i) => ({
      id: `x${i}`, npc: `人${i}`, kind: k, target: "林舟",
      place: "东市", dueRound: 4, status: "intent" as const, reason: "有事",
    }));
    const r = planAgentRound({ agendas: many, round: 4 });
    expect(r.act).toHaveLength(DEFAULT_AGENT_BUDGET.globalPerRound);
    expect(r.hold).toHaveLength(5);
  });

  it("被配额压住的不是删掉：下一回合还在，还能动", () => {
    const r = planAgentRound({ agendas, round: 4 });
    expect(r.hold.length).toBeGreaterThan(0);
    expect(r.hold.every((a) => a.status === "intent")).toBe(true);
  });

  it("已经做过的不会再做一遍（防同一件事反复推进）", () => {
    const r = planAgentRound({ agendas: [agendas[0]], round: 4, alreadyActedIds: ["a1"] });
    expect(r.act).toHaveLength(0);
  });

  it("预算可以调，但被夹在合理区间（不能调成「一回合天下大乱」）", () => {
    expect(normalizeBudget({ globalPerRound: 999 }).globalPerRound).toBeLessThanOrEqual(8);
    expect(normalizeBudget({ perNpcPerRound: 0 }).perNpcPerRound).toBeGreaterThanOrEqual(1);
    expect(normalizeBudget(null).globalPerRound).toBe(3);
  });
});

// ── 二、有目的才动：说不出理由就安静 ─────────────────────────────────────

describe("议程派生：动机只能从已发生的事与已有关系里长", () => {
  it("结怨深 → 图谋，理由里点名结怨谁", () => {
    const list = deriveAgendas({
      people: ["苏绾", "陈伯"], places: ["东市"], playerName: "林舟",
      relations: [{ a: "苏绾", b: "陈伯", level: -62 }],
      round: 3, seed: 9,
    });
    const scheme = list.find((a) => a.kind === "scheme");
    expect(scheme).toBeTruthy();
    expect(scheme!.target).toBe("陈伯");
    expect(scheme!.reason).toContain("结怨");
  });

  it("交情深 → 亲近/结盟/送礼 之一，不会去图谋", () => {
    const list = deriveAgendas({
      people: ["苏绾", "阿七"], places: ["东市"], playerName: "林舟",
      relations: [{ a: "苏绾", b: "阿七", level: 55 }],
      round: 3, seed: 9,
    });
    const a = list.find((x) => x.npc === "苏绾");
    expect(["admire", "ally", "gift"]).toContain(a!.kind);
  });

  it("什么都没有 → 不派生（宁可安静，也不编动机）", () => {
    expect(deriveAgendas({
      people: ["苏绾"], places: [], playerName: "林舟", round: 3, seed: 1,
    })).toHaveLength(0);
  });

  it("主角不会被当成 NPC 派活", () => {
    const list = deriveAgendas({
      people: ["林舟", "苏绾"], places: ["东市"], playerName: "林舟",
      relations: [{ a: "林舟", b: "苏绾", level: -80 }],
      round: 3, seed: 1,
    });
    expect(list.every((a) => a.npc !== "林舟")).toBe(true);
  });

  it("确定性：同一世界跑两次，逐字段全等（可回放核对）", () => {
    const input = {
      people: ["苏绾", "陈伯", "阿七"], places: ["东市", "码头"],
      playerName: "林舟", round: 5, seed: 77,
      relations: [{ a: "苏绾", b: "陈伯", level: -40 }],
    };
    expect(JSON.stringify(deriveAgendas(input))).toBe(JSON.stringify(deriveAgendas(input)));
  });

  it("议程能念成人话，不吐枚举", () => {
    const s = describeAgenda({
      id: "a", npc: "苏绾", kind: "scheme", target: "陈伯", place: "东市",
      dueRound: 4, status: "intent", reason: "旧账",
    });
    expect(s).toContain("苏绾");
    expect(s).not.toContain("scheme");
  });

  it("图谋不会先给玩家打招呼；说话/约见/亲近/送礼 才会主动找上来", () => {
    const base = { id: "a", npc: "苏绾", place: "东市", dueRound: 4, status: "intent" as const, reason: "x" };
    expect(isInboundToPlayer({ ...base, kind: "scheme", target: "林舟" }, "林舟")).toBe(false);
    expect(isInboundToPlayer({ ...base, kind: "chat", target: "林舟" }, "林舟")).toBe(true);
    expect(isInboundToPlayer({ ...base, kind: "chat", target: "陈伯" }, "林舟")).toBe(false);
  });

  it("枚举中文说法齐全（面板不出现英文键）", () => {
    // 9 种：2026-11-27 加了 kill（要命）——NPC 和玩家一样能下杀手
    expect(Object.keys(AGENDA_LABEL)).toHaveLength(9);
    expect(AGENDA_LABEL.kill).toBe("要命");
    expect(Object.values(AGENDA_LABEL).every((v) => /[\u4e00-\u9fa5]/.test(v))).toBe(true);
  });
});

// ── 三、往来：一次谈完 ─────────────────────────────────────────────────

describe("往来：一回合把一件事说完，不拖回合", () => {
  const mk = (intent: "ask" | "ally" | "meet" | "scheme" = "ask") =>
    openThread({ kind: "dm", with: "苏绾", topic: "东街旧楼的事", intent, round: 3, seed: 11 });

  it("刚开的线程是 open，还没消息", () => {
    const t = mk();
    expect(t.status).toBe("open");
    expect(t.messages).toHaveLength(0);
    expect(t.resolved).toBe(false);
  });

  it("发出去 → awaiting，下一轮才接（等待是真的）", () => {
    const t = pushOutgoing(mk(), { text: "东街那事，你听说没有？", round: 3, from: "林舟", seed: 11 });
    expect(t.status).toBe("awaiting");
    expect(t.replyDueRound).toBe(4);
    // 同一轮里不会回
    const same = advanceThreads([t], { round: 3, seed: 11, playerName: "林舟" });
    expect(same.fresh).toHaveLength(0);
  });

  it("到了下一轮：一次说完（多说几句 + 收尾定论），但不锁窗", () => {
    const t = pushOutgoing(mk("ask"), { text: "东街那事，你听说没有？", round: 3, from: "林舟", seed: 11 });
    const r = advanceThreads([t], { round: 4, seed: 11, playerName: "林舟" });
    expect(r.fresh.length).toBeGreaterThanOrEqual(2);
    expect(r.threads[0].resolved).toBe(true);
    // 2026-11-17 深夜：谈完不再锁窗（用户："发了就都要回复，你这里直接没了"）
    expect(r.threads[0].status).toBe("open");
    expect(r.closed).toHaveLength(1);
    // 有一句是"收尾"的那句
    expect(r.threads[0].messages.some((m) => m.closing)).toBe(true);
  });

  it("结盟要把条件掰扯清楚才结束：至少三轮内容，且结局明确", () => {
    const t = pushOutgoing(mk("ally"), { text: "一起做这件事？", round: 3, from: "林舟", seed: 11 });
    const r = advanceThreads([t], { round: 4, seed: 11, playerName: "林舟" });
    const th = r.threads[0];
    expect(th.turns).toBeGreaterThanOrEqual(3);
    expect(["agreed", "refused", "clarified"]).toContain(th.resolution);
    expect(th.resolved).toBe(true);
    // 条件/代价这类内容必须出现，不能只有"好啊"两个字
    expect(th.messages.map((m) => m.text).join("")).toMatch(/条件|出人|代价|各取所需|不替人白干|丑话/);
  });

  it("不会拖回合：不会出现「聊了五轮还没说完」", () => {
    let t: RemoteThread = pushOutgoing(mk("ally"), { text: "结盟", round: 3, from: "林舟", seed: 11 });
    let guard = 0;
    while (!t.resolved && guard < 10) {
      const r = advanceThreads([t], { round: 4 + guard, seed: 11, playerName: "林舟" });
      t = r.threads[0];
      guard += 1;
    }
    // 最多两次推进（第一次就基本谈完），绝不是十次
    expect(guard).toBeLessThanOrEqual(2);
    expect(t.resolved).toBe(true);
  });

  it("单次往来的句子数有硬上限（防止绕圈）", () => {
    const t = pushOutgoing(mk("ally"), { text: "结盟", round: 3, from: "林舟", seed: 11 });
    const r = advanceThreads([t], { round: 4, seed: 11, playerName: "林舟" });
    expect(r.threads[0].turns).toBeLessThanOrEqual(MAX_EXCHANGES_PER_THREAD);
  });

  it("一回合最多推进两个线程（不能全部一起动）", () => {
    const a = pushOutgoing(mk(), { text: "一", round: 3, from: "林舟", seed: 11 });
    const b = pushOutgoing(openThread({ kind: "dm", with: "陈伯", topic: "码头", round: 3, seed: 12 }), { text: "二", round: 3, from: "林舟", seed: 12 });
    const c = pushOutgoing(openThread({ kind: "dm", with: "阿七", topic: "货", round: 3, seed: 13 }), { text: "三", round: 3, from: "林舟", seed: 13 });
    const r = advanceThreads([a, b, c], { round: 4, seed: 11, playerName: "林舟" });
    expect(r.threads.filter((t) => t.status === "awaiting")).toHaveLength(1);
  });

  it("群聊会自生长：一个人回完，另一个人自己接一句", () => {
    const g = openThread({ kind: "group", with: "东市闲人", members: ["苏绾", "陈伯", "阿七"], topic: "旧楼", intent: "ask", round: 3, seed: 2 });
    const t = pushOutgoing(g, { text: "昨晚的事，谁看见了？", round: 3, from: "林舟", seed: 2 });
    const r = advanceThreads([t], { round: 4, seed: 2, playerName: "林舟" });
    expect(r.fresh.some((f) => f.kind === "ambient")).toBe(true);
    const speakers = r.fresh.filter((f) => f.kind !== "ambient").map((f) => f.npc);
    expect(new Set(speakers).size).toBeGreaterThanOrEqual(1);
  });
});

// ── 四、可以不回：人可以不答，NPC 也可以 ────────────────────────────────

describe("不回是合法行为：玩家可以不理，NPC 也可以不回", () => {
  it("玩家不回：线程挂着，不算谈完", () => {
    const t = openThread({ kind: "dm", with: "苏绾", topic: "东街", round: 3, seed: 11 });
    const s = skipReply(t, 3);
    expect(s.resolved).toBe(false);
    expect(s.idleRounds).toBe(1);
  });

  it("玩家连着不理三次，这事就搁下了（世界不替你惦记）", () => {
    let t = openThread({ kind: "dm", with: "苏绾", topic: "东街", round: 3, seed: 11 });
    for (let i = 0; i < 3; i++) t = skipReply(t, 3 + i);
    // 搁置只是记一句，不封窗：想再说照样能说
    expect(t.status).toBe("open");
    expect(t.resolved).toBe(false);
    expect(t.silenceReason).toContain("搁下");
  });

  it("NPC 有图谋在身时不回话（怕留把柄），并且给得出理由", () => {
    const t = pushOutgoing(
      openThread({ kind: "dm", with: "苏绾", topic: "东街", round: 3, seed: 11 }),
      { text: "在么", round: 3, from: "林舟", seed: 11 }
    );
    const avail = speakingAvailability({
      agendaOf: (npc) => npc === "苏绾"
        ? { id: "a", npc: "苏绾", kind: "scheme", target: "陈伯", place: "东市", dueRound: 4, status: "intent", reason: "旧账" }
        : undefined,
    });
    const r = advanceThreads([t], { round: 4, seed: 11, playerName: "林舟", available: avail });
    expect(r.fresh).toHaveLength(1);
    expect(r.fresh[0].kind).toBe("silent");
    expect(r.silences[0].reason).toMatch(/没|不/);
    // 没回 ≠ 谈完：线程还在等，且推到下一轮
    expect(r.threads[0].resolved).toBe(false);
    expect(r.threads[0].status).toBe("awaiting");
    expect(r.threads[0].replyDueRound).toBe(5);
  });

  it("身处危险时也不回", () => {
    const t = pushOutgoing(
      openThread({ kind: "dm", with: "陈伯", topic: "码头", round: 3, seed: 12 }),
      { text: "在么", round: 3, from: "林舟", seed: 12 }
    );
    const avail = speakingAvailability({ inDanger: (npc) => npc === "陈伯" });
    const r = advanceThreads([t], { round: 4, seed: 12, playerName: "林舟", available: avail });
    expect(r.fresh[0].kind).toBe("silent");
  });

  it("没图谋的人正常回（不能人人都不理你）", () => {
    const t = pushOutgoing(
      openThread({ kind: "dm", with: "阿七", topic: "货", round: 3, seed: 13 }),
      { text: "货到了么", round: 3, from: "林舟", seed: 13 }
    );
    const avail = speakingAvailability({ agendaOf: () => undefined });
    const r = advanceThreads([t], { round: 4, seed: 13, playerName: "林舟", available: avail });
    expect(r.fresh[0].kind).not.toBe("silent");
  });
});

// ── 五、NPC 主动找上来 ─────────────────────────────────────────────────

describe("NPC 主动发消息", () => {
  it("线程一开就是 open，带第一条话，且意图正确", () => {
    const th = inboundThread(
      { id: "a", npc: "苏绾", kind: "meet", target: "林舟", place: "东市", dueRound: 5, status: "done", reason: "有话当面说" },
      { round: 5, seed: 3, playerName: "林舟" }
    );
    expect(th.status).toBe("open");
    expect(th.intent).toBe("meet");
    expect(th.messages).toHaveLength(1);
    expect(th.messages[0].by).toBe("npc");
  });

  it("等待与沉默都说人话（界面不出现 awaiting / silent）", () => {
    const t = pushOutgoing(
      openThread({ kind: "dm", with: "苏绾", topic: "东街", round: 3, seed: 11 }),
      { text: "在么", round: 3, from: "林舟", seed: 11 }
    );
    expect(describeThread(t)).toContain("等他接");
    expect(describeThread(t)).not.toContain("awaiting");
    expect(describeThread({ ...t, resolved: true, resolution: "agreed" })).toContain("谈成了");
  });

  it("确定性：同输入两次，逐字段全等", () => {
    const run = () => {
      const t = pushOutgoing(
        openThread({ kind: "dm", with: "苏绾", topic: "东街", intent: "ally", round: 3, seed: 11 }),
        { text: "结盟", round: 3, from: "林舟", seed: 11 }
      );
      return JSON.stringify(advanceThreads([t], { round: 4, seed: 11, playerName: "林舟" }));
    };
    expect(run()).toBe(run());
  });
});

// ── 六、读档：脏数据不能把面板炸掉 ───────────────────────────────────────

describe("线程账本规范化", () => {
  it("乱七八糟的存档读进来只是被丢掉，不抛异常", () => {
    const raw = [null, 1, "x", {}, { id: "ok", with: "苏绾", status: "怪状态", messages: [{ text: "在么", from: "苏绾" }] }];
    const out = normalizeThreads(raw);
    expect(out).toHaveLength(1);
    expect(out[0].status).toBe("open");
    expect(out[0].intent).toBe("chat");
    expect(out[0].messages[0].text).toBe("在么");
  });

  it("非数组直接给空账本", () => {
    expect(normalizeThreads(null)).toEqual([]);
  });

  it("消息只留最近 40 条，防止一条线程撑爆存档", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ text: `第${i}句`, from: "苏绾" }));
    expect(normalizeThreads([{ id: "a", with: "苏绾", messages: many }])[0].messages).toHaveLength(40);
  });
});

// ── 五、实时聊天：发了就回，谈完也不锁窗（2026-11-17 深夜用户定调） ──────────

describe("实时聊天：说出去就有回话，聊完还能接着聊", () => {
  it("模型写的几句按行落进会话，且不会把「名字：」重复写进气泡", () => {
    const t = openThread({ kind: "dm", with: "苏绾", topic: "照片", round: 3, seed: 11 });
    const r = appendNpcReply(t, {
      texts: ["苏绾：从哪儿翻出来的？", "「我自己去找。」", ""],
      round: 3,
      seed: 11,
    });
    expect(r.messages).toHaveLength(2);
    expect(r.messages[0].text).toBe("从哪儿翻出来的？");
    expect(r.messages[1].text).toBe("我自己去找。");
    expect(r.messages.every((m) => m.by === "npc")).toBe(true);
  });

  it("说完之后状态是 open，不是 closed（下次还能说）", () => {
    const t = openThread({ kind: "dm", with: "苏绾", topic: "照片", round: 3, seed: 11 });
    const r = appendNpcReply(t, { texts: ["知道了。"], round: 3, seed: 11 });
    expect(r.status).toBe("open");
  });

  it("已经 resolved 的会话，玩家再发一句照样发得出去（不锁窗）", () => {
    const t = openThread({ kind: "dm", with: "苏绾", topic: "照片", round: 3, seed: 11 });
    const done = appendNpcReply(t, { texts: ["说完了。"], round: 3, seed: 11 });
    expect(done.resolved).toBe(true);
    const again = pushOutgoing(done, { text: "还有一件事", round: 4, from: "林舟", seed: 11 });
    expect(again.messages).toHaveLength(done.messages.length + 1);
    expect(again.status).toBe("awaiting");
    // 上一段的结论翻篇，但历史一条不少
    expect(again.resolved).toBe(false);
  });

  it("closed 的会话也能被一句话重新打开（历史上从不丢）", () => {
    const t = { ...openThread({ kind: "dm", with: "苏绾", topic: "照片", round: 3, seed: 11 }), status: "closed" as const };
    const again = pushOutgoing(t, { text: "在吗", round: 5, from: "林舟", seed: 11 });
    expect(again.status).toBe("awaiting");
    expect(again.messages).toHaveLength(1);
  });
});

// ── 脏数据：同一线程 id 出现多条（2026-11-23 真机抓到 5 份副本） ──────────────
//
// 成因：两个人几乎同时给同一个人递话，openThread 的 id 是确定性哈希，
// 各自 append 时对方那条还没落库，于是同一 id 进了数组两次；再写回就翻倍。
// 不改这一层，聊天列表就会出现同一个人的好几条并行记录（"聊天记录分裂"）。
describe("normalizeThreads 按 id 去重", () => {
  it("同一 id 出现多次只留消息最全的那条", () => {
    const base = openThread({ kind: "dm", with: "苏绾", topic: "渡口", round: 1, seed: 7 });
    const fuller = appendNpcReply(base, { texts: ["我知道"], round: 2, seed: 7, from: "苏绾" });
    const raw = [base, base, fuller, base];
    const out = normalizeThreads(raw);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe(base.id);
    expect(out[0].messages.length).toBe(fuller.messages.length);
  });

  it("不同 id 的线程一条不少", () => {
    const a = openThread({ kind: "dm", with: "苏绾", topic: "渡口", round: 1, seed: 7 });
    const b = openThread({ kind: "dm", with: "陈伯", topic: "哨上", round: 1, seed: 9 });
    expect(normalizeThreads([a, b, a])).toHaveLength(2);
  });
});
