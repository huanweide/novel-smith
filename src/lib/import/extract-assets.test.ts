import { describe, it, expect } from "vitest";
import {
  sampleChapters,
  extractCharacters,
  extractLore,
  extractCommitments,
  buildTimelineDigest,
  buildStorylineDigest,
  extractAssets,
  summarizeAssets,
  pickRepresentativeSentence,
} from "./extract-assets";
import type { ParsedChapter } from "./types";

/** 造短章 */
function ch(index: number, title: string, content: string): ParsedChapter {
  return { index, title, content, wordCount: content.replace(/\s+/g, "").length };
}

/** 一段带明确角色对话 + 法宝 + 伏笔的短文本 */
const SAMPLE = `
林川站在青云宗的山门前，手里握着那柄青锋剑。
「日后我一定要回来。」林川说道。
旁边的苏长老看了他一眼：「总有一天你会明白，这剑里藏着的东西。」
青云剑忽然震动起来，林川发现剑身上浮现出一道血纹。
他想起师父说过的话：必须找到玄天鼎，才能解开这血纹的来历。
`;

/** 重复 N 遍，让频次投票过门槛 */
function repeat(text: string, n: number): ParsedChapter[] {
  return Array.from({ length: n }, (_, i) => ch(i + 1, `第${i + 1}章`, text));
}

describe("M3 · 采样", () => {
  it("空章集会返回空采样", () => {
    expect(sampleChapters([])).toEqual([]);
  });

  it("短书全采，长书按 head + stride 采样", () => {
    const short = repeat("短文本。", 10);
    expect(sampleChapters(short, { head: 30, stride: 5 })).toHaveLength(10);

    const long = Array.from({ length: 100 }, (_, i) =>
      ch(i + 1, `第${i + 1}章`, "正文内容。"),
    );
    const sampled = sampleChapters(long, { head: 30, stride: 5 });
    // 30 + ceil(70/5) = 44
    expect(sampled.length).toBeLessThan(long.length);
    expect(sampled[0]!.index).toBe(1);
  });

  it("无正文的条目不进采样", () => {
    const s = sampleChapters([ch(1, "第一卷", ""), ch(2, "第一章", "有正文")]);
    expect(s).toHaveLength(1);
    expect(s[0]!.title).toBe("第一章");
  });
});

describe("M3 · 角色识别", () => {
  it("对话标签 + 称谓能识别出主要人物", () => {
    const samples = sampleChapters(repeat(SAMPLE, 8));
    const chars = extractCharacters(samples, { minMentions: 3 });
    const names = chars.map((c) => c.name);
    expect(names).toContain("林川");
  });

  it("「他们/我们」这类代词不会被当人名", () => {
    const samples = sampleChapters(
      repeat("他们走了。我们在此等待。别人说这是他们的命运。", 10),
      { perChapterWords: 400 },
    );
    const names = extractCharacters(samples, { minMentions: 3 }).map((c) => c.name);
    for (const bad of ["他们", "我们", "别人", "自己"]) {
      expect(names).not.toContain(bad);
    }
  });

  it("证据类型会记录下来（speech / honorific）", () => {
    const samples = sampleChapters(repeat(SAMPLE, 8));
    const lin = extractCharacters(samples, { minMentions: 3 }).find(
      (c) => c.name === "林川",
    );
    expect(lin).toBeDefined();
    expect(lin!.evidence.length).toBeGreaterThan(0);
    expect(lin!.firstChapter).toBe(1);
  });
});

