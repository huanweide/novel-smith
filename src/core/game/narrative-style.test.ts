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

  it("空对象 → 安全默认（不抛错、层级回 system、无自定义条目）", () => {
    expect(narrativeStyleFromConfig(null)).toEqual({
      templateId: "",
      customStyleNotes: "",
      customForbiddenPatterns: [],
      layer: "system",
      temperature: undefined,
      entries: [],
    });
  });

  it("禁用词里非字符串一律剔掉（脏数据不许进提示词）", () => {
    const src = narrativeStyleFromConfig({ customForbiddenPatterns: ["好", 123, null, { a: 1 }] });
    expect(src.customForbiddenPatterns).toEqual(["好"]);
  });
});

describe("层级清单给界面用", () => {  it("四档齐全、顺序由远到近（system → depth2 → depth1 → depth0）", () => {
    expect(NARRATIVE_STYLE_LAYERS.map((l) => l.key)).toEqual(["system", "depth2", "depth1", "depth0"]);
    for (const l of NARRATIVE_STYLE_LAYERS) expect(l.hint.length).toBeGreaterThan(4);
  });
});

/**
 * 文风卡（2026-12-12 用户实测打回）。
 * 创意工坊预设的 content 是长 JSON，十二项量化规格落在 StyleCard；
 * 注入若只读 llmConfig，就只有一段散文进提示词。
 */
describe("文风卡：量化规格也要进提示词", () => {
  it("card 有规格时出一块，且排在定性描述之前", () => {
    const r = injectNarrativeStyle(
      { system: "SYS", action: "ACT" },
      { card: { avgSentenceLength: 20, dialogueRatio: 0.35, styleDescription: "短句为主" }, layer: "system" },
    );
    expect(r.blocks).toBe(2);
    expect(r.system).toContain("平均 20 字");
    expect(r.system.indexOf("文风规格")).toBeLessThan(r.system.indexOf("文风描述"));
  });

  it("笔记已含同一段描述时不重复出块（同一句话念两遍，模型会加倍用力）", () => {
    const desc = "短句为主，对话动作驱动，少形容词堆砌，尊重角色弧光与叙事逻辑。";
    const r = injectNarrativeStyle(
      { system: "", action: "" },
      { card: { styleDescription: desc }, customStyleNotes: `【创意工坊文风·X】\n${desc}`, layer: "system" },
    );
    expect(r.blocks).toBe(1);
    expect((r.system.match(/短句为主/g) || []).length).toBe(1);
  });

  it("只有 card、没有模板与笔记 → 仍然注入（卡片本身就是配置）", () => {
    const r = injectNarrativeStyle(
      { system: "SYS", action: "ACT" },
      { card: { avgSentenceLength: 34, longSentenceRatio: 0.3 }, layer: "depth0" },
    );
    expect(r.blocks).toBe(1);
    expect(r.action).toContain("平均 34 字");
    expect(r.action).toContain("长句约占 30%");
  });
});

describe("自定义条目按各自层级注入（20126-12-12 用户令）", () => {
  it("depth1 进本轮指令前、depth0 进指令后、system 进系统侧", () => {
    const r = injectNarrativeStyle(
      { system: "SYS", action: "ACT" },
      {
        layer: "system",
        entries: [
          { id: "a", title: "前置", layer: "depth1", raw: "前置要求" },
          { id: "b", title: "后置", layer: "depth0", raw: "后置要求" },
          { id: "c", title: "系统层", layer: "system", raw: "系统层要求" },
        ],
      },
    );
    expect(r.action.startsWith("【前置】")).toBe(true);
    expect(r.action).toContain("ACT");
    expect(r.action.endsWith("【后置】\n后置要求")).toBe(true);
    expect(r.system).toContain("【系统层】");
    expect(r.blocks).toBe(3);
    expect(r.where).toContain("3 条自定义");
  });

  it("条目与主文风同层时主文风在后（更靠近生成）", () => {
    const r = injectNarrativeStyle(
      { system: "SYS", action: "ACT" },
      { customStyleNotes: "主文风", layer: "system", entries: [{ id: "a", title: "条目", layer: "system", raw: "条目内容" }] },
    );
    expect(r.system.indexOf("【条目】")).toBeLessThan(r.system.indexOf("【作者风格笔记】"));
  });

  it("只有条目不设主文风也照注（不必先选模板）", () => {
    const r = injectNarrativeStyle(
      { system: "SYS", action: "ACT" },
      { entries: [{ id: "a", title: "硬要求", layer: "depth0", raw: "不要写内心独白。" }] },
    );
    expect(r.blocks).toBe(1);
    expect(r.action).toContain("不要写内心独白");
  });
});
