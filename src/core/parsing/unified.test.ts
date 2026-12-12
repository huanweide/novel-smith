import { describe, it, expect } from "vitest";
import {
  buildParsedBundle,
  bundleToAdopted,
  bundleToParsedSettings,
  emptyBundle,
  textToChapters,
} from "./unified";

const NOVEL = `
第一章 铁砧巷
　　铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。沈砚蹲在炉边拉风箱，手腕上的旧疤在光里泛红。
　　“沈砚，镇水司的人又来了。”阿箬从巷口跑进来，裙角沾着泥，“这回带了黑铁令，说要封你的炉。”
　　沈砚没抬头，风箱的节奏也没变：“封炉，得先问我这锤答不答应。”
　　赵屠从巷子另一头踱过来，腰上挂着屠刀：“小沈，识相点。镇水司要的是这炉，不是你这条命。”

第二章 黑铁令
　　黑铁令是块巴掌大的铁牌，牌面上铸着一条盘起来的江蛟。镇水司的人把它按在炉门上。
　　“沈砚，你有三日。”领头的司吏说，“三日之内把炉交出来。”
　　阿箬在门后攥着衣角：“他们不敢明着杀你，是因为灰江的堤还要你修。”
　　沈砚把黑铁令翻过来，牌背刻着一个小小的“监”字。“这不是镇水司的令，是监造司的。”沈砚说。
　　赵屠在巷口看着这一幕，转身就走。

第三章 炉火不熄
　　第三日，沈砚没有交炉。铁砧巷的人都来看，他把炉膛拆了半边，用耐火砖在巷口垒了个小炉。
　　赵屠挤到前头：“小沈，你这是在赌命。”
　　“赵叔，我爹当年也赌过。”沈砚把锤子往砧上一放。
　　灰江水很静。镇水司的人最后没动手，只把黑铁令插在空地上，走了。
`;

describe("textToChapters —— 章标与无章标两条路", () => {
  it("认中文章标", () => {
    const c = textToChapters(NOVEL);
    expect(c.length).toBe(3);
    expect(c[0]!.title).toContain("铁砧巷");
  });

  it("没有章标时按段落分块，也能出结果", () => {
    const c = textToChapters("这是一段设定。\n\n有个人叫林川，他住在渡口。\n\n".repeat(20), 500);
    expect(c.length).toBeGreaterThan(0);
    expect(c[0]!.title).toContain("片段");
  });
});

describe("buildParsedBundle —— 四路同源", () => {
  const bundle = buildParsedBundle(NOVEL);

  it("同一段文本同时产出角色 / 世界卡 / 时间线 / 故事线", () => {
    expect(bundle.characters.length).toBeGreaterThan(0);
    expect(bundle.loreEntries.length).toBeGreaterThan(0);
    expect(bundle.timeline.length).toBeGreaterThan(0);
    expect(bundle.storylines.length).toBeGreaterThan(0);
    expect(bundle.storylines.some((s) => s.type === "main")).toBe(true);
  });

  it("主角是提及最多的人，且名字过判据", () => {
    expect(bundle.characters[0]!.name).toContain("沈砚");
    expect(bundle.characters[0]!.role).toBe("protagonist");
  });

  it("时间线带章号与来源类型", () => {
    expect(bundle.timeline.some((t) => t.kind === "chapter" && t.chapter > 0)).toBe(true);
  });

  it("BEAT| 行也收进时间线", () => {
    const b = buildParsedBundle(`${NOVEL}\n他抬头看了一眼。BEAT|沈砚把铁牌收进袖里。`);
    expect(b.timeline.some((t) => t.kind === "beat" && t.title.includes("铁牌"))).toBe(true);
  });

  it("空输入给空 bundle，不抛错", () => {
    expect(emptyBundle().characters).toEqual([]);
    expect(buildParsedBundle("   ").timeline).toEqual([]);
  });
});

