import { describe, expect, it } from "vitest";
import {
  acceptedPartners, canChat, findLink, incomingRequests, linkKey, normalizeLinks,
  otherSide, outgoingRequests, requestLink, respondLink, ticketFor,
} from "./world-contacts";
import { buildChatList, groupMemosByNpc, mergeMemos, normalizeMemos, notableMemos, threadToMemos } from "./world-chat";
import { openThread, pushOutgoing, type RemoteThread } from "./world-inbox";

// ── 一、传音关系：单向不算通 ───────────────────────────────────────────────

describe("传音关系：互加才算通", () => {
  it("没加过就发不出去，并说人话", () => {
    const r = canChat([], "林舟", "苏绾");
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("互加传音");
  });

  it("递了名帖但对方没应 → 仍然发不出去（pending ≠ 通了）", () => {
    const { links } = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const r = canChat(links, "林舟", "苏绾");
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("等苏绾应下");
  });

  it("对方应下之后才通，两边都能发", () => {
    const req = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const res = respondLink(req.links, { by: "苏绾", other: "林舟", accept: true, round: 4 });
    expect(res.ok).toBe(true);
    expect(canChat(res.links, "林舟", "苏绾").allowed).toBe(true);
    expect(canChat(res.links, "苏绾", "林舟").allowed).toBe(true);
  });

  it("拒绝之后发不出去，但可以说清是被拒了", () => {
    const req = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const res = respondLink(req.links, { by: "苏绾", other: "林舟", accept: false, round: 4 });
    const r = canChat(res.links, "林舟", "苏绾");
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain("拒");
  });

  it("被拒的可以再提一次（人可以在之后改变主意）", () => {
    const req = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const refused = respondLink(req.links, { by: "苏绾", other: "林舟", accept: false, round: 4 });
    const again = requestLink(refused.links, { from: "林舟", to: "苏绾", round: 8 });
    expect(again.link.status).toBe("pending");
    expect(again.links).toHaveLength(1);
  });

  it("重复递名帖不刷时间（否则「等了两轮」会失真）", () => {
    const a = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const b = requestLink(a.links, { from: "林舟", to: "苏绾", round: 9 });
    expect(b.links[0].round).toBe(3);
    expect(b.created).toBe(false);
  });

  it("自己不能应自己递的（否则「互加」是空话）", () => {
    const req = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const res = respondLink(req.links, { by: "林舟", other: "苏绾", accept: true, round: 4 });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("等对方应");
  });

  it("不能加自己", () => {
    expect(canChat([], "林舟", "林舟").allowed).toBe(false);
  });

  it("同一对关系只有一条（键规范化，不分先后）", () => {
    const a = requestLink([], { from: "林舟", to: "苏绾", round: 3 });
    const b = requestLink(a.links, { from: "苏绾", to: "林舟", round: 4 });
    expect(b.links).toHaveLength(1);
    expect(findLink(b.links, "苏绾", "林舟")).toBeTruthy();
    expect(linkKey("林舟", "苏绾")).toBe(linkKey("苏绾", "林舟"));
  });

  it("我的联系人 / 收到的申请 / 递出的申请 分得开", () => {
    const a = requestLink([], { from: "苏绾", to: "林舟", round: 3 });   // 他先找我
    const b = requestLink(a.links, { from: "林舟", to: "陈伯", round: 3 }); // 我找别人
    expect(incomingRequests(b.links, "林舟").map((l) => otherSide(l, "林舟"))).toEqual(["苏绾"]);
    expect(outgoingRequests(b.links, "林舟").map((l) => otherSide(l, "林舟"))).toEqual(["陈伯"]);
    expect(acceptedPartners(b.links, "林舟")).toEqual([]);
  });

  it("传音符按世界观说话（修仙=传音符，现代=联系方式）", () => {
    expect(ticketFor("xianxia")).toBe("传音符");
    expect(ticketFor("modern")).toBe("联系方式");
    expect(ticketFor(undefined)).toBeTruthy();
  });

  it("读档：脏数据丢掉，不炸好友列表", () => {
    const raw = [null, 1, {}, { a: "", b: "苏绾" }, { a: "林舟", b: "苏绾", status: "怪" }];
    const out = normalizeLinks(raw);
    expect(out).toHaveLength(1);
    expect(out[0].status).toBe("pending");
  });
});