describe("M3 · 世界书提炼", () => {
  it("法宝 / 地点能被抽出", () => {
    const samples = sampleChapters(repeat(SAMPLE, 10));
    const lore = extractLore(samples, { minMentions: 3 });
    const names = lore.map((l) => l.name);
    expect(names.some((n) => n.includes("青锋剑"))).toBe(true);
  });

  it("只出现一两次的专名不进门（避免路人甲变设定）", () => {
    // 单章样本：玄天鼎只出现 1 次 → 低于门槛 3，必须被滤掉
    const one = sampleChapters([ch(1, "第一章", SAMPLE)]);
    const strict = extractLore(one, { minMentions: 3 }).map((l) => l.name);
    expect(strict.some((n) => n.includes("玄天鼎"))).toBe(false);
    // 门槛降到 1 才进得来
    const loose = extractLore(one, { minMentions: 1 }).map((l) => l.name);
    expect(loose.some((n) => n.includes("玄天鼎"))).toBe(true);
  });

  it("碎片名被清洗（不把「到玄天鼎」「柄青锋剑」写进世界书）", () => {
    const names = extractLore(sampleChapters(repeat(SAMPLE, 10)), { minMentions: 1 })
      .map((l) => l.name);
    expect(names).toContain("青锋剑");
    expect(names).toContain("玄天鼎");
    for (const bad of ["到玄天鼎", "柄青锋剑", "川发现剑", "现出一道血"]) {
      expect(names).not.toContain(bad);
    }
  });

  it("content 不编设定：给原文出处，或标待补（2026-12-12 改）", () => {
    const samples = sampleChapters(repeat(SAMPLE, 10));
    const lore = extractLore(samples, { minMentions: 3 });
    for (const l of lore) {
      // 旧断言要求一律写「待补」——那种卡片是空壳，注不进提示词也帮不上补人。
      // 现在内容要么是作者自己写的原句，要么仍是「待补」，但绝不许出现编造的设定。
      const ok = l.content.includes("原文出处：") || l.content.includes("待补");
      expect(ok).toBe(true);
      expect(l.content.length).toBeLessThan(200);
      // 不许出现编造的人物设定词
      expect(l.content).not.toMatch(/性格|外貌|身高|年龄/);
    }
  });
});

describe("M3 · 伏笔识别", () => {
  it("「日后我一定会回来」被识别为高优先级伏笔", () => {
    const samples = sampleChapters(repeat(SAMPLE, 6));
    const cs = extractCommitments(samples);
    expect(cs.length).toBeGreaterThan(0);
    expect(cs.some((c) => c.description.includes("日后"))).toBe(true);
    expect(cs.some((c) => c.priority === "high")).toBe(true);
  });

  it("同一句重复出现只留一条（取最早那章）", () => {
    const samples = sampleChapters(repeat(SAMPLE, 10));
    const cs = extractCommitments(samples);
    const riqi = cs.filter((c) => c.description.includes("日后"));
    expect(riqi).toHaveLength(1);
    expect(riqi[0]!.chapter).toBe(1);
  });

  it("没有线索句式时不硬凑伏笔", () => {
    const samples = sampleChapters(
      repeat("他吃完了饭，然后出门买了些东西回来。日子就这样过去。", 6),
    );
    expect(extractCommitments(samples)).toHaveLength(0);
  });
});

describe("M3 · 聚合摘要", () => {
  it("代表句偏长偏完整，不取碎片", () => {
    const sent = pickRepresentativeSentence(
      "他放下杯子。因为想起了一件事，他终于决定离开这里去找那个人问个清楚。",
    );
    expect(sent.length).toBeGreaterThan(8);
  });

  it("timelineDigest 按章序拼接且标注章号", () => {
    const samples = sampleChapters(repeat(SAMPLE, 5));
    const digest = buildTimelineDigest(samples);
    expect(digest).toContain("第1章");
    expect(digest.split("\n").length).toBeGreaterThan(1);
  });

  it("storylineDigest 比 timeline 更短（只留大事件）", () => {
    const calm = repeat("他吃了饭，然后出门买了些东西回来。日子就这样过去。", 20);
    const calmSamples = sampleChapters(calm);
    expect(buildStorylineDigest(calmSamples)).toBe("");
    // timeline 无论如何都有内容
    expect(buildTimelineDigest(calmSamples).length).toBeGreaterThan(0);
  });
});

describe("M3 · 统一入口", () => {
  it("extractAssets 一次产出三类资产 + 两条摘要", () => {
    const assets = extractAssets(repeat(SAMPLE, 12));
    expect(assets.characters.length).toBeGreaterThan(0);
    expect(assets.lore.length).toBeGreaterThan(0);
    expect(assets.commitments.length).toBeGreaterThan(0);
    expect(assets.timelineDigest.length).toBeGreaterThan(0);
    expect(assets.sampledChapters).toBe(12);
    expect(assets.sampledWords).toBeGreaterThan(0);
  });

  it("空章集不炸，返回全空资产", () => {
    const assets = extractAssets([]);
    expect(assets.characters).toEqual([]);
    expect(assets.lore).toEqual([]);
    expect(assets.commitments).toEqual([]);
    expect(assets.timelineDigest).toBe("");
  });

  it("summarizeAssets 计数一致且 top 不超上限", () => {
    const assets = extractAssets(repeat(SAMPLE, 12));
    const prev = summarizeAssets(assets, 3);
    expect(prev.characters.total).toBe(assets.characters.length);
    expect(prev.characters.top.length).toBeLessThanOrEqual(3);
    expect(prev.commitments.total).toBe(assets.commitments.length);
    expect(prev.digests.timelineChars).toBe(assets.timelineDigest.length);
  });
});

