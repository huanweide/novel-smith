import { describe, it, expect, vi } from "vitest";
import type { PromptContext } from "@/core/types";

/**
 * 文风注入的契约守卫（2026-12-11）。
 * 核心不是「字符串拼对」，而是**生产与预览走同一函数**——
 * 旧代码预览说「✅ 文风模板已注入」，写正文路由却根本没注入，玩家被界面骗了。
 */
vi.mock("@/core/templates", () => ({
  getTemplate: (id: string) =>
    id === "t1"
      ? {
          id: "t1",
          name: "冷峻短句",
          stylePrompt: "句子要短，情绪要冷，不写解释。",
          forbiddenPatterns: ["忽然", "仿佛"],
          pacingGuide: "慢起快收",
          dialogueGuide: "话少，硬",
          temperature: 0.72,
          topP: 0.88,
          targetWordsPerSection: 800,
        }
      : undefined,
}));

import {
  STYLE_ENTRY_ID,
  buildStyleBlocks,
  injectStyleIntoContext,
  normalizeLayer,
  renderStyleBlocks,
  styleSourceFrom,
} from "./style-injection";

function ctx(): PromptContext {
  return {
    systemPrompt: "【系统指令】原有内容",
    globalMemory: { projectSynopsis: "", currentProtagonist: null, toneKeywords: [] } as never,
    triggeredLore: [],
    slidingWindow: { shortTerm: [], mediumTerm: [], longTerm: [] } as never,
    authorNote: null,
  };
}

describe("文风注入 —— 位置与层级", () => {
  it("默认注入系统提示词末尾，原有内容不丢", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, { templateId: "t1" });
    expect(r.layer).toBe("system");
    expect(c.systemPrompt).toContain("【系统指令】原有内容");
    expect(c.systemPrompt).toContain("句子要短，情绪要冷");
    expect(r.injectedSections.join(" ")).toContain("系统提示词末尾");
  });

  it("depth2 走强制常驻槽位：进 forcedLore，不进 systemPrompt", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, { templateId: "t1", layer: "depth2" });
    expect(r.layer).toBe("depth2");
    expect(c.systemPrompt).not.toContain("句子要短");
    const entry = c.forcedLore?.find((e) => String(e.id).startsWith(STYLE_ENTRY_ID));
    expect(entry?.depth).toBe(2);
    expect(entry?.keys).toEqual([]); // 留空＝强制注入，不靠关键词触发
    expect(entry?.content).toContain("句子要短");
  });

  it("depth0 落在正文前强效槽位", () => {
    const c = ctx();
    injectStyleIntoContext(c, { templateId: "t1", layer: "depth0" });
    expect(c.forcedLore?.find((e) => String(e.id).startsWith(STYLE_ENTRY_ID))?.depth).toBe(0);
  });

  it("非法层级回落 system，不让旧数据把文风弄丢", () => {
    expect(normalizeLayer("nonsense")).toBe("system");
    const c = ctx();
    const r = injectStyleIntoContext(c, { templateId: "t1", layer: "nonsense" });
    expect(r.layer).toBe("system");
    expect(c.systemPrompt).toContain("句子要短");
  });

  it("同一请求内重复注入同一层不会堆两条", () => {
    const c = ctx();
    injectStyleIntoContext(c, { templateId: "t1", layer: "depth1" });
    injectStyleIntoContext(c, { templateId: "t1", layer: "depth1" });
    expect(c.forcedLore?.filter((e) => String(e.id).startsWith(STYLE_ENTRY_ID))).toHaveLength(1);
  });

  it("换层时旧的伪词条会被替换，不会两处同时生效", () => {
    const c = ctx();
    injectStyleIntoContext(c, { templateId: "t1", layer: "depth2" });
    injectStyleIntoContext(c, { templateId: "t1", layer: "depth0" });
    expect(c.forcedLore?.filter((e) => String(e.id).startsWith(STYLE_ENTRY_ID))).toHaveLength(1);
    expect(c.forcedLore?.[0]?.depth).toBe(0);
  });
});

