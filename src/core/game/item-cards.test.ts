/**
 * 物品词条（2026-11-30）。
 *
 * 用户两段原话定了这条链的全部判据：
 *   ① 「关键物品需要 LLM 自行预设……神剑覆盖这个小剑词条和外貌词条……
 *      所以有跟踪功能，检索的时候不能换个名字或者就是他却不认识……
 *      小物品尽量不被收录……比如一份账单，一把刀，没必要」
 *   ② 「LLM 有自己默认会去补充外形信息……根据上下文等信息，自我填充清楚，
 *      不需要根据语义，也是可设置默认生图」
 *
 * 这里钉四件事：谁能进（准入）、LLM 的答案怎么读、改名怎么覆盖、别名能不能被检索到。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  buildItemCardPrompt,
  composeItemPrompt,
  describeAppearance,
  isItemCandidate,
  itemCardId,
  itemEvidenceOf,
  normalizeAppearance,
  parseItemCardAnswer,
  upsertItemCard,
  handoverLooksDone,
} from "./item-cards";
import { normalizeWorldCard } from "./narrative/ledger";
import { matchCardByName } from "./card-target";
import type { SagaWorldCard } from "./narrative/types";

describe("准入：谁能进候选池", () => {
  it("具名之物放行", () => {
    for (const n of ["风龙剑", "神锋剑", "落日弓", "照夜刀", "青玉印"]) {
      expect(isItemCandidate(n).ok, n).toBe(true);
    }
  });

  it("指代一律挡掉（用户：他的剑不要单独建词条，怕乱）", () => {
    for (const n of ["他的剑", "她的佩刀", "我的弓", "那把刀", "这把剑", "一只铃"]) {
      expect(isItemCandidate(n).ok, n).toBe(false);
    }
  });

  it("数量词开头的泛称也挡", () => {
    for (const n of ["一把剑", "两把刀", "一枚印"]) {
      expect(isItemCandidate(n).ok, n).toBe(false);
    }
  });

  it("纯类别名挡（「刀」「剑」不是专名）", () => {
    for (const n of ["剑", "刀", "弓", "丹"]) {
      expect(isItemCandidate(n).ok, n).toBe(false);
    }
  });

  it("消耗品与货币挡（用户：一份账单、一把刀没必要）", () => {
    for (const n of ["金疮药", "干粮", "铜钱", "银两", "火折子", "账单"]) {
      expect(isItemCandidate(n).ok, n).toBe(false);
    }
  });

  it("太短太长都挡", () => {
    expect(isItemCandidate("刀").ok).toBe(false);
    expect(isItemCandidate("一把特别特别特别特别特别特别长的剑名字").ok).toBe(false);
  });
});

describe("读 LLM 的答案", () => {
  const raw = [
    "WORTH|YES",
    "APPEARANCE|三尺长剑|玄铁|出鞘泛霜白|剑脊刻云雷纹|已开锋",
    "VITAL|YES",
    "CONTENT|前朝刀圣遗物，刃上有霜，出鞘则寒。",
  ].join("\n");

  it("四行都读对", () => {
    const p = parseItemCardAnswer(raw);
    expect(p.worth).toBe(true);
    expect(p.vital).toBe(true);
    expect(p.appearance).toEqual({
      form: "三尺长剑",
      material: "玄铁",
      look: "出鞘泛霜白",
      marks: "剑脊刻云雷纹",
      state: "已开锋",
    });
    expect(p.content).toContain("前朝刀圣");
  });

  it("WORTH|NO 就是不建（杂物的正常回答）", () => {
    expect(parseItemCardAnswer("WORTH|NO\nAPPEARANCE||||\nVITAL|NO\nCONTENT|").worth).toBe(false);
  });

  it("外观留空项不占位（用户：一开始没见到，因此没有介绍外观）", () => {
    // 五格：形制 | 材质 | 颜色 | 纹样 | 状态。中间三格留空，只有状态写了
    const p = parseItemCardAnswer("WORTH|YES\nAPPEARANCE|剑||||包装着\nVITAL|NO\nCONTENT|一柄剑");
    expect(p.appearance).toEqual({ form: "剑", state: "包装着" });
    expect(p.worth).toBe(true);
  });

  it("模型多打了解释也不炸", () => {
    const p = parseItemCardAnswer("好的，下面是结果：\nWORTH|YES\nAPPEARANCE|短匕|骨||\nVITAL|NO\nCONTENT|一把匕首");
    expect(p.worth).toBe(true);
    expect(p.appearance?.material).toBe("骨");
  });

  it("全空输出 → 不建", () => {
    expect(parseItemCardAnswer("").worth).toBe(false);
  });
});

describe("外观归并与描述", () => {
  it("只留五键、每个 40 字、空白丢掉", () => {
    const a = normalizeAppearance({ form: "  长剑  ", material: "玄".repeat(60), 乱写: "x" });
    expect(a.form).toBe("长剑");
    expect(a.material?.length).toBe(40);
    expect((a as any).乱写).toBeUndefined();
  });

  it("拼成一句话给提示词用，按形制→材质→颜色→纹样→状态", () => {
    expect(
      describeAppearance({ form: "长剑", material: "玄铁", look: "泛霜", marks: "云纹", state: "已开锋" })
    ).toBe("长剑，玄铁，泛霜，云纹，已开锋");
  });

  it("没外观就是空串（不硬编一个）", () => {
    expect(describeAppearance(undefined)).toBe("");
    expect(describeAppearance({})).toBe("");
  });
});

describe("建卡与覆盖：同一件东西只能有一条", () => {
  const round = 5;
  /**
   * 造一张物品卡。id 与 itemId 必须**由标题算出来**——
   * 真实的卡就是这样（`itemCardId(title, owner)`），
   * 手写一个假 id 会让"同名再遇"测成一个本来不存在的场景。
   */
  const mk = (over: Partial<SagaWorldCard> = {}) => {
    const title = String(over.title || "裹布的长剑");
    const id = itemCardId(title, "主角");
    return {
      id,
      title,
      category: "item",
      keys: [title],
      content: "一把用布裹着的剑，看不出材质。",
      depth: 3,
      enabled: true,
      reviewStatus: "approved",
      createdRound: 3,
      source: "item",
      itemId: id,
      aliases: [],
      appearance: { state: "裹着布" },
      avatarVersion: 1,
      ...over,
    } as SagaWorldCard;
  };

  it("第一次见到 → 建卡，itemId 定下", () => {
    const out = upsertItemCard([], {
      name: "风龙剑",
      owner: "主角",
      content: "剑身有霜纹",
      appearance: { form: "长剑", look: "泛霜" },
      vital: true,
      round,
    });
    expect(out.action).toBe("created");
    expect(out.card.itemId).toBeTruthy();
    expect(out.card.keys).toContain("风龙剑");
    expect(out.card.vital).toBe(true);
    expect(out.cards).toHaveLength(1);
  });

  it("同名再遇 → 只补空缺，不覆盖已写好的正文", () => {
    const before = mk({ title: "风龙剑", keys: ["风龙剑"], content: "玩家读过的说明" });
    const out = upsertItemCard([before], {
      name: "风龙剑",
      content: "新的一句",
      appearance: {},
      round,
    });
    expect(out.action).toBe("merged");
    expect(out.card.content).toBe("玩家读过的说明");
    expect(out.cards).toHaveLength(1);
  });

  /** 用户举的核心例子：裹布的剑 → 露出真容是神剑 */
  it("改名升级 → 旧名进别名、正文与外观就地覆盖、版本 +1", () => {
    const before = mk();
    const out = upsertItemCard([before], {
      name: "风龙剑",
      // LLM 从"布裂开、众人惊叹"里认出这是同一件，回一句 REPLACES
      replaces: "裹布的长剑",
      content: "布裂开，露出霜纹——前朝刀圣的佩剑。",
      appearance: { form: "三尺长剑", material: "玄铁", look: "出鞘泛霜", state: "已开锋" },
      vital: true,
      round: 7,
    });
    expect(out.action).toBe("upgraded");
    expect(out.cards).toHaveLength(1); // 不是多出一条
    expect(out.card.title).toBe("风龙剑");
    expect(out.card.aliases).toContain("裹布的长剑");
    expect(out.card.content).toContain("刀圣");
    expect(out.card.appearance?.material).toBe("玄铁"); // 旧外观被覆盖
    expect(out.card.avatarVersion).toBe(2); // 旧图作废
    expect(out.card.itemId).toBe(before.itemId); // 身份线没变
  });

  it("改名后旧名字仍能被检索到（用户：换个名字不能不认识）", () => {
    const before = mk();
    const out = upsertItemCard([before], {
      name: "风龙剑",
      replaces: "裹布的长剑",
      content: "真容",
      round: 7,
    });
    // 点旧名字「裹布的长剑」仍然命中这一条
    expect(matchCardByName("裹布的长剑", out.cards)?.title).toBe("风龙剑");
    // 点新名字更不用说
    expect(matchCardByName("风龙剑", out.cards)?.title).toBe("风龙剑");
  });

  it("第二次改名：两个旧名都留着（去重、最多 6 个）", () => {
    let cards = [mk()];
    cards = upsertItemCard(cards, { name: "风龙剑", replaces: "裹布的长剑", content: "真容", round: 7 }).cards;
    cards = upsertItemCard(cards, { name: "霜龙神剑", replaces: "风龙剑", content: "认主之后又换了名", round: 9 }).cards;
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe("霜龙神剑");
    expect(cards[0].aliases).toEqual(expect.arrayContaining(["裹布的长剑", "风龙剑"]));
  });

  it("同名不同归属是两件东西（主角的刀 ≠ 别人的同名刀）", () => {
    const out = upsertItemCard([mk({ title: "短刀" })], {
      name: "短刀",
      owner: "李红",
      content: "她的刀",
      round,
    });
    expect(out.cards).toHaveLength(2);
    expect(out.action).toBe("created");
  });

  it("模型把新物品误认成导入设定的新名字时，不得顶替原设定卡", () => {
    const imported = mk({
      id: "wc_import_canfang",
      title: "旧约残方",
      source: "import",
      itemId: undefined,
      keys: ["旧约残方", "残方", "旧约"],
      aliases: [],
      content: "半张残方是天门旧约的一部分；另一半在苏晚晴手中。",
      appearance: undefined,
      avatarVersion: 0,
    });
    const out = upsertItemCard([imported], {
      name: "陶瓶",
      replaces: "旧约残方",
      content: "盛金疮药的粗陶小瓶。",
      appearance: { form: "陶制小瓶", material: "粗陶" },
      vital: true,
      round: 2,
    });
    expect(out.action).toBe("created");
    expect(out.cards).toHaveLength(2);
    expect(out.cards[0]).toMatchObject({
      id: "wc_import_canfang",
      title: "旧约残方",
      content: "半张残方是天门旧约的一部分；另一半在苏晚晴手中。",
    });
    expect(out.cards[0].aliases).toEqual([]);
    expect(out.cards[1].title).toBe("陶瓶");
  });

  it("玩家手建卡即使 id 是 wc_item_ 形式，也不能被自动改名覆盖", () => {
    const player = mk({
      id: "wc_item_player_custom",
      title: "旧约残方",
      source: "player",
      itemId: undefined,
      content: "玩家亲手写下的关键线索。",
    });
    const out = upsertItemCard([player], {
      name: "陶瓶", replaces: "旧约残方", content: "粗陶药瓶", round: 2,
    });
    expect(out.action).toBe("created");
    expect(out.cards).toHaveLength(2);
    expect(out.cards[0]).toMatchObject({
      id: "wc_item_player_custom", title: "旧约残方", source: "player",
      content: "玩家亲手写下的关键线索。",
    });
  });

  it("早期物品卡缺 source 但有 itemId/确定性 id 时仍可正常改名", () => {
    const legacy = mk({ source: undefined as any, itemId: itemCardId("裹布的长剑", "主角") });
    const out = upsertItemCard([legacy], {
      name: "风龙剑", replaces: "裹布的长剑", content: "真容", round: 7,
    });
    expect(out.action).toBe("upgraded");
    expect(out.cards).toHaveLength(1);
    expect(out.card.title).toBe("风龙剑");
  });

  it("卡 id 是确定性的（同名同归属反复获得不会变两张）", () => {
    expect(itemCardId("风龙剑", "主角")).toBe(itemCardId("风龙剑", "主角"));
    expect(itemCardId("风龙剑", "主角")).not.toBe(itemCardId("风龙剑", "李红"));
  });
});

