/**
 * P0-a 群聊真能用 · 判别测试
 *
 * 用户点名要「玩家独有：开群聊阵盘并拉好友加入」。
 * 11-21 现状：社交面板能开群、落 group 线程，但 ChatCenter / chat 接口只认私聊 with，
 * 群点开发不出去——是空壳。本文件锁死群聊的三条契约。
 */
import { describe, it, expect } from "vitest";
import {
  openThread, pushOutgoing, appendNpcReply, normalizeThreads, type RemoteThread,
} from "./world-inbox";
import { pickGroupResponders, buildChatList } from "./world-chat";
import { mergeChats } from "./world-chat";

function groupThread(): RemoteThread {
  return openThread({
    kind: "group", with: "清河小筑", members: ["林舟", "苏绾", "陈伯"],
    from: "林舟", topic: "清河小筑", intent: "chat", round: 3, seed: 7,
  });
}

describe("pickGroupResponders：群里这一句谁来回", () => {
  it("被 @ 到的优先回，且最多 2 个（微信不会群里人人排队）", () => {
    const r = pickGroupResponders({
      candidates: ["林舟", "苏绾", "陈伯"], me: "林舟",
      text: "苏绾 陈伯 你们看这封信", seed: 7,
    });
    expect(r).toEqual(["苏绾", "陈伯"]);
  });

  it("玩家自己永远不回自己", () => {
    const r = pickGroupResponders({ candidates: ["林舟", "苏绾"], me: "林舟", text: "@林舟 你怎么看", seed: 7 });
    expect(r).not.toContain("林舟");
    expect(r).toContain("苏绾");
  });

  it("没人被 @ 时确定性挑 2 人：同一句同一个群每次一样", () => {
    const a = pickGroupResponders({ candidates: ["林舟", "苏绾", "陈伯"], me: "林舟", text: "都到齐了吗", seed: 7 });
    const b = pickGroupResponders({ candidates: ["林舟", "苏绾", "陈伯"], me: "林舟", text: "都到齐了吗", seed: 7 });
    expect(a).toEqual(b);
    expect(a.length).toBe(2);
    expect(a.every((n) => n !== "林舟")).toBe(true);
  });

  it("群里只有玩家一人时不硬凑人回", () => {
    expect(pickGroupResponders({ candidates: ["林舟"], me: "林舟", text: "自言自语", seed: 7 })).toEqual([]);
  });
});

describe("群聊线程：发了要有回、历史一条不丢、列表认得出", () => {
  it("玩家发一句 + 两人各回一句，三条都在同一条群线程里", () => {
    let t = pushOutgoing(groupThread(), { text: "这封信谁见过", round: 4, from: "林舟", seed: 7, by: "player" });
    const who = pickGroupResponders({ candidates: ["苏绾", "陈伯"], me: "林舟", text: "这封信谁见过", seed: 7 });
    expect(who.length).toBe(2);
    for (const n of who) {
      t = appendNpcReply(t, { texts: [`${n}：我没见过。`], round: 4, seed: 7, from: n });
    }
    expect(t.messages).toHaveLength(3);
    expect(t.kind).toBe("group");
    expect(t.messages.map((m) => m.from)).toEqual(expect.arrayContaining(["林舟", ...who]));
  });

  it("群会话在列表里是 group、显示群名、可发", () => {
    const t = pushOutgoing(groupThread(), { text: "都来了吧", round: 4, from: "林舟", seed: 7, by: "player" });
    const row = buildChatList({ threads: [t], me: "林舟" }).at(0)!;
    expect(row.kind).toBe("group");
    expect(row.title).toBe("清河小筑");
    expect(row.canSend).toBe(true);
  });

  it("只有群里的人才看得到这段（别人之间的群不进我的列表）", () => {
    const t = pushOutgoing(groupThread(), { text: "密谋", round: 4, from: "林舟", seed: 7, by: "player" });
    expect(buildChatList({ threads: [t], me: "林舟" })).toHaveLength(1);
    expect(buildChatList({ threads: [t], me: " outsiders " })).toHaveLength(0);
  });

  it("群历史经 normalize 不丢（存档刷新后还在）", () => {
    const t = pushOutgoing(groupThread(), { text: "第一句", round: 4, from: "林舟", seed: 7, by: "player" });
    const restored = normalizeThreads([t]);
    expect(restored[0].messages[0].text).toBe("第一句");
    expect(restored[0].members).toEqual(expect.arrayContaining(["林舟", "苏绾", "陈伯"]));
  });
});

describe("群聊接线闸门：chat 接口必须认 groupId / 群线程", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(__dirname, "../../..");

  it("/api/game/world/chat 必须有群分支（不能只认私聊 with）", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/world/chat/route.ts"), "utf8");
    expect(src, "chat 接口要能从线程里识别 group").toMatch(/kind\s*===\s*["']group["']/);
    expect(src, "chat 接口要用 pickGroupResponders 挑回话的人").toMatch(/pickGroupResponders/);
  });

  it("ChatCenter 群会话要按群发，不能当私聊丢给一个 NPC", () => {
    const src = fs.readFileSync(path.join(root, "src/components/game/saga/ChatCenter.tsx"), "utf8");
    expect(src, "前端要知道当前会话是不是群").toMatch(/kind\s*===\s*["']group["']/);
    // 2026-12-08：发送逻辑抽到 send() 内，群名变量是 targetPeer（不再是 active）；
    // 钉住「群分支必须带 group 字段」这个行为契约即可，不绑变量名。
    expect(src, "发消息要带群名").toMatch(/group:\s*targetPeer/);
  });
});