describe("文风注入 —— 块内容与参数", () => {
  it("五类块按固定顺序产出：模板 / 禁用词 / 笔记 / 节奏 / 对白", () => {
    const blocks = buildStyleBlocks({
      templateId: "t1",
      customForbidden: ["竟然"],
      customStyleNotes: "多用身体感",
    });
    expect(blocks.map((b) => b.label)).toEqual([
      "文风模板——冷峻短句——最高优先级",
      "🚫 绝对禁用词/句式——以下表达不得出现在正文中",
      "作者风格笔记",
      "节奏指引",
      "对话指引",
    ]);
    const text = renderStyleBlocks(blocks);
    expect(text).toContain("禁止：忽然");
    expect(text).toContain("禁止：竟然");
  });

  it("没有模板时，自定义笔记与禁用词照样可注入（所有内容都可用）", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, { customStyleNotes: "只用短句", customForbidden: ["忽然"] });
    expect(r.textLength).toBeGreaterThan(0);
    expect(c.systemPrompt).toContain("只用短句");
  });

  it("什么都没有时明确报未找到，不静默通过", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, {});
    expect(r.textLength).toBe(0);
    expect(r.injectedSections.join(" ")).toContain("未找到");
  });

  it("温度优先级：调用方显式值 > 模板 > 默认", () => {
    expect(injectStyleIntoContext(ctx(), { templateId: "t1" }).effectiveTemp).toBe(0.72);
    expect(injectStyleIntoContext(ctx(), { templateId: "t1", temperature: 0.4 }).effectiveTemp).toBe(0.4);
    expect(injectStyleIntoContext(ctx(), {}).effectiveTemp).toBe(0.85);
  });

  it("模板自带禁用词单独回传，供生产路由的禁用词检查器使用", () => {
    const r = injectStyleIntoContext(ctx(), { templateId: "t1", customForbidden: ["竟然"] });
    expect(r.forbiddenPatterns).toEqual(["忽然", "仿佛"]);
  });
});

/**
 * 2026-12-12：与游戏模式同步的三样东西（用户令「完全同步让二者」）。
 *
 * 此前小说侧注入只读模板 + 禁用词 + 笔记，**不读文风卡的量化规格、
 * 不读自定义条目、不读战斗笔法**——游戏里全套生效，写小说只剩一段散文。
 * 这组用例先钉住「现在真的读」，再钉「不传时确实没有」（防止假绿）。
 */
describe("文风同步：小说侧必须读到游戏侧那三样", () => {
  const card = {
    styleDescription: "冷雨湿瓦的江湖",
    povType: "third_person_limited",
    avgSentenceLength: 18,
    shortSentenceRatio: 42,
    longSentenceRatio: 9,
    dialogueRatio: 30,
    descriptionRatio: 45,
    actionRatio: 20,
    innerThoughtRatio: 5,
  };

  it("传了文风卡 → 出现「文风规格（量化）」块，且不是散文", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, { templateId: "t1", card });
    const spec = buildStyleBlocks({ templateId: "t1", card });
    expect(spec.some((b) => b.label.includes("文风规格"))).toBe(true);
    expect(r.blocks).toBeGreaterThan(1);
  });

  it("不传文风卡 → 没有规格块（钉住旧缺口，防假绿）", () => {
    const spec = buildStyleBlocks({ templateId: "t1" });
    expect(spec.some((b) => b.label.includes("文风规格"))).toBe(false);
  });

  it("自定义条目按层分桶：system 进 systemPrompt，depth0 进伪词条", () => {
    const c = ctx();
    injectStyleIntoContext(c, {
      templateId: "t1",
      entries: [
        { id: "e1", title: "作者硬要求", layer: "system", raw: "不要写天气" },
        { id: "e2", title: "临场加码", layer: "depth0", raw: "每段不超过两句" },
      ],
    });
    expect(c.systemPrompt).toContain("不要写天气");
    const depth0 = (c.forcedLore || []).find((e) => String(e.id).endsWith(":depth0"));
    expect(depth0?.content).toContain("每段不超过两句");
  });

  it("战斗笔法：非打斗段落明确忽略，且标记 battleInjected", () => {
    const c = ctx();
    const r = injectStyleIntoContext(c, {
      templateId: "t1",
      battle: { narrative: "打斗写实：一招一式的力道、呼吸、脚下滑步", defend: "（游戏回合用，小说不注入）" },
    });
    expect(r.battleInjected).toBe(true);
    // layer 默认 system：主文风与战斗笔法都进 systemPrompt（不是 forcedLore）
    const text = c.systemPrompt;
    expect(text).toContain("打斗写实");
    expect(text).toContain("非打斗段落忽略");
    // 「守」通道是回合制判定用，不许进小说
    expect(text).not.toContain("游戏回合用");
  });

  it("styleSourceFrom 从同一份 llmConfig 取三样（两模式同源）", () => {
    const src = styleSourceFrom({
      llmConfig: {
        styleTemplateId: "t1",
        customStyleNotes: "笔记",
        customForbiddenPatterns: ["忽然"],
        styleInjectionLayer: "depth1",
        customStyleEntries: [{ id: "x", title: "t", layer: "depth2", raw: "条目" }],
        battleStyle: { narrative: "刀要见血" },
      },
    });
    expect(src.templateId).toBe("t1");
    expect(src.layer).toBe("depth1");
    expect(src.entries?.length).toBe(1);
    expect(src.battle?.narrative).toBe("刀要见血");
  });
});