describe("M3 · 只有姓氏频次证据的候选被拒", () => {
  it("贪婪切分碎片（林川握/云宗）不进角色表", () => {
    // 无对话标签、无称谓，只靠姓氏频次——这类必须全拒
    const text = Array(12)
      .fill(0)
      .map(() => "林川握着青锋剑，站在青云宗的山门前。云宗弟子纷纷行礼，他恍若未闻。")
      .join("\n");
    const chars = extractCharacters(sampleChapters(repeat(text, 1)), { minMentions: 3 });
    for (const bad of ["林川握", "云宗"]) {
      expect(chars.map((c) => c.name)).not.toContain(bad);
    }
    // 留下的人必须都有硬证据，**最多允许一条例外**：
    // 2026-12-12 新增的主角补位——通篇以第三人称叙述、几乎不开口的主角，
    // 三条硬证据一条都拿不到，否则他整个人都不会出现在角色表里。
    // 例外必须满足「全场最高频」，碎片满足不了这一条。
    const soft = chars.filter(
      (c) => !c.evidence.includes("speech") && !c.evidence.includes("honorific"),
    );
    expect(soft.length).toBeLessThanOrEqual(1);
    // 补位的人必须带着 surname 标记（不是靠别的手段混进来的）；
    // 注意它不一定全场最高频——最高频那位若已有硬证据，补位就顺延给下一个。
    if (soft.length === 1) expect(soft[0].evidence).toContain("surname");
  });

  it("有对话标签的正常角色仍能进", () => {
    const chars = extractCharacters(sampleChapters(repeat(SAMPLE, 8)), { minMentions: 3 });
    expect(chars.map((c) => c.name)).toContain("林川");
  });
});

// ─── v3.1.152：两字说话修饰 + 三字垃圾串回归 ─────────────────
//
// 端到端实测发现的真 bug：测试文本里明明有「林川说道」「苏长老」，
// 提炼却出 0 个角色，只剩「他低声 / 林川没有 / 人低声 / 老沉声」这类碎片。
//
// 根因两个，叠加：
//   1. stripSpeechTail 只剥单字（说/道/问/答），剥不掉「低声」「沉声」这类
//      两字修饰 —— 贪婪的 {2,4} 把整个修饰语吃进候选了。
//   2. isPlausibleName 里 `cand.length === 3` 直接放行，等于所有三字垃圾串
//      都能建卡。

describe("extractCharacters · 说话修饰与三字碎片", () => {
  const MOD = [
    "「我不后悔。」林川低声说道。",
    "「少年人，你可知这条路？」苏长老沉声道。",
    "林川没有答话，只是把剑握紧了几分。",
    "有人低声道：「这人是谁？」",
    "「这里是青云宗。」他沉声道。",
  ].join("\n");

  const names = extractCharacters(sampleChapters(repeat(MOD, 4)), { minMentions: 2 });

  it("剥掉两字说话修饰，不产出「他低声」这类碎片", () => {
    for (const bad of ["他低声", "人低声", "老沉声", "林川没有"]) {
      expect(names.map((c) => c.name)).not.toContain(bad);
    }
  });

  it("三字候选必须有姓氏，不能无条件放行", () => {
    // 旧实现「length === 3」直接放行 → 「他低声」这种也能建卡
    expect(names.map((c) => c.name)).not.toContain("他低声");
  });

  it("留下的每一条都有硬证据，最多一条主角补位例外", () => {
    const soft = names.filter((c) => !c.evidence.includes("speech") && !c.evidence.includes("honorific"));
    expect(soft.length).toBeLessThanOrEqual(1);
  });

  it("正常角色仍能识别出来", () => {
    expect(names.map((c) => c.name)).toContain("林川");
    expect(names.map((c) => c.name)).toContain("苏长老");
  });

  it("产出的每一条都有硬证据，最多一条主角补位例外", () => {
    const soft = names.filter(
      (c) => !c.evidence.includes("speech") && !c.evidence.includes("honorific"),
    );
    // 例外只可能是主角补位那一条（quiet 主角通篇不说话），见 pickHeroCandidate。
    expect(soft.length).toBeLessThanOrEqual(1);
    // 补位的人必须带着 surname 标记（不是靠别的手段混进来的）
    if (soft.length === 1) expect(soft[0].evidence).toContain("surname");
  });
});

