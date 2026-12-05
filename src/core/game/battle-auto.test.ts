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
