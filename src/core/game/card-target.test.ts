import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { resolveClickTarget, matchCardByName } from "./card-target";

/**
 * 点名字开哪张卡（2026-11-30）。
 *
 * 真实毛病：正文点「镇武司」（一个势力），开出来是「路人·镇武司」的人物面板——
 * 五层属性、交谈、套话全在，而它根本不是一个人。
 * 根因不是人物面板写错了，是**没人问过这个名字是什么**。
 */

/** 这个世界书的真实形态：组织与它的随身物件同名（「镇武司」⊂「皇朝与镇武司」⊂「镇武司令牌」） */
const realCards = [
  { title: "皇朝与镇武司", category: "faction" },
  { title: "镇武司令牌", category: "item" },
  { title: "临江渡", category: "geography" },
];

describe("点开哪张卡", () => {
  it("词典判出势力 → 势力卡", () => {
    expect(
      resolveClickTarget({ name: "归墟社", hotspotKind: "faction", isKnownPerson: false })
    ).toEqual({ kind: "card", category: "faction" });
  });

  it("词典判出物品 → 物品卡", () => {
    expect(
      resolveClickTarget({ name: "照夜刀", hotspotKind: "item", isKnownPerson: false })
    ).toEqual({ kind: "card", category: "item" });
  });

  it("词典判出地点 → 地理卡", () => {
    expect(
      resolveClickTarget({ name: "断桥", hotspotKind: "place", isKnownPerson: false })
    ).toEqual({ kind: "card", category: "geography" });
  });

  it("真机案例：镇武司被语义检测当成「称呼」，靠包含兜底开势力卡而不是人物面板", () => {
    // 第二版（同日）：不止要"开势力板块"，还要落到那张卡——命中「皇朝与镇武司」
    expect(
      resolveClickTarget({
        name: "镇武司",
        hotspotKind: "character",
        isKnownPerson: false,
        cards: realCards,
      })
    ).toMatchObject({ kind: "card", category: "faction", title: "皇朝与镇武司" });
  });

  it("同名既像组织又像道具时，组织优先（人喊它是在指衙门，不是腰带上的牌子）", () => {
    const out = resolveClickTarget({
      name: "镇武司",
      hotspotKind: "other",
      cards: realCards,
    });
    expect(out).toMatchObject({ kind: "card", category: "faction", title: "皇朝与镇武司" });
  });

  it("已知角色优先当人——哪怕世界卡里也有同名条目", () => {
    expect(
      resolveClickTarget({
        name: "老黄",
        hotspotKind: "faction",
        isKnownPerson: true,
        cards: realCards,
      })
    ).toEqual({ kind: "person" });
  });

  it("没有任何对应卡 → 回落人物面板（兜底能力，不是默认答案）", () => {
    expect(
      resolveClickTarget({ name: "路人甲", hotspotKind: "character", cards: realCards })
    ).toEqual({ kind: "person" });
  });

  it("单字名字不参与包含兜底（「刀」「城」会误配一大片）", () => {
    expect(resolveClickTarget({ name: "刀", hotspotKind: "character", cards: realCards })).toEqual({
      kind: "person",
    });
  });

  it("精确同名优先于包含（「临江渡」就是那张地理卡）", () => {
    expect(
      resolveClickTarget({
        name: "临江渡",
        hotspotKind: "other",
        cards: [...realCards, { title: "临江渡", category: "geography" }],
      })
    ).toMatchObject({ kind: "card", category: "geography", title: "临江渡" });
  });

  it("空名字不炸", () => {
    expect(resolveClickTarget({ name: "  ", hotspotKind: "faction" })).toEqual({ kind: "person" });
  });

  it("词典给 character 但卡里没有 → 人；给 character 且卡里有 → 卡", () => {
    expect(resolveClickTarget({ name: "无名", hotspotKind: "character" })).toEqual({ kind: "person" });
    expect(
      resolveClickTarget({
        name: "镇武司",
        hotspotKind: "character",
        cards: realCards,
      })
    ).toMatchObject({ kind: "card", category: "faction", title: "皇朝与镇武司" });
  });

  it("15 类世界卡都能点开对应模块（不是只接人/地/物/势四种）", () => {
    /**
     * 2026-11-30 傍晚口径变更：用户「世界卡不是一堆吗」。
     * 原来这条测的是「其余 12 类不硬塞模块」，那是上一版的保守做法；
     * 现在既然正文里能点到「护民」（侠道四证）、「心卡」（心相域体系），
     * 就该开到那一类，而不是一律当路人。
     */
    const cases: Array<[string, string]> = [
      ["某体系", "magic_system"],
      ["三百年前", "history"],
      ["盐铁律", "law"],
      ["侠道四证", "culture"],
      ["银两", "currency"],
      ["核心冲突", "custom"],
    ];
    for (const [name, category] of cases) {
      expect(
        resolveClickTarget({ name, hotspotKind: "other", cards: [{ title: name, category }] })
      ).toMatchObject({ kind: "card", category, title: name });
    }
  });

  it("人物关系卡不开「关系说明」，仍然开人（能交谈才是他要的）", () => {
    expect(
      resolveClickTarget({
        name: "裴无咎",
        hotspotKind: "other",
        cards: [{ title: "裴无咎", category: "character_relationship" }],
      })
    ).toEqual({ kind: "person" });
  });
});

