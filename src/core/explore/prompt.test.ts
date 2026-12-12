import { describe, expect, it } from "vitest";
import {
  buildCardRepairMessages,
  buildExploreMessages,
  buildExploreSystemPrompt,
  needsCardFormatRepair,
} from "./prompt";
import { CARD_FORMAT_CONTRACT } from "./prompt";

describe("探讨模式提示词：自由讨论 + 资产缺口 + 短格式契约", () => {
  it("每个话题都有可选讨论角度，且只出现一份 ADOPT 输出格式", () => {
    const steps = ["opening", "worldview", "power_system", "map", "free_talk"] as const;
    for (const step of steps) {
      const prompt = buildExploreSystemPrompt(undefined, [], step);
      expect(prompt).toContain("【可选讨论角度】");
      expect(prompt).toContain("<ADOPT title=");
      expect(prompt.match(/【卡片格式——机器只认这一种/g)).toHaveLength(1);
      expect(prompt).toContain("禁止把卡片放进 Markdown 引用块");
    }
  });

  it("每轮必须出卡，但先理解用户话语、不强制按步骤", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("先理解作者这句话想解决什么");
    expect(prompt).toContain("每一轮回复都必须带 1 张以上标准卡");
    expect(prompt).toContain("不要用提问代替出卡");
    expect(prompt).not.toContain("一开口就给 <ADOPT> 卡");
    expect(prompt).not.toContain("每轮必出卡");
  });

  it("信息不足时给方向卡，不出空卡", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("信息不足时给“方向卡/候选卡”");
    expect(prompt).toContain("不要只问问题、不要输出空卡");
  });

  it("用户点名几张就给几张，5 张就 5 张", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("作者点名要几张就给几张");
    expect(prompt).toContain("他说 5 张就给 5 张");
    expect(prompt).toContain("不要说“最多三张”，也不要少给");
  });

  it("话题决定卡类型：说规则只出规则卡，说人物才出人物卡", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("【话题 → 卡类型：作者聊什么，就出什么卡】");
    expect(prompt).toContain("聊世界规则、铁律、运转法则、禁忌、因果、灵气、资源规则 → 只出 kind=\"world\" 的规则卡");
    expect(prompt).toContain("聊某个人物、出身、性格、关系 → 只出 kind=\"character\"");
    expect(prompt).toContain("卡的类型错了，比不出卡更糟");
  });

  it("卡是主体：正文最多两句，不复述卡，先卡后文", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("铁律：每一轮都必须出卡");
    expect(prompt).toContain("正文最多 2 句、合计不超过 60 字");
    expect(prompt).toContain("顺序：先出卡");
    expect(prompt).toContain("不要复述卡的内容");
  });

  it("没收下的卡视为不采用：不重复推、不换皮再推", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("上一批卡没被收下＝不采用");
    expect(prompt).toContain("不要重复相同标题、相同思路，也不要换个说法再推一遍");
    expect(prompt).toContain("只有他明确说“改 / 换 / 重做 / 再来几张”时");
  });

  it("已采纳设定进入提示词，步骤标签不会丢", () => {
    const prompt = buildExploreSystemPrompt(undefined, [
      { id: "a1", step: "power_system", title: "借寿", content: "每次借力消耗一年寿命。", timestamp: 1 },
    ], "power_system");
    expect(prompt).toContain("借寿");
    expect(prompt).toContain("每次借力消耗一年寿命");
    expect(prompt).toContain("力量体系");
  });

  it("历史里的 ADOPT 与引用骨架会被洗掉，用户消息原样保留", () => {
    const messages = buildExploreMessages(undefined, [], "opening", [
      { role: "agent", content: "> <ADOPT title=\"旧卡\" kind=\"world\">这是一段旧卡片正文，足够长。</ADOPT>\n>\n我们继续聊。" },
      { role: "user", content: "> 这是用户自己写的引用，不能删" },
    ], "新的想法");
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain("我们继续聊");
    expect(assistant?.content).not.toContain("ADOPT");
    expect(assistant?.content).not.toMatch(/^\s*>\s*$/m);
    const user = messages.filter((m) => m.role === "user")[0];
    expect(user.content).toContain("这是用户自己写的引用");
  });
});

describe("格式修复触发条件", () => {
  it("只有显式 ADOPT 且零卡、未中断时才修复", () => {
    expect(needsCardFormatRepair("<ADOPT title=\"坏\">", 0, false)).toBe(true);
    expect(needsCardFormatRepair("普通正文", 0, false)).toBe(false);
    expect(needsCardFormatRepair("<ADOPT title=\"好\">", 2, false)).toBe(false);
    expect(needsCardFormatRepair("<ADOPT title=\"断\">", 0, true)).toBe(false);
  });

  it("修复消息只要求重出卡，不要求第二轮闲聊", () => {
    const messages = buildCardRepairMessages("<ADOPT title=\"坏\">", "power_system");
    expect(messages).toHaveLength(2);
    expect(messages[0].content).toContain(CARD_FORMAT_CONTRACT);
    expect(messages[0].content).toContain("不要解释");
    expect(messages[1].content).toContain("<ADOPT");
  });
});