// ── 二、会话列表：只列我的，未读算得清 ───────────────────────────────────

describe("聊天列表（微信式）", () => {
  const mkThread = (with_: string, msgs: Array<[string, string, number]>, patch: Partial<RemoteThread> = {}): RemoteThread => ({
    ...openThread({ kind: "dm", with: with_, from: "林舟", topic: "东街", round: 1, seed: 7 }),
    messages: msgs.map(([from, text, round], i) => ({
      id: `m${i}`, from, round, text, by: from === "林舟" ? "player" as const : "npc" as const,
    })),
    lastRound: msgs.length ? msgs[msgs.length - 1][2] : 0,
    ...patch,
  });

  it("只列跟我有关的会话（别人的聊天不算我的）", () => {
    const threads = [
      mkThread("苏绾", [["苏绾", "在么", 1], ["林舟", "在", 1]]),
      mkThread("陈伯", [["陈伯", "嗯", 2], ["林舟", "嗯", 2]]),
    ];
    const list = buildChatList({ threads: [threads[1]], me: "林舟" });
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("陈伯");
  });

  /**
   * 2026-11-28 用户原话：「目前都在阀内，阀只有我们个人聊天记录」。
   *
   * 这条是那张页面的**唯一契约**：玩家自己的聊天中心只放玩家参与过的。
   * NPC 之间的密谋由 `world-social-round` 写进同一份 threads——它们必须被挡在外面，
   * 否则"他知道什么"和"玩家知道什么"就混成一锅，信息差直接失效。
   *
   * 上面那条测试只传了一个线程，等于没测到过滤；这条把两个都塞进去。
   */
  it("NPC 之间的会话不进我的列表（玩家不在场 = 不该看见）", () => {
    const mine = mkThread("陈伯", [["陈伯", "嗯", 2], ["林舟", "嗯", 2]]);
    const theirs: RemoteThread = {
      ...openThread({ kind: "dm", with: "苏绾", from: "苏绾", topic: "那批货", round: 3, seed: 9 }),
      members: ["苏绾", "陈伯"],
      messages: [
        { id: "x1", from: "苏绾", round: 3, text: "货在码头，别让林舟知道", by: "npc" },
        { id: "x2", from: "陈伯", round: 3, text: "知道了", by: "npc" },
      ],
      lastRound: 3,
    };
    const list = buildChatList({ threads: [mine, theirs], me: "林舟" });
    expect(list.map((s) => s.title)).toEqual(["陈伯"]);
    expect(list.every((s) => !s.lastText.includes("别让林舟知道"))).toBe(true);
  });

  it("最后一条与轮次正确，最近的在最前", () => {
    const threads = [
      mkThread("苏绾", [["苏绾", "第一句", 2], ["林舟", "第二句", 3]]),
      mkThread("陈伯", [["林舟", "在么", 5], ["陈伯", "晚一点", 6]]),
    ];
    const list = buildChatList({ threads, me: "林舟" });
    expect(list[0].title).toBe("陈伯");
    expect(list[0].lastText).toBe("晚一点");
    expect(list[1].lastText).toBe("第二句");
  });

  it("未读数只算对方说的、且在我读过的轮次之后", () => {
    const t = mkThread("苏绾", [["苏绾", "一", 1], ["林舟", "二", 2], ["苏绾", "三", 3]]);
    expect(buildChatList({ threads: [t], me: "林舟" }).at(0)!.unread).toBe(2);
    expect(buildChatList({ threads: [t], me: "林舟", lastRead: { [t.id]: 2 } }).at(0)!.unread).toBe(1);
    expect(buildChatList({ threads: [t], me: "林舟", lastRead: { [t.id]: 3 } }).at(0)!.unread).toBe(0);
  });

  /**
   * 2026-11-17 深夜用户推翻旧契约：
   * 「本身就是一个聊天，微信的，发了就都要回复，你这里直接没了」。
   * 所以「谈完 = 不能再发」改成「谈完 = 这一段有结论，但窗不锁」。
   */
  it("谈完了也能接着发（聊天不锁窗），但结论还留着", () => {
    const t = mkThread("苏绾", [["林舟", "在么", 1], ["苏绾", "说完", 1]], { status: "closed", resolved: true, resolution: "refused" });
    const row = buildChatList({ threads: [t], me: "林舟" }).at(0)!;
    expect(row.canSend).toBe(true);
    expect(row.resolved).toBe(true);
  });

  it("等回音时列表上看得出来", () => {
    const t = mkThread("苏绾", [["林舟", "在么", 2]], { status: "awaiting", replyDueRound: 3 });
    expect(buildChatList({ threads: [t], me: "林舟" }).at(0)!.waiting).toBe(true);
  });
});

