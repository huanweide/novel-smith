/**
 * P0-b 判别测试：NPC ↔ NPC 传音的台词必须是人话，不是动机模板
 */
import { describe, it, expect } from "vitest";
import { openThread, pushOutgoing } from "./world-inbox";
import {
  collectNpcSpeech, applySpeechRewrites, speechPrompt, parseSpeechLines,
} from "./world-npc-speech";

function withNpcWords(): ReturnType<typeof openThread> {
  const t = openThread({
    kind: "dm", with: "苏绾", from: "林舟", members: ["林舟", "苏绾"],
    topic: "旧事", intent: "chat", round: 3, seed: 5,
  });
  let x = pushOutgoing(t, { text: "老朋友了，该说句话", round: 3, from: "林舟", seed: 5, by: "npc" });
  x = pushOutgoing(x, { text: "有人照应着总是好的", round: 4, from: "苏绾", seed: 5, by: "npc" });
  return x;
}

describe("collectNpcSpeech：只挑本轮新增的 NPC 话", () => {
  it("只认 by=npc 且 round=本轮，历史与他人玩家话不碰", () => {
    const t = withNpcWords();
    expect(collectNpcSpeech([t], 4, "你")).toHaveLength(1);
    expect(collectNpcSpeech([t], 4, "你")[0].seedText).toBe("有人照应着总是好的");
    expect(collectNpcSpeech([t], 5, "你")).toHaveLength(0);
  });

  it("to 取群/私聊里的对方，不把自己算进去", () => {
    const t = withNpcWords();
    const [target] = collectNpcSpeech([t], 4, "你");
    expect(target.from).toBe("苏绾");
    expect(target.to).toBe("林舟");
  });
});

describe("applySpeechRewrites：按 id 换文本，失败原样保留", () => {
  it("只换给出的那一条，其它消息一字不动", () => {
    const t = withNpcWords();
    const [target] = collectNpcSpeech([t], 4, "你");
    const next = applySpeechRewrites([t], [{ messageId: target.messageId, text: "昨天那事儿，你想起来了？" }]);
    expect(next[0].messages[0].text).toBe("老朋友了，该说句话");
    expect(next[0].messages[1].text).toBe("昨天那事儿，你想起来了？");
  });

  it("空重写不改变任何东西（模型没写就不动旧账）", () => {
    const t = withNpcWords();
    expect(applySpeechRewrites([t], [])[0].messages.map((m) => m.text))
      .toEqual(t.messages.map((m) => m.text));
  });
});

describe("批量提示与解析：行数对齐，不让模型多写少写", () => {
  it("提示里带原意与角色名，明确不许加前缀", () => {
    const t = withNpcWords();
    const targets = collectNpcSpeech([t], 4, "你");
    const prompt = speechPrompt(targets, "修仙传音");
    expect(prompt).toContain("苏绾");
    expect(prompt).toContain("林舟");
    expect(prompt).toContain("不许加名字前缀");
  });

  it("模型按行输出被对齐回消息 id，多余行丢掉", () => {
    const t = withNpcWords();
    const targets = collectNpcSpeech([t], 4, "你");
    const parsed = parseSpeechLines("1. 昨天那事儿？\n2. 多写的这句不算", targets);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].text).toBe("昨天那事儿？");
    expect(parsed[0].messageId).toBe(targets[0].messageId);
  });
});

describe("P0-b 接线闸门：social step 必须真的调模型写台词", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(__dirname, "../../..");

  it("social route 的 step 走 collectNpcSpeech → completeText → applySpeechRewrites", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/world/social/route.ts"), "utf8");
    expect(src).toMatch(/collectNpcSpeech/);
    expect(src).toMatch(/completeText\(/);
    expect(src).toMatch(/applySpeechRewrites/);
    // 顺序：先收集再重写再落库（persist 在重写之后）
    expect(src.indexOf("collectNpcSpeech")).toBeLessThan(src.indexOf("applySpeechRewrites"));
  });
});
