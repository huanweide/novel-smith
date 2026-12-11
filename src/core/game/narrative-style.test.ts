import { describe, it, expect } from "vitest";
import { NARRATIVE_STYLE_LAYERS, injectNarrativeStyle, narrativeStyleFromConfig } from "./narrative-style";

/**
 * 叙事文风（小说模式移植）——层级语义是这次的关键：
 * 用户点名「LLM 层级架构注入，楼层模式，酒馆记忆」，所以四档必须各落各的位置，
 * 不能「都塞进 system 就算注入」。
 */

const SRC = { customStyleNotes: "多用短句，少形容词。", layer: "system" };

describe("injectNarrativeStyle —— 四档楼层各落各位", () => {
  it("system：拼到系统提示词末尾", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { ...SRC, layer: "system" });
    expect(r.system.startsWith("SYS")).toBe(true);
    expect(r.system).toContain("多用短句");
    expect(r.action).toBe("ACT");
    expect(r.blocks).toBe(1);
  });

  it("depth2：拼到系统提示词前段（系统上下文）", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { ...SRC, layer: "depth2" });
    expect(r.system.startsWith("【作者风格笔记】")).toBe(true);
    expect(r.system.endsWith("SYS")).toBe(true);
    expect(r.action).toBe("ACT");
  });

  it("depth1：拼到本轮行动指令上方", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { ...SRC, layer: "depth1" });
    expect(r.system).toBe("SYS");
    expect(r.action.startsWith("【作者风格笔记】")).toBe(true);
    expect(r.action.endsWith("ACT")).toBe(true);
  });

  it("depth0：拼到本轮指令末尾（正文前强效）", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { ...SRC, layer: "depth0" });
    expect(r.action.startsWith("ACT")).toBe(true);
    expect(r.action).toContain("多用短句");
  });

  it("非法层级回落 system（旧数据不能把注入弄丢）", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { ...SRC, layer: "depth9" });
    expect(r.layer).toBe("system");
    expect(r.system).toContain("多用短句");
  });
});

describe("空配置不制造假动作", () => {
  it("什么都没设 → 原样返回，blocks=0", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, {});
    expect(r).toEqual({ system: "SYS", action: "ACT", layer: "system", blocks: 0, chars: 0, where: "未设置文风" });
  });

  it("只有模板没有 stylePrompt 的模板 → 不注入（不产生空标题块）", () => {
    const r = injectNarrativeStyle({ system: "SYS", action: "ACT" }, { templateId: "nonexistent-id" });
    expect(r.blocks).toBe(0);
    expect(r.system).toBe("SYS");
  });
});

describe("narrativeStyleFromConfig —— 与小说模式同一份 llmConfig", () => {
  it("读出模板 / 笔记 / 禁用词 / 层级", () => {
    const src = narrativeStyleFromConfig({
      styleTemplateId: "wuxia",
      customStyleNotes: "短句",
      customForbiddenPatterns: ["不由得", "心中一凛", ""],
      styleInjectionLayer: "depth1",
      temperature: 0.9,
    });
    expect(src.templateId).toBe("wuxia");
    expect(src.customStyleNotes).toBe("短句");
    expect(src.customForbiddenPatterns).toEqual(["不由得", "心中一凛"]);
    expect(src.layer).toBe("depth1");
    expect(src.temperature).toBe(0.9);
  });

  it("空对象 → 安全默认（不抛错、层级回 system）", () => {
    expect(narrativeStyleFromConfig(null)).toEqual({
      templateId: "",
      customStyleNotes: "",
      customForbiddenPatterns: [],
      layer: "system",
      temperature: undefined,
    });
  });

  it("禁用词里非字符串一律剔掉（脏数据不许进提示词）", () => {
    const src = narrativeStyleFromConfig({ customForbiddenPatterns: ["好", 123, null, { a: 1 }] });
    expect(src.customForbiddenPatterns).toEqual(["好"]);
  });
});

describe("层级清单给界面用", () => {
  it("四档齐全、顺序由远到近（system → depth2 → depth1 → depth0）", () => {
    expect(NARRATIVE_STYLE_LAYERS.map((l) => l.key)).toEqual(["system", "depth2", "depth1", "depth0"]);
    for (const l of NARRATIVE_STYLE_LAYERS) expect(l.hint.length).toBeGreaterThan(4);
  });
});