/**
 * 接线守卫：判据写了没人用，等于没写。
 */
describe("接线：页面真的先问再开", () => {
  const page = readFileSync(join(__dirname, "../../app/gamesaga/[sagaId]/page.tsx"), "utf8");
  const route = readFileSync(join(__dirname, "../../app/api/game/saga/[sagaId]/route.ts"), "utf8");

  it("点名字走 resolveClickTarget，不再无条件开人物面板", () => {
    expect(page).toContain("resolveClickTarget({");
    expect(page).toContain("hotspotKind: hotspotIndex.get(name)");
    expect(page).toContain("setWorldFocus(target.category)");
  });

  it("账本世界卡并进可点词典（不然运行时长出来的卡一律当路人）", () => {
    expect(page).toContain("...(saga?.cardIndex || [])");
  });

  it("路由给出卡名索引，且**必须带触发词**（照夜刀只在 keys 里）", () => {
    expect(route).toContain("cardIndex:");
    expect(route).toContain('title: String(c.title || "").trim()');
    expect(route).toContain("keys: (Array.isArray(c.keys) ? c.keys : [])");
    // 仍然不许带正文：把 content 塞进来会让主响应翻十倍
    expect(route).not.toContain("content: c.content");
  });

  it("点名字落在那一张卡上，不是只切板块", () => {
    // 命中卡时用卡名，没命中才用玩家点的词（那是新建的标题）
    expect(page).toContain("setWorldFocusName(target.title || name)");
  });

  it("世界工作台用同一条判据找卡，并切到那张卡所在板块", () => {
    const wb = readFileSync(join(__dirname, "../../components/game/saga/WorldWorkbench.tsx"), "utf8");
    expect(wb).toContain("matchCardByName(initialTitle, cards)");
    // 卡在别的板块时必须切过去，否则卡片不在当前列表里，玩家看到的是空
    expect(wb).toContain("setModule(hit.category)");
    expect(wb).toContain("setOpenId(hit.id)");
  });

  it("命中后要滚到那张卡、并且把编辑区装上（不然和没命中一样）", () => {
    const wb = readFileSync(join(__dirname, "../../components/game/saga/WorldWorkbench.tsx"), "utf8");
    // 40 张里命中第 37 张：不滚，玩家只看见前 8 张
    expect(wb).toContain("data-card-id={c.id}");
    expect(wb).toContain("scrollIntoView({ block: \"center\"");
    // 必须轮询等卡片出现：等两帧会扑空（真机实测 scrollTop 恒为 0）
    expect(wb).toContain("requestAnimationFrame(scrollToCard)");;
    // 只设 openId 只描边，右栏还是空的
    expect(wb).toContain("setDraft({");
  });
});

/**
 * 名字后缀判类别（2026-11-30）。
 *
 * 「镇武司」是语义检测扫出来的称呼：不在角色卡里、素材里也没有同名条目。
 * 前两条路都不中，只能靠中文构词常识——叫「…司」的是机构，不是人。
 */