describe("账本白名单不能吞掉新字段", () => {
  it("itemId / aliases / appearance / vital / avatarVersion 读回来都还在", () => {
    const raw = {
      id: "wc_item_a",
      title: "风龙剑",
      category: "item",
      keys: ["风龙剑", "裹布的长剑"],
      content: "前朝刀圣的佩剑",
      depth: 3,
      enabled: true,
      reviewStatus: "approved",
      createdRound: 7,
      source: "item",
      itemId: "wc_item_a",
      aliases: ["裹布的长剑"],
      appearance: { form: "三尺长剑", material: "玄铁", state: "已开锋" },
      vital: true,
      avatarVersion: 2,
    };
    const card = normalizeWorldCard(raw)!;
    expect(card.itemId).toBe("wc_item_a");
    expect(card.aliases).toEqual(["裹布的长剑"]);
    expect(card.appearance).toMatchObject({ material: "玄铁" });
    expect(card.vital).toBe(true);
    expect(card.avatarVersion).toBe(2);
  });

  it("老卡没有这些字段也不报错（不硬塞空壳）", () => {
    const card = normalizeWorldCard({
      id: "wc1",
      title: "天机阁",
      category: "faction",
      keys: ["天机阁"],
      content: "掌天下耳目",
      depth: 2,
      enabled: true,
      reviewStatus: "approved",
      createdRound: 1,
      source: "import",
    })!;
    expect(card.appearance).toBeUndefined();
    expect(card.itemId).toBeUndefined();
    expect(card.avatarVersion).toBeUndefined();
  });
});

