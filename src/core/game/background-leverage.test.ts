import { describe, expect, it } from "vitest";
import { buildBackgroundLeverage } from "./background-leverage";

describe("buildBackgroundLeverage —— 背景是硬事实，不是冷冰冰的概率", () => {
  it("皇子对平民：身份压制 +30，不受待见只扣 6，仍有 85% 下限", () => {
    const r = buildBackgroundLeverage({
      player: {
        role: "皇子",
        title: "三皇子",
        background: "生母早逝，不受待见，但仍是皇室血脉。",
        status: { hp: 12, spirit: 20, injury: "旧伤" },
      },
      target: { name: "王二", role: "平民", faction: "无门无派" },
      targetName: "王二",
      actionType: "custom",
      actionText: "让他跪下回话",
    });
    expect(r.value).toBe(24); // +30 身份 -6 不受待见
    expect(r.floor).toBe(85);
    expect(r.reasons.join(" ")).toContain("皇室身份");
    expect(r.reasons.join(" ")).toContain("身份仍在");
    // 日常社交不因 hp 12 / 旧伤扣分
    expect(r.reasons.join(" ")).not.toContain("带伤");
  });

  it("皇子对掌门：身份略高但不再是一边倒，不设下限", () => {
    const r = buildBackgroundLeverage({
      player: { role: "皇子", title: "三皇子" },
      target: { name: "柳掌门", role: "掌门", faction: "青云宗" },
      actionType: "custom",
      actionText: "请他让路",
    });
    expect(r.value).toBe(8);
    expect(r.floor).toBeUndefined();
  });

  it("平民对掌门：身份被压，成功率上限 40", () => {
    const r = buildBackgroundLeverage({
      player: { role: "平民", background: "街边挑夫" },
      target: { name: "柳掌门", role: "掌门", faction: "青云宗" },
      actionType: "custom",
      actionText: "命令他让路",
    });
    expect(r.value).toBe(-30);
    expect(r.cap).toBe(25);
  });

  it("体质/精神只在战斗里算；日常社交不算", () => {
    const player = {
      role: "剑客",
      status: { hp: 10, spirit: 15, injury: "左臂刀伤" },
    };
    const social = buildBackgroundLeverage({ player, target: { role: "平民" }, actionType: "custom", actionText: "问他路怎么走" });
    expect(social.reasons.join(" ")).not.toContain("带伤");
    expect(social.reasons.join(" ")).not.toContain("精神不济");

    const combat = buildBackgroundLeverage({ player, target: { role: "剑客" }, actionType: "combat", actionText: "拔刀砍他" });
    expect(combat.reasons.join(" ")).toContain("带伤");
    expect(combat.reasons.join(" ")).toContain("精神不济");
    expect(combat.value).toBeLessThan(0);
  });

  it("同势力与关系值是小权重，不盖过身份", () => {
    const r = buildBackgroundLeverage({
      player: { role: "皇子", faction: "大胤" },
      target: { role: "将军", faction: "大胤" },
      relationLevel: 40,
      actionType: "custom",
      actionText: "让他调兵",
    });
    expect(r.reasons.join(" ")).toContain("同属「大胤」");
    expect(r.reasons.join(" ")).toContain("关系亲近");
    expect(r.value).toBe(8 + 8 + 4);
  });
});