describe("没有卡可依时，按名字猜类别", () => {
  it("镇武司 → 势力（真机案例：它是个衙门，不是一个人）", () => {
    expect(resolveClickTarget({ name: "镇武司", hotspotKind: "character" })).toEqual({
      kind: "card",
      category: "faction",
    });
  });

  it("机构后缀都判势力", () => {
    for (const n of ["青蛟帮", "归墟社", "纸鸢会", "白鹿书院", "地听会"]) {
      expect(resolveClickTarget({ name: n, hotspotKind: "character" }).kind).toBe("card");
    }
  });

  it("地名后缀判地理", () => {
    expect(resolveClickTarget({ name: "断桥", hotspotKind: "other" })).toEqual({
      kind: "card",
      category: "geography",
    });
    expect(resolveClickTarget({ name: "临江渡", hotspotKind: "other" })).toEqual({
      kind: "card",
      category: "geography",
    });
  });

  it("物件后缀判物品", () => {
    expect(resolveClickTarget({ name: "照夜刀", hotspotKind: "character" })).toEqual({
      kind: "card",
      category: "item",
    });
  });

  it("普通人名不猜（老黄 / 沈少爷 仍是人）", () => {
    for (const n of ["老黄", "沈少爷", "林舟", "黄老九"]) {
      expect(resolveClickTarget({ name: n, hotspotKind: "character" })).toEqual({ kind: "person" });
    }
  });

  it("已知角色优先于后缀——「樊家」是人名记号时不能被当成势力", () => {
    expect(resolveClickTarget({ name: "樊家", hotspotKind: "character", isKnownPerson: true })).toEqual({
      kind: "person",
    });
  });

  it("真卡片优先于后缀猜测（有卡就按卡走，且带上卡名）", () => {
    expect(
      resolveClickTarget({
        name: "醉仙楼",
        hotspotKind: "other",
        cards: [{ title: "醉仙楼", category: "geography" }],
      })
    ).toMatchObject({ kind: "card", category: "geography", title: "醉仙楼" });
  });
});

/**
 * 落到「那一张卡」上（2026-11-30 傍晚，用户补刀第二条）。
 *
 * 用户原话：「世界卡 包括物品都需要有对应，不能乱，世界卡不是一堆吗」。
 *
 * 真实形态（三垣江湖那本，19 张世界卡）：正文里出现的名字，多数**不在标题里**——
 *   「照夜刀」     → 卡名「逆刃刀魂（金手指）」，只在 keys 里
 *   「临江渡」     → 卡名「九域三十六州地理」，只在 keys 里
 *   「镇武司」     → 卡名「皇朝与镇武司」，标题包含
 *   「天机阁」     → 卡名「天机斗衡与隐榜」/「五大神秘组织」，两处 keys 都有
 * 只按标题精确匹配，前两个都找不到 → 每次点都新建一张重复卡，越点越乱。
 */
const realWorldCards = [
  { title: "逆刃刀魂（金手指）", category: "item", keys: ["照夜刀", "刀魂", "前朝刀圣"] },
  { title: "九域三十六州地理", category: "geography", keys: ["临江渡", "断桥", "归墟裂口"] },
  { title: "皇朝与镇武司", category: "faction", keys: ["镇武司", "绣衣司"] },
  { title: "五大神秘组织", category: "faction", keys: ["天机阁", "地听会", "归墟社"] },
  { title: "配好的药", category: "item", keys: ["配好的药"] },
  { title: "苏问渠", category: "character_relationship", keys: ["苏问渠"] },
];

