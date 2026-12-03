import { describe, expect, it } from "vitest";
import {
  decorateContent,
  isOpeningKnown,
  isRevealUnlocked,
  LATER_MARK,
  normalizeReveal,
  OPENING_MARK,
  revealKeys,
  SPOILER_MARK,
  SPOILER_UNLOCK_ROUND,
  splitRevealText,
  stripRevealTag,
} from "./reveal";
import { buildParsedBundle, bundleToAdopted } from "./unified";
import { gateOpeningCast } from "@/lib/fanfic/cards";
import { selectByDepthKeys, withLoreDepth } from "@/core/game/narrative/worldcard";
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

/**
 * 渐进解锁（2026-12-03）：把「按消息数放行」改写成「按叙事触碰放行」。
 * 真机要求：后期卡不能永久封存（玩家走进塔罗会据点却拿不到卡，模型只能编），
 * 也不能因为书名出现就点破结局。
 */
describe("渐进解锁 —— 触到才放行，触碰不算知道", () => {
  const laterCard = { title: "塔罗会", keys: ["塔罗会", LATER_MARK], content: "[后期揭示·开局不知]隐秘组织" };
  const endgameCard = {
    title: "诡秘之主",
    keys: ["诡秘之主", LATER_MARK, SPOILER_MARK],
    content: "[原作剧透·终局形态]克莱恩容纳三条唯一性后的位格",
  };

  it("开局可知的卡永远放行，不看触碰也不看回合", () => {
    expect(isRevealUnlocked({ title: "廷根", keys: ["廷根", OPENING_MARK], content: "城市" }, {})).toBe(true);
  });

  it("后期卡：没触到就封存（在二级兜底回合之前）", () => {
    expect(isRevealUnlocked(laterCard, { round: 5, recentText: "你沿着灰江往东走" })).toBe(false);
  });

  it("后期卡：处境里出现卡名才放行（第 1 轮也放）", () => {
    expect(isRevealUnlocked(laterCard, { round: 1, recentText: "你推开塔罗会的门" })).toBe(true);
  });

  it("终局卡：触到也要够回合，第 1 轮不放", () => {
    expect(isRevealUnlocked(endgameCard, { round: 1, recentText: "墙上的书叫诡秘之主" })).toBe(false);
    expect(isRevealUnlocked(endgameCard, { round: SPOILER_UNLOCK_ROUND, recentText: "墙上的书叫诡秘之主" })).toBe(true);
  });

  it("通用词不算触碰：keys 里带「时间线」不会一贴故事线就放行整库", () => {
    const generic = { title: "灰雾之上的聚会", keys: ["时间线", "剧情走向", LATER_MARK], content: "[后期揭示·开局不知]…" };
    expect(isRevealUnlocked(generic, { round: 5, recentText: "下面是本章的时间线与剧情走向" })).toBe(false);
  });

  it("没有任何处境文本时一律封存，不做「空票据默认放行」", () => {
    expect(isRevealUnlocked(laterCard, { round: 5 })).toBe(false);
  });
});

describe("渐进解锁 · 兜底", () => {
  it("标题是整句、keys 全是通用词的故事线卡按回合兜底，不永久封存", () => {
    const storyCard = {
      title: "塔罗会由克莱恩创立，最终成为序列0诡秘之主的核心组织。",
      keys: ["塔罗会由克莱恩创立，最", "剧情走向", LATER_MARK],
      content: "[后期揭示·开局不知]…",
    };
    expect(isRevealUnlocked(storyCard, { round: 1, recentText: "你在廷根" })).toBe(false);
    expect(isRevealUnlocked(storyCard, { round: 6, recentText: "你在廷根" })).toBe(true);
  });
});

/**
 * 组合管线：时序闸门 + 类型常驻 + 选卡，三步连起来才是引擎真正跑的那条路。
 * 只测单函数不够——真正的失效往往发生在「各自都对、接起来漏」。
 */
describe("组合管线：闸门 → 常驻 → 选卡", () => {
  const lore = [
    { title: "黑夜教会", category: "faction", keys: ["黑夜教会", OPENING_MARK], content: "廷根的正神教会", depth: 3 },
    { title: "塔罗会", category: "faction", keys: ["塔罗会", LATER_MARK, SPOILER_MARK], content: "[原作剧透·终局形态]…", depth: 3 },
    { title: "序列体系", category: "power", keys: ["序列"], content: "22 条途径，靠扮演法消化魔药", depth: 3 },
  ];
  const pick = (round: number, recentText: string): string[] => {
    const pool = lore
      .filter((l) => isRevealUnlocked(l, { round, recentText }))
      .map((l) => withLoreDepth(l));
    return selectByDepthKeys(pool, recentText, { max: 10 }).map((x) => x.title);
  };

  it("开局：力量体系常驻，后期势力不在池里", () => {
    const got = pick(1, "你在廷根的巷子里，黑夜教会的钟响了");
    expect(got).toContain("序列体系");
    expect(got).toContain("黑夜教会");
    expect(got).not.toContain("塔罗会");
  });

  it("第 1 轮就推门进塔罗会也不放行——终局卡要回合", () => {
    expect(pick(1, "你推开塔罗会的门")).not.toContain("塔罗会");
  });

  it("第 12 轮触到才进池，没触到仍不进", () => {
    expect(pick(12, "你在廷根的巷子里")).not.toContain("塔罗会");
    expect(pick(12, "你推开塔罗会的门")).toContain("塔罗会");
  });
});