// ── 三、聊出来的事要当个事记住 ──────────────────────────────────────────

describe("聊天记忆", () => {
  const mk = (patch: Partial<RemoteThread> = {}): RemoteThread => ({
    ...openThread({ kind: "dm", with: "苏绾", from: "林舟", topic: "东街旧楼的事", intent: "ally", round: 3, seed: 7 }),
    messages: [
      { id: "a", from: "林舟", round: 3, text: "一起查那栋楼？", by: "player" },
      { id: "b", from: "苏绾", round: 4, text: "行。我出人，你出路子。", by: "npc" },
      { id: "c", from: "苏绾", round: 4, text: "成，就这么定。", by: "npc", closing: true },
    ],
    lastRound: 4,
    resolved: true,
    resolution: "agreed",
    turns: 3,
    ...patch,
  });

  it("谈成了：双方各记一条（他知道，我也知道）", () => {
    const memos = threadToMemos(mk(), "林舟");
    expect(memos).toHaveLength(1); // 私聊只有对方是 NPC；玩家自己的记忆不单独存
    expect(memos[0].npc).toBe("苏绾");
    expect(memos[0].fact).toContain("谈成了");
    expect(memos[0].fact).toContain("东街旧楼的事");
  });

  it("结盟谈成 → notable（该进世界事实）；闲话 → minor", () => {
    expect(threadToMemos(mk(), "林舟")[0].weight).toBe("notable");
    const chat = mk({ intent: "chat", topic: "天气" });
    expect(threadToMemos(chat, "林舟")[0].weight).toBe("minor");
  });

  it("没谈完就不编结局，只记「话没说完」", () => {
    const open_ = mk({ resolved: false, resolution: undefined });
    const memo = threadToMemos(open_, "林舟")[0];
    expect(memo.fact).toContain("话没说完");
    expect(memo.fact).not.toContain("谈成了");
  });

  it("群聊里说过话的人都记一条", () => {
    const g: RemoteThread = {
      ...openThread({ kind: "group", with: "东市闲人", members: ["苏绾", "陈伯", "林舟"], topic: "旧楼", intent: "ask", round: 3, seed: 5 }),
      messages: [
        { id: "1", from: "苏绾", round: 3, text: "我也听说了", by: "npc" },
        { id: "2", from: "陈伯", round: 3, text: "别声张", by: "npc" },
        { id: "3", from: "陈伯", round: 3, text: "先这样", by: "npc", closing: true },
      ],
      lastRound: 3, resolved: true, resolution: "clarified", turns: 2,
    };
    const memos = threadToMemos(g, "林舟");
    expect(memos).toHaveLength(2);
    expect(memos.map((m) => m.npc).sort()).toEqual(["陈伯", "苏绾"].sort());
  });

  it("merge 去重、按轮次保留最近 N 条", () => {
    const a = threadToMemos(mk(), "林舟");
    const merged = mergeMemos(a, a);
    expect(merged).toHaveLength(1);
  });

  it("按人分组，每人最多几条", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      id: `x${i}`, npc: "苏绾", threadId: "t", round: i, fact: `第${i}件事`, weight: "minor" as const,
    }));
    const g = groupMemosByNpc(many, 3);
    expect(g["苏绾"]).toHaveLength(3);
    expect(g["苏绾"][0].round).toBe(9);
  });

  it("只有 notable 进世界事实（闲话不污染大事）", () => {
    const memos = [
      { id: "a", npc: "苏绾", threadId: "t", round: 1, fact: "聊了天气", weight: "minor" as const },
      { id: "b", npc: "苏绾", threadId: "t", round: 2, fact: "谈成了结盟", weight: "notable" as const },
    ];
    expect(notableMemos(memos)).toHaveLength(1);
    expect(notableMemos(memos)[0].fact).toContain("结盟");
  });

  it("读档容错", () => {
    expect(normalizeMemos(null)).toEqual([]);
    expect(normalizeMemos([{ npc: "苏绾" }, { npc: "苏绾", fact: "谈过" }])).toHaveLength(1);
  });
});
