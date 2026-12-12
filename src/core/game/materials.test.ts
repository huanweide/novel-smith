import { describe, it, expect } from "vitest";
import {
  cardsFromMaterials,
  mergeMaterials,
  BACKBONE_CATEGORIES,
  RESIDENT_QUOTA,
  MAX_IMPORT,
  repairImportedCategories,
} from "./materials";
import type { SagaWorldCard } from "./narrative/types";

/**
 * 世界素材池（2026-11-28）。
 *
 * 真机病：小说项目里写满了人族、地理、势力、货币，进游戏本世界卡是空的——
 * 素材躺在快照里，账本从来没人搬。这里钉的是"搬"的四条规矩：
 * 骨架常驻、其余触发、同名去重、常驻有名额。
 */

describe("世界书条目 → 世界卡", () => {
  it("标题、分类、正文、关键词原样搬过来", () => {
    const { cards } = cardsFromMaterials({
      lore: [
        { title: "人族", category: "creature", keys: ["人族", "凡人"], content: "九州主体，寿七十。", insertionOrder: 80 },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe("人族");
    expect(cards[0].category).toBe("creature");
    expect(cards[0].keys).toEqual(["人族", "凡人"]);
    expect(cards[0].content).toContain("寿七十");
    // 作者确认过的东西不该再让玩家点一次确认
    expect(cards[0].reviewStatus).toBe("approved");
    expect(cards[0].source).toBe("import");
  });

  it("骨相类常驻，其余触发", () => {
    const { cards } = cardsFromMaterials({
      lore: [
        { title: "天临城", category: "geography", content: "北境首府。" },
        { title: "归墟社", category: "faction", content: "暗杀行会。" },
        { title: "青锋剑", category: "item", content: "一柄断剑。" },
        { title: "裴钧传", category: "character_relationship", content: "北境第一。" },
      ],
    });
    const depth = Object.fromEntries(cards.map((c) => [c.title, c.depth]));
    expect(depth["天临城"]).toBe(2);
    expect(depth["归墟社"]).toBe(2);
    expect(depth["青锋剑"]).toBe(3);
    expect(depth["裴钧传"]).toBe(3);
  });

  it("小说侧标了常驻、但不是骨相类 → 降为触发（一把剑不配每轮占位）", () => {
    const { cards } = cardsFromMaterials({
      lore: [{ title: "青锋剑", category: "item", content: "断剑。", depth: 1 }],
    });
    expect(cards[0].depth).toBe(3);
  });

  /**
   * 默认值不是意愿（2026-11-28 真机）。
   *
   * 库里 20 条世界书的 depth 全是 `3`——那是数据库默认值，作者从没选过。
   * 若按"depth≤2 才算愿意常驻"来判，一条常驻都没有：玩家说「往东走」时
   * 一个专有名词都命中不了，二十条设定全军覆没。
   */
  it("骨相类即使原 depth 是默认的 3 也常驻；只有明确标 4 才让位", () => {
    const { cards } = cardsFromMaterials({
      lore: [
        { title: "货币与稀缺资源", category: "economy", content: "银两与灵石。", depth: 3 },
        { title: "地渊裂隙", category: "geography", content: "大渊之下。", depth: 4 },
      ],
    });
    const byTitle = Object.fromEntries(cards.map((c) => [c.title, c]));
    expect(byTitle["货币与稀缺资源"].depth).toBe(2);
    expect(byTitle["地渊裂隙"].depth).toBe(4);
  });

  it("常驻名额封顶：超出的降为触发，不丢", () => {
    const lore = Array.from({ length: RESIDENT_QUOTA + 5 }, (_, i) => ({
      title: `州志第${i}卷`,
      category: "geography",
      content: `第 ${i} 州。`,
    }));
    const { cards, stats } = cardsFromMaterials({ lore });
    expect(cards.filter((c) => c.depth <= 2)).toHaveLength(RESIDENT_QUOTA);
    expect(stats.demoted).toBe(5);
    expect(cards).toHaveLength(RESIDENT_QUOTA + 5); // 一条都没丢
  });

  it("标题太短 / 空的条目直接不做卡", () => {
    const { cards } = cardsFromMaterials({
      lore: [{ title: "", content: "空的" }, { title: "一", content: "单字" }],
    });
    expect(cards).toEqual([]);
  });

  it("未知分类落到 custom，不让脏值进 15 类白名单外", () => {
    const { cards } = cardsFromMaterials({
      lore: [{ title: "不知所谓", category: "其实是瞎写的", content: "x" }],
    });
    expect(cards[0].category).toBe("custom");
  });

  /**
   * 小说侧分类 → 游戏本 15 类的翻译（2026-11-28 真机）。
   *
   * 三垣江湖 20 条世界书里，总纲的 category 是 `worldview`、货币是 `economy`。
   * 这两个不在 15 类白名单里，一律落 custom 的后果是：**最该常驻的总纲变成"提到才带"**，
   * 而玩家永远不会在正文里写出"三垣江湖总纲"这五个字。
   */
  it("worldview → 法则（常驻）、economy → 货币（常驻）、plot → 自定义（触发）", () => {
    const { cards } = cardsFromMaterials({
      lore: [
        { title: "三垣江湖总纲", category: "worldview", content: "一句话说清这个世界。" },
        { title: "货币与稀缺资源", category: "economy", content: "银锭与丹砂。" },
        { title: "核心冲突与主线", category: "plot", content: "争一条龙脉。" },
      ],
    });
    const byTitle = Object.fromEntries(cards.map((c) => [c.title, c]));
    expect(byTitle["三垣江湖总纲"].category).toBe("law");
    expect(byTitle["三垣江湖总纲"].depth).toBe(2);
    expect(byTitle["货币与稀缺资源"].category).toBe("currency");
    expect(byTitle["货币与稀缺资源"].depth).toBe(2);
    expect(byTitle["核心冲突与主线"].category).toBe("custom");
    expect(byTitle["核心冲突与主线"].depth).toBe(3);
  });
});

describe("结构化表格行 → 世界卡", () => {
  const personTable = {
    name: "裴氏家谱",
    category: "person",
    columns: [
      { key: "name", label: "姓名" },
      { key: "live", label: "住处" },
      { key: "note", label: "备注" },
    ],
    rows: [
      { row_id: 1, name: "裴钧", live: "天临城北宅", note: "北境第一" },
      { row_id: 2, name: "裴旻", live: "天临城北宅" },
    ],
  };

  it("一行一个实体，正文由其余列拼成", () => {
    const { cards, stats } = cardsFromMaterials({ tables: [personTable] });
    expect(cards).toHaveLength(2);
    expect(cards[0].title).toBe("裴钧");
    expect(cards[0].content).toContain("住处：天临城北宅");
    expect(cards[0].content).toContain("备注：北境第一");
    expect(cards[0].content).not.toContain("姓名：裴钧"); // 身份列不进正文
    expect(stats.fromTables).toBe(2);
  });

  it("人物表的行归到角色关系类，且一律触发", () => {
    const { cards } = cardsFromMaterials({ tables: [personTable] });
    expect(cards[0].category).toBe("character_relationship");
    expect(cards[0].depth).toBe(3);
  });

  it("属性表 / 时间线表不转卡（那是填表引擎的算草纸）", () => {
    const { cards } = cardsFromMaterials({
      tables: [
        { ...personTable, category: "attribute" },
        { ...personTable, category: "timeline" },
      ],
    });
    expect(cards).toEqual([]);
  });

  it("没有身份列 / 身份为空的行跳过", () => {
    const { cards } = cardsFromMaterials({
      tables: [
        {
          name: "空表",
          category: "person",
          columns: [{ key: "name", label: "姓名" }],
          rows: [{ row_id: 1 }, { row_id: 2, name: "" }],
        },
      ],
    });
    expect(cards).toEqual([]);
  });
});

describe("同名去重与顺序", () => {
  it("世界书条目赢过表格行：同一个裴钧只留传记那条", () => {
    const { cards, stats } = cardsFromMaterials({
      lore: [{ title: "裴钧", category: "character_relationship", content: "北境第一，右手缺一指。" }],
      tables: [
        {
          name: "裴氏家谱",
          category: "person",
          columns: [{ key: "name", label: "姓名" }, { key: "live", label: "住处" }],
          rows: [{ row_id: 1, name: "裴钧", live: "天临城北宅" }],
        },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0].content).toContain("右手缺一指");
    expect(stats.duplicated).toBe(1);
  });

  it("世界书按 insertionOrder 降序排（作者定的优先级要留下来）", () => {
    const { cards } = cardsFromMaterials({
      lore: [
        { title: "次要", category: "custom", insertionOrder: 20, content: "a" },
        { title: "总纲", category: "custom", insertionOrder: 100, content: "b" },
      ],
    });
    expect(cards.map((c) => c.title)).toEqual(["总纲", "次要"]);
  });

  it("超上限要报数，不静默吞", () => {
    const lore = Array.from({ length: MAX_IMPORT + 7 }, (_, i) => ({
      title: `条目${i}号`,
      category: "custom",
      content: "x",
    }));
    const { cards, stats } = cardsFromMaterials({ lore });
    expect(cards).toHaveLength(MAX_IMPORT);
    expect(stats.truncated).toBe(7);
  });
});

describe("再导一次：幂等、只补空白", () => {
  const card = (p: Partial<SagaWorldCard> & { title: string }): SagaWorldCard => ({
    id: `id_${p.title}`,
    title: p.title,
    category: p.category ?? "custom",
    keys: p.keys ?? [p.title],
    content: p.content ?? "",
    depth: p.depth ?? 3,
    enabled: p.enabled ?? true,
    reviewStatus: p.reviewStatus ?? "approved",
    createdRound: 1,
    source: p.source ?? "import",
  });

  it("同名已存在 → 不重复添加", () => {
    const existing = [card({ title: "天临城", content: "北境首府。" })];
    const incoming = [card({ title: "天临城", content: "北境首府，城高九丈。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards).toHaveLength(1);
    expect(r.added).toBe(0);
    // 玩家手里已经有正文，不被覆盖
    expect(r.cards[0].content).toBe("北境首府。");
  });

  it("原来正文是空的 → 用素材补上", () => {
    const existing = [card({ title: "人族", content: "" })];
    const incoming = [card({ title: "人族", content: "九州主体，寿七十。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].content).toBe("九州主体，寿七十。");
    expect(r.filled).toBe(1);
  });

  it("关键词只有标题时 → 补上素材的别名，不动其它", () => {
    const existing = [card({ title: "人族", keys: ["人族"], content: "已有正文。" })];
    const incoming = [card({ title: "人族", keys: ["人族", "凡人", "百姓"], content: "别的正文。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].keys).toEqual(["人族", "凡人", "百姓"]);
    expect(r.cards[0].content).toBe("已有正文。");
  });

  it("自动登记来的空壳卡（pending 且没正文）被素材补上后转已确认", () => {
    const existing = [card({ title: "北宅", content: "", reviewStatus: "pending", source: "entity" })];
    const incoming = [card({ title: "北宅", content: "裴家老宅，三进。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].reviewStatus).toBe("approved");
    expect(r.cards[0].content).toBe("裴家老宅，三进。");
  });

  it("连着导两次结果一样（幂等）", () => {
    const incoming = [
      card({ title: "天临城", category: "geography", content: "北境首府。" }),
      card({ title: "人族", category: "creature", content: "九州主体。" }),
    ];
    const first = mergeMaterials([], incoming);
    const second = mergeMaterials(first.cards, incoming);
    expect(second.added).toBe(0);
    expect(second.cards).toHaveLength(first.cards.length);
    expect(second.cards.map((c) => c.title)).toEqual(first.cards.map((c) => c.title));
  });
});

describe("骨相白名单本身", () => {
  it("地理 / 势力 / 种族 在内，物品 / 功法 / 历史 在外", () => {
    expect(BACKBONE_CATEGORIES.has("geography")).toBe(true);
    expect(BACKBONE_CATEGORIES.has("faction")).toBe(true);
    expect(BACKBONE_CATEGORIES.has("creature")).toBe(true);
    expect(BACKBONE_CATEGORIES.has("item")).toBe(false);
    expect(BACKBONE_CATEGORIES.has("technique")).toBe(false);
    expect(BACKBONE_CATEGORIES.has("history")).toBe(false);
  });
});

describe("自动登记的空壳卡不该压着作者写的传记", () => {
  const card = (p: Partial<SagaWorldCard> & { title: string }): SagaWorldCard => ({
    id: `id_${p.title}`,
    title: p.title,
    category: p.category ?? "custom",
    keys: p.keys ?? [p.title],
    content: p.content ?? "",
    depth: p.depth ?? 3,
    enabled: p.enabled ?? true,
    reviewStatus: p.reviewStatus ?? "approved",
    createdRound: 1,
    source: p.source ?? "import",
  });

  /**
   * 真机场景（2026-11-28 自查）：玩到第 30 轮，"裴钧"早被引擎登记成一句"北境第一"，
   * 玩家点「再导一次」，作者写的三百字传记进不来——因为同名已存在，而"只补空白"
   * 只在正文为空时才填。于是一句话永远压着传记，玩家还以为导入失败了。
   */
  it("引擎登记的一句话卡 → 被素材的完整正文替换，并标成 import", () => {
    const existing = [card({ title: "裴钧", content: "北境第一", source: "entity", reviewStatus: "pending" })];
    const incoming = [card({ title: "裴钧", content: "北境第一，右手缺一指，掌镇武司北衙十七年，与陆沉舟有旧怨。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].content).toContain("右手缺一指");
    expect(r.cards[0].source).toBe("import");
    expect(r.cards[0].reviewStatus).toBe("approved");
    expect(r.filled).toBe(1);
  });

  it("玩家手改过的长正文不被覆盖（40 字以上就不动）", () => {
    const mine = "这是我亲手写的设定，写了很长很长一段，讲了裴钧的出身、师承、旧伤，以及他为什么离开北衙。";
    const existing = [card({ title: "裴钧", content: mine, source: "player" })];
    const incoming = [card({ title: "裴钧", content: "作者写的另一版传记，也很长很长很长很长很长很长很长很长。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].content).toBe(mine);
  });

  it("已经是 import 的卡不再被反复改写（幂等）", () => {
    const existing = [card({ title: "裴钧", content: "作者写的传记，够长了够长了够长了够长了够长了。", source: "import" })];
    const incoming = [card({ title: "裴钧", content: "新版传记，比原来还长还长还长还长还长还长还长还长还长。" })];
    const r = mergeMaterials(existing, incoming);
    expect(r.cards[0].content).toContain("作者写的传记");
    expect(r.filled).toBe(0);
  });
});

/**
 * 没写分类的素材不能一律塞「自定义」（2026-11-30）。
 *
 * 用户：「世界卡 包括物品都需要有对应，**不能乱**，世界卡不是一堆吗」。
 * 真机：107 条素材的 `category` 全是空的，标题全是「分组名 · 具体名字」。
 * 旧逻辑 `normCategory(undefined)` → custom，于是 107 张卡全堆在「自定义」，
 * 势力、地理、力量体系、旧事混成一坨——比空账本好，但仍然是一片乱。
 */
describe("分类：没写 category 也要归位", () => {
  const cat = (title: string, category?: string) =>
    cardsFromMaterials({ lore: [{ title, ...(category ? { category } : {}), content: "正文" }] }).cards[0]
      .category;

  it("九项分组名各自归位（这是设定流程自己定的分组，不是任意数据）", () => {
    expect(cat("势力人群 · 三垣江湖")).toBe("faction");
    expect(cat("地理据点 · 临江渡")).toBe("geography");
    expect(cat("力量与代价 · 天机斗衡")).toBe("magic_system");
    expect(cat("世界规则 · 官盐场")).toBe("law");
    expect(cat("事例故事 · 隐榜三十六")).toBe("history");
  });

  it("作者写了分类，以作者为准（前缀不许抢）", () => {
    expect(cat("势力人群 · 某样东西", "item")).toBe("item");
    expect(cat("地理据点 · 某件事", "history")).toBe("history");
  });

  it("没有前缀的标题交给分类器——它认类别名词，不认专名（实测边界）", () => {
    // 认：「帮派」「货币」这类类别词
    expect(cat("帮派")).toBe("faction");
    expect(cat("货币")).toBe("currency");
    // 不认：具体专名（「照夜剑宗」「临江渡」都判不出）——
    // 这类只能靠作者写分类，或者靠标题前缀。写清楚，免得以后误以为它全能。
    expect(cat("照夜剑宗")).toBe("custom");
  });

  it("认不出的才落 custom——不是「没分类就一律自定义」", () => {
    expect(cat("自由补充 · 一些零碎想法")).toBe("custom");
  });

  it("空标题根本不建卡（不是塞一张 custom 空壳）", () => {
    const out = cardsFromMaterials({ lore: [{ title: "   ", content: "正文" }] });
    expect(out.cards).toHaveLength(0);
  });
});

/**
 * 已经落库的错分类卡要能修（2026-11-30）。
 *
 * 补搬先上线、分类后修，中间那批卡是真进了库的：真机 107 张全 custom。
 * 不修的话，玩家打开工作台看到的仍然是「自定义 107」，等于这次修复没发生。
 */
describe("修已落库的错分类卡", () => {
  const mk = (over: Partial<SagaWorldCard>): SagaWorldCard =>
    ({
      id: "x",
      title: "势力人群 · 三垣江湖",
      category: "custom",
      keys: [],
      content: "",
      depth: 3,
      enabled: true,
      reviewStatus: "approved",
      createdRound: 0,
      source: "import",
      ...over,
    }) as SagaWorldCard;

  it("import 卡的 custom 会被归位", () => {
    const out = repairImportedCategories([mk({})]);
    expect(out.changed).toBe(1);
    expect(out.cards[0].category).toBe("faction");
  });

  it("玩家自己建的卡一个字不碰（source 不是 import）", () => {
    const own = mk({ source: "entity", title: "势力人群 · 我编的" });
    const out = repairImportedCategories([own]);
    expect(out.changed).toBe(0);
    expect(out.cards[0].category).toBe("custom");
  });

  it("已经有明确分类的卡不碰（那是作者或分类器给过的答案）", () => {
    const out = repairImportedCategories([mk({ category: "item" })]);
    expect(out.changed).toBe(0);
    expect(out.cards[0].category).toBe("item");
  });

  it("骨相类别会连带修正注入深度（常驻 vs 触发）", () => {
    // faction 不在骨相白名单里 → 触发（3）；law 在 → 常驻（2）
    const out = repairImportedCategories([mk({ title: "世界规则 · 官盐场", depth: 3 })]);
    expect(out.cards[0].category).toBe("law");
    expect(out.cards[0].depth).toBe(2);
  });

  it("空输入不炸", () => {
    expect(repairImportedCategories([]).changed).toBe(0);
  });
});