describe("找到那一张卡：标题 → 触发词 → 包含", () => {
  it("照夜刀 命中「逆刃刀魂（金手指）」这张物品卡", () => {
    const out = resolveClickTarget({ name: "照夜刀", hotspotKind: "character", cards: realWorldCards });
    expect(out).toMatchObject({ kind: "card", category: "item", title: "逆刃刀魂（金手指）" });
  });

  it("临江渡 命中「九域三十六州地理」而不是新建一张临江渡", () => {
    const out = resolveClickTarget({ name: "临江渡", hotspotKind: "place", cards: realWorldCards });
    expect(out).toMatchObject({ kind: "card", category: "geography", title: "九域三十六州地理" });
  });

  it("天机阁 两张卡的触发词都有它 → 取第一张势力卡（组织优先，不落到道具）", () => {
    const out = resolveClickTarget({ name: "天机阁", hotspotKind: "character", cards: realWorldCards });
    expect(out.kind).toBe("card");
    expect((out as any).category).toBe("faction");
  });

  it("物品标题同名精确命中（配好的药）", () => {
    const hit = matchCardByName("配好的药", realWorldCards);
    expect(hit?.title).toBe("配好的药");
  });

  it("背包里有、世界卡里没有的物品 → 只判类别，不带卡名（前端摊开新建）", () => {
    const out = resolveClickTarget({ name: "铜钱", hotspotKind: "item", cards: realWorldCards });
    expect(out).toEqual({ kind: "card", category: "item" });
  });

  it("触发词只有一两个字的不参与（「银两」这类泛称不抢卡）", () => {
    const cards = [{ title: "货币与稀缺资源", category: "currency", keys: ["银两", "灵石"] }];
    // 两字是允许的（银两确实是这张卡的触发词）；一字才算泛
    expect(matchCardByName("银两", cards)?.title).toBe("货币与稀缺资源");
    expect(matchCardByName("银", cards)).toBeNull();
  });

  it("单字既不进触发词也不进包含（matchCardByName 返回空）", () => {
    expect(matchCardByName("刀", realWorldCards)).toBeNull();
  });

  it("包含命中时组织 > 地点 > 道具（一个词同属三张卡）", () => {
    const cards = [
      { title: "镇武司令牌", category: "item", keys: [] },
      { title: "镇武司衙门", category: "geography", keys: [] },
      { title: "皇朝与镇武司", category: "faction", keys: [] },
    ];
    expect(matchCardByName("镇武司", cards)?.title).toBe("皇朝与镇武司");
  });

  it("空输入不炸", () => {
    expect(matchCardByName("", realWorldCards)).toBeNull();
    expect(matchCardByName("照夜刀", [])).toBeNull();
  });
});

/**
 * 背包里的物品也要有对应（2026-11-30 用户：「包括物品都需要有对应」）。
 *
 * 刚捡的东西还没进世界卡，词典与后缀都判不出来（「铜钱」的「钱」不在物件后缀表里），
 * 旧逻辑会落到人物面板——问一枚铜钱什么脾气。背包是硬证据：它就是物品。
 */
describe("背包物品", () => {
  it("背包里有、卡里没有 → 开物品板块新建", () => {
    expect(
      resolveClickTarget({ name: "铜钱", hotspotKind: "character", isKnownItem: true, cards: realWorldCards })
    ).toEqual({ kind: "card", category: "item" });
  });

  it("背包里有、卡里也有 → 落到那张卡（照夜刀 → 逆刃刀魂）", () => {
    expect(
      resolveClickTarget({ name: "照夜刀", hotspotKind: "character", isKnownItem: true, cards: realWorldCards })
    ).toMatchObject({ kind: "card", category: "item", title: "逆刃刀魂（金手指）" });
  });

  it("背包优先于单字保护——真有个东西叫「刀」，它就是物品", () => {
    expect(resolveClickTarget({ name: "刀", hotspotKind: "character", isKnownItem: true })).toEqual({
      kind: "card",
      category: "item",
    });
  });

  it("不是背包里的东西，单字仍回落人物面板", () => {
    expect(resolveClickTarget({ name: "刀", hotspotKind: "character" })).toEqual({ kind: "person" });
  });

  it("是人又是背包物品 → 人优先（能交谈才是他要的）", () => {
    expect(
      resolveClickTarget({ name: "老黄", hotspotKind: "character", isKnownPerson: true, isKnownItem: true })
    ).toEqual({ kind: "person" });
  });
});

describe("接线：背包与物品卡真的挂上了", () => {
  const page = readFileSync(join(__dirname, "../../app/gamesaga/[sagaId]/page.tsx"), "utf8");

  it("点名字时把背包名单传进去", () => {
    expect(page).toContain("isKnownItem: items.some((i) => i.name === name)");
  });

  it("物品详情里有「看设定」入口（否则两套数据永远不照面）", () => {
    expect(page).toContain("看设定");
    expect(page).toContain("openSomeone(detailItem.name)");
  });
});