describe("提示词", () => {
  it("建卡提示词问四件事，且明确「不值得」的判据", () => {
    const p = buildItemCardPrompt({ name: "风龙剑", evidence: "布裂开，露出霜纹。众人惊叹。" });
    expect(p).toContain("WORTH");
    expect(p).toContain("APPEARANCE");
    expect(p).toContain("VITAL");
    expect(p).toContain("CONTENT");
    expect(p).toContain("不值得");
  });

  it("提示词必须带上已有词条名——不给它，模型永远填不出 REPLACES", () => {
    const p = buildItemCardPrompt({
      name: "风龙剑",
      evidence: "布裂开，露出霜纹。",
      existing: ["裹布的长剑", "配好的药"],
    });
    expect(p).toContain("裹布的长剑");
    expect(p).toContain("REPLACES");
  });

  it("没有已有词条时不硬塞一份空清单", () => {
    const p = buildItemCardPrompt({ name: "风龙剑", existing: [] });
    expect(p).not.toContain("已经记过的物品词条");
  });

  it("生图提示词没有人物（物品要的是静物特写）", () => {
    const p = composeItemPrompt({ title: "风龙剑", appearance: { form: "长剑", look: "泛霜" } });
    expect(p).toContain("风龙剑");
    expect(p).toContain("无人物");
    expect(p).not.toContain("立绘");
  });
});