describe("短文本也不能把角色抹成 0（真机打回）", () => {
  it("三章短篇里的沈砚 / 赵屠能被认出来，职称碎片不进来", () => {
    const short = `第一章 铁砧巷
铁砧巷在灰江东岸，沈砚蹲在炉边打铁。阿箬从巷口跑进来，说镇水司又来了。
第二章 黑铁令
镇水司把黑铁令按在炉门上，限沈砚三日交炉。司吏站在一旁。
第三章 炉火不熄
赵屠劝沈砚认命。沈砚拆了炉，在巷口重新点起火。`;
    const b = buildParsedBundle(short);
    expect(b.characters.length).toBeGreaterThanOrEqual(2);
    expect(b.characters.map((c) => c.name)).toContain("沈砚");
    expect(b.characters.some((c) => /司$|吏$/.test(c.name))).toBe(false);
  });
});

describe("百科/设定文本（真实长文打回）", () => {
  const wiki = `网页新闻贴吧知道网盘图片视频地图文库资讯采购百科
百度首页
播报编辑讨论
6分钟看懂《诡秘之主》！了解诡秘世界的前因后果！
目录
角色介绍
塔罗会
克莱恩·莫雷蒂：“愚者”（基石）、“门”、“错误”途径。
称号：“愚者”
简介：“源堡”第三位苏醒者，原身克莱恩·莫雷蒂自杀后被周明瑞附体重生。
奥黛丽·霍尔：《诡秘之主》：普通人→“空想家”途径序列3“织梦人”
称号：“正义”
简介：鲁恩王国东切斯特郡霍尔伯爵之女，心地善良。
阿尔杰·威尔逊：《诡秘之主》：“暴君”途径序列8“暴怒之民”
称号：“倒吊人”
简介：故事开始时身为“幽蓝复仇者号”的船长，隶属于“风暴教会”。
力量体系
魔药：魔药不是商店商品，配方、材料、仪式都有门槛。
扮演法：行为贴合该序列的核心意象才能真正掌控能力。
唯一性：同途径高位只能有一个。
封印物
0-05 许愿神灯：简介：第一纪被封印的旧日“灯神”。
负面效果：要么以扭曲的形式完成，要么附带难以预知的后果。
地理划分
北大陆：鲁恩王国、因蒂斯共和国等主要国家所在。
神弃之地：一片无人知晓的禁区。`;

  it("百科格式认出真名，不把导航词、设定概念、地名当人", () => {
    const names = buildParsedBundle(wiki).characters.map((c) => c.name);
    expect(names).toContain("克莱恩·莫雷蒂");
    expect(names).toContain("奥黛丽·霍尔");
    expect(names).toContain("阿尔杰·威尔逊");
    expect(names.some((n) => /贴吧|知道|魔药|扮演法|唯一性|北大陆|神弃之地/.test(n))).toBe(false);
  });

  it("世界卡剔除字段名切片", () => {
    const titles = buildParsedBundle(wiki).loreEntries.map((l) => l.title);
    expect(titles.some((t) => /负面效果|^封印$|^神教会$/.test(t))).toBe(false);
  });

  it("节标题当章节名，不把导航词和目录项当时间线", () => {
    const b = buildParsedBundle(wiki);
    expect(b.meta.chapters).toBeGreaterThan(3);
    const titles = b.timeline.map((t) => t.title);
    expect(titles.some((t) => /百度首页|6分钟看懂|^\d+内容情节/.test(t))).toBe(false);
  });
});

describe("三入口转换 —— 同一 bundle 不重解析", () => {
  const bundle = buildParsedBundle(NOVEL);

  it("小说口径：角色 + 世界书 + 总纲", () => {
    const s = bundleToParsedSettings(bundle);
    expect(s.characters).toEqual(bundle.characters);
    expect(s.loreEntries).toEqual(bundle.loreEntries);
    expect(s.synopsis).toContain("主线");
  });

  it("游戏口径：三卡 + 地图 + 时间线 + 故事线都变成卡", () => {
    const cards = bundleToAdopted(bundle);
    expect(cards.some((c) => c.kind === "character")).toBe(true);
    expect(cards.some((c) => c.step === "map")).toBe(true);
    expect(cards.some((c) => c.title.startsWith("时间线 ·"))).toBe(true);
    expect(cards.some((c) => c.title.startsWith("主线 ·"))).toBe(true);
  });

  it("开场在场闸门：只有第一张角色卡带标记", () => {
    const cards = bundleToAdopted(bundle);
    const marked = cards.filter((c) => (c.keys ?? []).includes("开场在场"));
    expect(marked.length).toBe(1);
  });
});