describe("注入前剥标记 —— 元数据不许进提示词", () => {
  it("三种前缀都能剥掉，且重复调用不变", () => {
    expect(stripRevealTag("[开局可知]廷根的正神教会")).toBe("廷根的正神教会");
    expect(stripRevealTag("[后期揭示·开局不知]隐秘组织")).toBe("隐秘组织");
    expect(stripRevealTag("[原作剧透·终局形态]序列0")).toBe("序列0");
    const once = stripRevealTag("[后期揭示·开局不知][开局可知]混合");
    expect(once).toBe("混合");
    expect(stripRevealTag(once)).toBe("混合");
  });

  it("正文中间出现的方括号不动——只剥开头", () => {
    expect(stripRevealTag("他念出[开局可知]四个字")).toBe("他念出[开局可知]四个字");
  });
});

describe("二级兜底 —— 没人提也不能永久封死", () => {
  const later = { title: "贝克兰德", keys: ["贝克兰德", LATER_MARK], content: "[后期揭示·开局不知]雾都" };
  const endgame = { title: "诡秘之主", keys: ["诡秘之主", SPOILER_MARK], content: "[原作剧透·终局形态]…" };

  it("后期卡：触不到，但轮次够了自己放行", () => {
    expect(isRevealUnlocked(later, { round: 5, recentText: "你在廷根" })).toBe(false);
    expect(isRevealUnlocked(later, { round: 12, recentText: "你在廷根" })).toBe(true);
  });

  it("终局卡不享受这条：轮次够了没触到仍然封存", () => {
    expect(isRevealUnlocked(endgame, { round: 99, recentText: "你在廷根" })).toBe(false);
  });
});

describe("渲染边界：提示词里不许出现时序标记", () => {
  it("renderLoreEntries 把前缀剥掉再拼「- 标题：内容」", async () => {
    const { renderLoreEntries } = await import("@/core/assembly/engine");
    const out = renderLoreEntries([
      { title: "黑夜教会", content: "[开局可知]廷根的正神教会，值夜者隶属其中。", category: "faction" },
    ]);
    expect(out).toContain("黑夜教会：廷根的正神教会");
    expect(out).not.toContain("开局可知");
  });
});

/**
 * 往事兜底（2026-12-03 真机）。
 * 时间锚点提示词要求「相对时间必须交代参照事件」之后，模型开始把
 * 「三年前发过大水」这类**过去且众所周知**的事判成「后期才可知」——
 * 真机上「灰江」因此从「开局可知」掉成「后期揭示」，主角脚下的江被藏起来了。
 */
describe("时序兜底：过去的往事不是剧透", () => {
  it("模型说后期，但正文只是「三年前发过大水」且自称不剧透 → 纠正为开局可知", () => {
    const r = normalizeReveal(
      { knownAtStart: false, isSpoiler: false, firstChapter: null },
      { text: "灰江在铁砧巷旁，三年前发大水那夜，沈砚一人撑住了半座桥。如今灰江的水从巷尾漫上来。" },
    );
    expect(r.knownAtStart).toBe(true);
    expect(r.stage).toBe("opening");
  });

  it("带「后来」的不救（那确实是后期）", () => {
    const r = normalizeReveal(
      { knownAtStart: false, isSpoiler: false },
      { text: "三年前他离开廷根，后来加入了黑夜教会。" },
    );
    expect(r.knownAtStart).toBe(false);
    expect(r.stage).toBe("later");
  });

  it("自称剧透的不救（终局形态优先）", () => {
    const r = normalizeReveal(
      { knownAtStart: false, isSpoiler: true },
      { text: "三年前他还是凡人，最终成为真神。" },
    );
    expect(r.isSpoiler).toBe(true);
    expect(r.stage).toBe("endgame");
  });

  it("没有过去时间表达的不救（普通后期设定照判）", () => {
    const r = normalizeReveal({ knownAtStart: false, isSpoiler: false }, { text: "值夜者小队的秘密档案室。" });
    expect(r.knownAtStart).toBe(false);
  });

  it("三年前的隐藏真相不救：过去时间不等于开局所有人都知道", () => {
    const r = normalizeReveal(
      { knownAtStart: false, isSpoiler: false },
      { text: "三年前那桩旧案的真相：真凶是镇水司掌印官，黑铁令只是他嫁祸的凭证。" },
    );
    expect(r.knownAtStart).toBe(false);
    expect(r.stage).toBe("later");
  });

  it("明确首现于全书后段的不救：章号比「三年前」更硬", () => {
    const r = normalizeReveal(
      { knownAtStart: false, isSpoiler: false, firstChapter: 12 },
      { text: "三年前的一场旧水灾，后来被人重新提起。", totalChapters: 20 },
    );
    // 句中有「后来」时本就不救；再用一个不含后来的版本单独验证章号闸。
    const r2 = normalizeReveal(
      { knownAtStart: false, isSpoiler: false, firstChapter: 12 },
      { text: "三年前的一场旧水灾，至今没有人知道全貌。", totalChapters: 20 },
    );
    expect(r.knownAtStart).toBe(false);
    expect(r2.knownAtStart).toBe(false);
  });
});