describe("证据句提取", () => {
  const text = "他把布解开。布裂开，露出一柄长剑，众人惊叹。李红退后半步。";

  it("挑出提到这件东西的句子（原句，不摘要）", () => {
    const e = itemEvidenceOf(text, "长剑");
    expect(e).toContain("露出一柄长剑");
    expect(e).toContain("众人惊叹");
  });

  it("名字没原样出现时给最后几句（让模型自己判断是不是在说它）", () => {
    const e = itemEvidenceOf(text, "风龙剑");
    expect(e).toContain("李红退后半步");
  });
});

/**
 * 接线守卫：这四段任何一段断了，前面写的全部是死的。
 */
describe("接线：引擎、路由、界面", () => {
  const engine = readFileSync(join(__dirname, "game-engine.ts"), "utf8");
  const page = readFileSync(join(__dirname, "../../app/gamesaga/[sagaId]/page.tsx"), "utf8");
  const wb = readFileSync(join(__dirname, "../../components/game/saga/WorldWorkbench.tsx"), "utf8");

  it("引擎在写回账本前建物品词条，且过了硬闸", () => {
    expect(engine).toContain("isItemCandidate(c.name).ok");
    expect(engine).toContain("buildItemCardPrompt({");
    expect(engine).toContain("upsertItemCard(ledgerForSync.worldCards");
  });

  it("关键物品才自动画，且跟总开关走", () => {
    // 2026-12-02 翻面：物品自动画有自己的一把钥匙（autoItemImage），不再跟角色共用 autoAvatar
    expect(engine).toContain("judged.vital && session.sagaId && (await autoItemImageEnabled())");
    expect(engine).toContain("generateItemImage({ sagaId: session.sagaId, cardId: up.card.id })");
  });

  it("物品栏按 avatarVersion 显示图，没有图回退到字", () => {
    expect(page).toContain("itemCardByName.get(i.name)");
    expect(page).toContain("bp-cell-img");
    expect(page).toContain("/items/image?cardId=");
  });

  it("物品详情能画一张", () => {
    expect(page).toContain("drawItemImage(detailItem.name)");
    expect(page).toContain("bp-detail-img");
  });

  it("世界卡的物品卡能填外观", () => {
    expect(wb).toContain('draft.category === "item"');
    expect(wb).toContain("appearance: draft.appearance");
  });
});

