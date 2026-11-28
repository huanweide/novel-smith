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
