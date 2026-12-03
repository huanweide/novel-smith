import { describe, expect, it } from "vitest";
import {
  decorateContent,
  isOpeningKnown,
  LATER_MARK,
  normalizeReveal,
  OPENING_MARK,
  revealKeys,
  splitRevealText,
} from "./reveal";
import { buildParsedBundle, bundleToAdopted } from "./unified";
import { gateOpeningCast } from "@/lib/fanfic/cards";
import { FANFIC_PRESENT_KEY } from "@/core/game/fanfic-preset";

describe("时序判据 —— 规则层兜底不信任模型", () => {
  it("终局词命中时，即使模型标开局已知也翻成剧透", () => {
    const r = normalizeReveal(
      { knownAtStart: true, isSpoiler: false, firstChapter: 1 },
      { text: "克莱恩最终容纳愚者途径唯一性，成为序列0真神", totalChapters: 100 },
    );
    expect(r.knownAtStart).toBe(false);
    expect(r.isSpoiler).toBe(true);
    expect(r.stage).toBe("endgame");
  });

  it("章号在前 20% 算开局，靠后的算后期；找不到章号不误伤", () => {
    expect(normalizeReveal({ firstChapter: 3 }, { totalChapters: 20 }).stage).toBe("opening");
    expect(normalizeReveal({ firstChapter: 12 }, { totalChapters: 20 }).stage).toBe("later");
    expect(normalizeReveal({}, { totalChapters: 20 }).stage).toBe("opening");
  });

  it("模型明确标 false 时不许规则层擅自放行", () => {
    const r = normalizeReveal({ knownAtStart: false, firstChapter: 1 }, { text: "奥黛丽尚未与克莱恩碰面" });
    expect(r.stage).toBe("later");
  });

  it("内容前缀幂等，重复装饰不叠层", () => {
    const later = normalizeReveal({ knownAtStart: false }, { text: "后期才出现的组织" });
    const once = decorateContent("镇水司掌管漕运", later);
    expect(decorateContent(once, later)).toBe(once);
    expect(once.startsWith("[后期揭示·开局不知]")).toBe(true);
  });

  it("keys 与 content 任一处带标记都能被识别", () => {
    expect(isOpeningKnown([LATER_MARK])).toBe(false);
    expect(isOpeningKnown({ content: "[原作剧透·终局形态]序列0" })).toBe(false);
    expect(isOpeningKnown([OPENING_MARK])).toBe(true);
    expect(isOpeningKnown({ content: "普通设定" })).toBe(true);
  });

  it("拆句把终局形态与开局形态分开", () => {
    const { opening, later } = splitRevealText("克莱恩是廷根值夜者。后来他成为序列0真神。塔罗会此时尚未成立。");
    expect(opening).toContain("廷根值夜者");
    expect(opening).not.toContain("序列0");
    expect(later).toContain("序列0");
  });

  it("后期角色即使被误勾开场在场也不进角色池", () => {
    const cards = [
      {
        id: "char-a", step: "protagonist" as const, title: "克莱恩", content: "开局在场", timestamp: 1,
        kind: "character" as const, keys: [FANFIC_PRESENT_KEY, OPENING_MARK],
      },
      {
        id: "char-b", step: "protagonist" as const, title: "奥黛丽", content: "后期人物", timestamp: 1,
        kind: "character" as const, keys: [FANFIC_PRESENT_KEY, LATER_MARK],
      },
    ];
    const out = gateOpeningCast(cards);
    expect(out[0]!.kind).toBe("character");
    expect(out[1]!.kind).toBe("world");
  });
});

describe("统一解析包带时序注解", () => {
  it("百科人物里的廷根角色开局可知，贝克兰德角色后期揭示", () => {
    const text =
      "第一章 角色介绍\n" +
      "克莱恩·莫雷蒂：主角，廷根值夜者，开局就在廷根。\n" +
      "奥黛丽·霍尔：鲁恩贵族，开局位置贝克兰德，尚未与克莱恩碰面。\n" +
      "第二章 力量体系\n" +
      "序列0真神是后期才有的能力。";
    const b = buildParsedBundle(text);
    const klein = b.reveal["char:克莱恩·莫雷蒂"];
    const audrey = b.reveal["char:奥黛丽·霍尔"];
    expect(klein?.stage).toBe("opening");
    expect(audrey?.stage).toBe("later");
    // 同一次解析的角色卡只有开局可知的人带开场在场标记
    const adopted = bundleToAdopted(b) as Array<{ keys: string[] }>;
    const kleinCard = adopted.find((c) => c.keys.includes("克莱恩·莫雷蒂"));
    expect(kleinCard?.keys).toContain(FANFIC_PRESENT_KEY);
  });

  it("同在一节人物表里，开局地点之外的角色判后期", () => {
    const text =
      "第一章 角色介绍\n" +
      "克莱恩·莫雷蒂：主角，开局位置：廷根市，值夜者。\n" +
      "奥黛丽·霍尔：贵族，开局位置：贝克兰德，尚未与克莱恩碰面。";
    const b = buildParsedBundle(text, { openingText: "鲁恩王国廷根市" });
    expect(b.reveal["char:克莱恩·莫雷蒂"]?.stage).toBe("opening");
    expect(b.reveal["char:奥黛丽·霍尔"]?.stage).toBe("later");
  });

  it("终局世界卡转卡片后带后期标记，不进开局正文池", () => {
    const b = buildParsedBundle("第一章 塔罗会\n塔罗会由克莱恩创立，最终成为序列0诡秘之主的核心组织。");
    const mark = normalizeReveal({ knownAtStart: false, isSpoiler: true }, { text: "塔罗会最终成为序列0核心组织" });
    b.reveal["lore:塔罗会"] = mark;
    const card = bundleToAdopted(b).find((c) => c.id === "bundle-lore-塔罗会")!;
    expect(card.keys).toContain(LATER_MARK);
    expect(card.content.startsWith("[原作剧透·终局形态]")).toBe(true);
    expect(isOpeningKnown(card)).toBe(false);
    expect(revealKeys(mark)).toContain(LATER_MARK);
  });
});