/**
 * 成交判据（2026-11-30 真跑抓到）。
 *
 * 现场：玩家「用二十文买下老黄那柄长刀」，正文写了接钱、取包袱递过来，
 * 但这一轮不掷骰 → outcome=undecided → `IC|gain` 被整条挡掉：
 * 正文有刀、背包没有、物品词条也建不起来。
 */
describe("正文里有没有成交", () => {
  it("买了就是买到了", () => {
    const n = "你从腰间摸出二十文铜钱，摊在手心，买下了那柄长刀。";
    expect(handoverLooksDone(n, "长刀")).toBe(true);
  });

  it("递过来也算", () => {
    const n = "老黄从船舱暗格取出一个灰布长条包袱，递到你手里。";
    expect(handoverLooksDone(n, "灰布长条包袱")).toBe(true);
  });

  it("被喝止不算（这就是这道闸存在的理由）", () => {
    const n = "你的手刚伸过去，巡丁的刀鞘就压了下来，喝止了你。";
    expect(handoverLooksDone(n, "铜牌")).toBe(false);
  });

  it("只在问价不算", () => {
    const n = "你问了价，二十文，老黄没松口。";
    expect(handoverLooksDone(n, "长刀")).toBe(false);
  });

  it("空正文不炸", () => {
    expect(handoverLooksDone("", "刀")).toBe(false);
  });
});
