import { describe, it, expect } from "vitest";
import { buildAutofillPrompt } from "./route";

const base = {
  name: "沈砚", age: "未知", gender: "未知", role: "supporting",
  background: "", storyLine: "", abilities: [], personality: {}, appearance: {},
  dialogueStyle: {}, aliases: [], hiddenMotives: [], arcProgress: "", timeline: [], relationships: [],
};

describe("buildAutofillPrompt 导入/原创分流", () => {
  it("导入角色：必须带原文证据与禁止推断，不能沿用原创要求", () => {
    const p = buildAutofillPrompt(base, ["abilities", "relationships"], {
      imported: true,
      evidence: "【第1章】沈砚拉开炉门，说：“封炉，得先问我这锤答不答应。”",
    });
    expect(p).toContain("原文证据——导入角色的唯一事实来源");
    expect(p).toContain("封炉，得先问我这锤答不答应");
    expect(p).toContain("禁止按角色定位");
    expect(p).toContain("证据不足就返回空值");
  });

  it("原创角色：保留创作式补全", () => {
    const p = buildAutofillPrompt(base, ["abilities"], {});
    expect(p).toContain("原创且合理");
    expect(p).not.toContain("导入角色的唯一事实来源");
  });
});
