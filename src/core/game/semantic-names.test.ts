import { describe, it, expect } from "vitest";
import { scanRepeatedAddresses, addressBrief } from "./semantic-names";

const REAL_TEXT = [
  "你的话在花厅里落了地。老黄没动。他站在你身侧三步远，手搭在刀柄上。",
  "老黄只认一种令：你爹的令。老黄跟你十年，你从没见他笑过。",
  "沈掌柜在柜台后打算盘，抬眼看了你一下。沈掌柜没说话。",
  "阿蘅从帘后探出头，阿蘅手里捏着一封信。",
  "你想起老家的院子，老远就闻见桂花香。小二端了茶上来，众人都在看。",
];

describe("正文称呼补扫 · 老黄要能点", () => {
  it("反复出现的固定称呼被扫出，按次数排", () => {
    const hits = scanRepeatedAddresses(REAL_TEXT);
    const names = hits.map((h) => h.name);
    expect(names).toContain("老黄");
    expect(names).toContain("沈掌柜");
    expect(names).toContain("阿蘅");
    expect(hits.find((h) => h.name === "老黄")!.count).toBeGreaterThanOrEqual(2);
  });

  it("只提一次的随手词不进（宁可漏不可错）", () => {
    const hits = scanRepeatedAddresses(["路边的老树动了动，一只野猫跑过去。"]);
    expect(hits).toEqual([]);
  });

  it("泛称与违 Stop 词被挡：你爹/老家/老远/小二/众人", () => {
    const hits = scanRepeatedAddresses(REAL_TEXT);
    const names = hits.map((h) => h.name);
    for (const bad of ["你爹", "老家", "老远", "小二", "众人", "老人"]) {
      expect(names).not.toContain(bad);
    }
  });

  it("已在名册里的名字不重复给（避免和 NE|/角色卡打架）", () => {
    const hits = scanRepeatedAddresses(REAL_TEXT, ["老黄"]);
    expect(hits.map((h) => h.name)).not.toContain("老黄");
  });

  it("真机误伤：老卒/老眼/老鼠/小指这类名词不当人名", () => {
    const noise = [
      "他眯着老眼看了一眼，老鼠从老卒脚边跑过。",
      "老眼昏花，老卒拄着刀，老鼠又窜回阴影里。",
      "她用小指点了点桌面，小指上戴着的戒指一闪。",
    ];
    const hits = scanRepeatedAddresses(noise);
    expect(hits.map((h) => h.name)).toEqual([]);
  });

  it("minCount 可调：设 3 时只有出现≥3次的老黄留下", () => {
    const hits = scanRepeatedAddresses(REAL_TEXT, [], 3);
    expect(hits.map((h) => h.name)).toEqual(["老黄"]);
  });

  it("空正文不炸", () => {
    expect(scanRepeatedAddresses([])).toEqual([]);
    expect(scanRepeatedAddresses([""])).toEqual([]);
  });

  it("姓+辈分能捕到（黄叔），但不是姓的「大叔/三叔」不能", () => {
    const text = "“黄叔。”你说。老黄应了一声。大叔走过来，三叔也跟着。黄叔没动。大叔笑了。";
    const hits = scanRepeatedAddresses([text], [], 2).map((h) => h.name);
    expect(hits).toContain("黄叔");
    expect(hits).not.toContain("大叔");
    expect(hits).not.toContain("三叔");
  });

  /**
   * 2026-11-28 真机（三垣江湖 · 第 15 轮）：
   * 正文「有一行小字被墨涂了又写」「那行被涂改的小字忽然显出一层暗影」，
   * 补扫把「小字」认成了固定称呼 → 正文里它被高亮，右栏还多出一张
   * 「小字（正文收录）」的角色卡。判据从黑名单翻成白名单：前缀后那个字
   * 必须像人（常见姓氏或小名用字）才认。
   */
  it("真机误伤：「一行小字」不是个角色（小/老/阿 后面不像人就挡）", () => {
    const text = [
      "你翻开卷宗底页，有一行小字被墨涂了又写。",
      "那行被涂改的小字忽然显出一层暗影。",
      "小的去办就是，大人稍候。小的这就去。",
      "这数目只差一个小数点，小数部分不必细看。",
      "院墙外有一座小院，小院的门虚掩着。",
    ].join("\n");
    const names = scanRepeatedAddresses([text], [], 2).map((h) => h.name);
    for (const bad of ["小字", "小的", "小数", "小院"]) {
      expect(names).not.toContain(bad);
    }
  });

  it("但真正的小名仍认得出：小翠/小周/小七/阿蘅", () => {
    const text = [
      "小翠端了茶进来，小翠把茶放在桌角。",
      "小周在门口探头，小周说外面下雨了。",
      "小七蹲在门槛上，小七抬头看你。",
      "阿蘅从帘后探出头，阿蘅手里捏着一封信。",
    ].join("\n");
    const names = scanRepeatedAddresses([text], [], 2).map((h) => h.name);
    for (const good of ["小翠", "小周", "小七", "阿蘅"]) {
      expect(names).toContain(good);
    }
  });
});

describe("称呼简介 · 只摘原句不编造", () => {
  it("从正文里摘出包含名字的一段原话", () => {
    const brief = addressBrief(REAL_TEXT, "老黄");
    expect(brief).toContain("老黄");
    expect(brief.length).toBeGreaterThan(4);
  });

  it("找不到名字就空着，不编", () => {
    expect(addressBrief(REAL_TEXT, "不存在的人")).toBe("");
    expect(addressBrief([], "老黄")).toBe("");
  });
});