describe("extractLore · 量词与贪婪切分碎片", () => {
  it("剥掉首尾量词，不留「座青铜」「口鼎」", () => {
    const text = [
      "山门之后，一座青铜古鼎静静矗立在广场中央。",
      "鼎身刻满玄奥符文，人人都说是玄天鼎。",
      "广场上所有人都屏住了呼吸。",
    ].join("\n");
    const lore = extractLore(sampleChapters(repeat(text, 4)), { minMentions: 2 });
    const names = lore.map((l) => l.name);
    for (const bad of ["座青铜", "口鼎", "本宗镇派"]) {
      expect(names).not.toContain(bad);
    }
  });

  it("正当设定名不被量词规则误伤", () => {
    const text = "玄天鼎是本宗镇派之宝，青锋剑亦在其中。".repeat(6);
    const lore = extractLore(sampleChapters(repeat(text, 4)), { minMentions: 2 });
    expect(lore.map((l) => l.name)).toContain("玄天鼎");
  });
});

describe("真机 e2e 垃圾卡守卫（2026-12-02）", () => {
  it("「临终前说道」「从那封信」不建角色卡", () => {
    const text = [
      "母亲临终前说过，陆家人从不回头。他低声说道：我走了。",
      "从那封信说道起，事情就变了。陆沉冷笑道：你以为我怕你？",
      "陆沉把信折好，沉声道：速回剑阁。",
    ].join("\n");
    const names = extractCharacters(sampleChapters(repeat(text, 8)), { minMentions: 3 }).map((c) => c.name);
    for (const bad of ["终前", "从那封信", "从那封"]) expect(names).not.toContain(bad);
  });

  it("世界卡包含关系去重：玄冥府 / 北境玄冥府只留一条", () => {
    const text = [
      "北境玄冥府的火漆印在信上。玄冥府守北境百年。",
      "剑阁居首，玄冥府守北境。北境玄冥府与剑阁明争暗斗。",
    ].join("\n");
    const names = extractLore(sampleChapters(repeat(text, 8)), { minMentions: 3 }).map((l) => l.name);
    expect(names.filter((n) => n.includes("玄冥府")).length).toBeLessThanOrEqual(1);
  });
});

describe("高频常用词不是人名（2026-12-03 妖刀记真机）", () => {
  it("时间/明白/居然/东海被拒，沈砚/魏无音仍可通过", async () => {
    const { isPlausibleName } = await import("./extract-assets");
    for (const bad of ["时间", "明白", "居然", "东海"]) expect(isPlausibleName(bad)).toBe(false);
    expect(isPlausibleName("沈砚")).toBe(true);
    expect(isPlausibleName("魏无音")).toBe(true);
    expect(isPlausibleName("阿箬")).toBe(true);
  });
});

describe("现代题材识别（2026-12-02 真机）", () => {
  it("身份判断句与动作+说话句都能建角色卡（林岫 / 老陈）", () => {
    const text = [
      "林岫是市局刑侦支队的警官，说话慢，眼睛却很快。",
      "老陈把茶杯往桌上一顿，说沈砚你到底想干什么。",
      "沈砚冷笑道：你以为我怕你？",
      "老陈是报社主编，签不了这个稿子。",
      "林岫抬起头说，你要是真查，就别把我也写进去。",
    ].join("\n");
    const names = extractCharacters(sampleChapters(repeat(text, 6)), { minMentions: 3 }).map((c) => c.name);
    expect(names).toContain("林岫");
    expect(names).toContain("老陈");
    expect(names).toContain("沈砚");
    expect(names).not.toContain("一顿");
    expect(names).not.toContain("抬头");
  });

  it("现代机构与地名能建世界卡（临江市 / 望江传媒 / 市局刑侦支队 / 青栖会）", () => {
    const text = [
      "临江市分六个区，城南是老工业区，望江传媒在江北新区。",
      "青栖会名义上是商人俱乐部，入会要交投名状。",
      "市局刑侦支队的林岫说，许晴的案子归她管。",
    ].join("\n");
    const names = extractLore(sampleChapters(repeat(text, 6)), { minMentions: 3 }).map((l) => l.name);
    expect(names).toContain("临江市");
    expect(names).toContain("望江传媒");
    expect(names).toContain("青栖会");
    expect(names).toContain("市局刑侦支队");
    expect(names).not.toContain("机会");
    expect(names).not.toContain("社会");
  });
});
