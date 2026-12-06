import { describe, expect, it } from "vitest";
import { detectAutoBattle } from "./battle-auto";

describe("detectAutoBattle —— 正文里谁打起来就接谁", () => {
  it("玩家在场：玩家 vs 目标", () => {
    expect(detectAutoBattle({
      narrative: "樊斯瑞拔刀，与沈重战作一团。",
      actionType: "custom",
      actionText: "拔刀砍他",
      playAsName: "樊斯瑞",
      target: "沈重",
      knownNames: ["樊斯瑞", "沈重"],
    })).toEqual({ left: "樊斯瑞", right: "沈重" });
  });

  it("玩家不在场：正文里同时出现的两个有名者自动接战", () => {
    expect(detectAutoBattle({
      narrative: "沈重与谢孤鸣在巷口交手，刀气纵横。",
      playAsName: "陈九澜",
      knownNames: ["沈重", "谢孤鸣", "陈九澜"],
    })).toEqual({ left: "沈重", right: "谢孤鸣" });
  });

  it("只提了一个人 / 没有战斗语汇 → 不触发", () => {
    expect(detectAutoBattle({
      narrative: "沈重独自坐在窗边喝茶。",
      knownNames: ["沈重", "谢孤鸣"],
    })).toBeNull();
    expect(detectAutoBattle({
      narrative: "沈重和谢孤鸣在茶楼聊了很久。",
      knownNames: ["沈重", "谢孤鸣"],
    })).toBeNull();
  });

  it("泛称/称号不参战（店小二 / 将军 / 小丁）", () => {
    expect(detectAutoBattle({
      narrative: "店小二与将军在门口打起来，小丁在旁边看着。",
      knownNames: ["店小二", "将军", "小丁", "沈重"],
    })).toBeNull();
  });

  it("只是远处听到周恒、灰狼并未交战：不能把两个被提及的人拼成战斗", () => {
    const narrative = "东边传来周恒的嗓音。灰狼在溪边停下，回头看了一眼，转身钻进密林。";
    expect(detectAutoBattle({
      narrative,
      actionType: "custom",
      actionText: "它若扑上来，我就迎着它的咽喉刺过去；它若带路，我就跟着它。",
      knownNames: ["周恒", "灰狼"],
    })).toBeNull();
  });

  it("没有主角名时，明确写了两人交手仍可接战", () => {
    expect(detectAutoBattle({
      narrative: "沈重与谢孤鸣在巷口交手，刀气纵横。",
      knownNames: ["沈重", "谢孤鸣"],
    })).toEqual({ left: "沈重", right: "谢孤鸣" });
  });

  it("否定出手 + 仅观察身边 NPC：不能随便拼出玩家 vs 苏晚晴", () => {
    expect(detectAutoBattle({
      narrative: "你按住短匕，贴着树干观察苏晚晴。远处传来脚步声，两个追兵正往这边搜。",
      actionType: "custom",
      actionText: "我示意苏晚晴躲到树后，自己按住腰间短匕，先看清来人是谁；对方不靠近，我就不主动出手。",
      playAsName: "沈砚",
      knownNames: ["沈砚", "苏晚晴", "周恒"],
    })).toBeNull();
  });

  it("“若周恒动手，我就刺向周恒”整句是预案，不能删一半后当成已攻击", () => {
    expect(detectAutoBattle({
      narrative: "周恒站在前方，没有再靠近。你按住短匕，等待时机。",
      actionType: "custom",
      actionText: "若周恒敢动手，我就刺向周恒，然后带苏晚晴离开。",
      playAsName: "沈砚",
      knownNames: ["沈砚", "周恒", "苏晚晴"],
    })).toBeNull();
  });

  it("自定义攻击文本里点名周恒：正文只用“你”也能推断玩家 vs 周恒", () => {
    expect(detectAutoBattle({
      narrative: "你握紧枯枝冲出去，刺向周恒。他反手扣住你的手腕。",
      actionType: "custom",
      actionText: "我握紧枯枝冲出去，刺向周恒握剑的手腕。",
      playAsName: "沈砚",
      knownNames: ["沈砚", "周恒", "苏晚晴"],
    })).toEqual({ left: "沈砚", right: "周恒" });
  });

  it("点“切磋”也算明确交手意图，目标从行动文本补齐", () => {
    expect(detectAutoBattle({
      narrative: "你抱拳示意，周恒拔剑应战。",
      actionType: "custom",
      actionText: "想与周恒切磋，点到为止",
      playAsName: "沈砚",
      knownNames: ["沈砚", "周恒"],
    })).toEqual({ left: "沈砚", right: "周恒" });
  });

  it("玩家写了攻击动作但正文没写战斗词：仍按玩家 vs 目标接", () => {
    expect(detectAutoBattle({
      narrative: "沈重侧身避开，顺手扣住他的腕子。",
      actionType: "combat",
      actionText: "我一拳打向他",
      playAsName: "樊斯瑞",
      target: "沈重",
      knownNames: ["樊斯瑞", "沈重"],
    })).toEqual({ left: "樊斯瑞", right: "沈重" });
  });
});
