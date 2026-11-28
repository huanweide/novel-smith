import { describe, expect, it } from "vitest";
import { PLACE_GLYPH, placeKind, worthMapping } from "./place-tier";

describe("placeKind：地名 → 装置类型", () => {
  it("官署优先：有「司」「衙」的就是衙门，不会被「府」「堂」抢走", () => {
    expect(placeKind("镇武司衙署")).toBe("official");
    expect(placeKind("镇武司")).toBe("official");
    expect(placeKind("知府衙门")).toBe("official");
  });

  it("「祠堂」是祀不是药（药认「堂」，祀先判）", () => {
    expect(placeKind("林氏祠堂")).toBe("shrine");
    expect(placeKind("清凉寺")).toBe("shrine");
  });

  it("「书院」是学不是宅（宅认「院」）", () => {
    expect(placeKind("白鹿书院")).toBe("school");
    expect(placeKind("林家后院")).toBe("home");
  });

  it("药与食分开：药铺医馆 vs 酒楼茶馆", () => {
    expect(placeKind("回春堂药铺")).toBe("med");
    expect(placeKind("小医馆")).toBe("med");
    expect(placeKind("望江楼")).toBe("food");
    expect(placeKind("三更酒馆")).toBe("food");
  });

  it("侯府是宅院，不是官署（「府」留给 home）", () => {
    expect(placeKind("镇北侯府")).toBe("home");
    expect(placeKind("裴家老宅")).toBe("home");
  });

  it("山野与渡口", () => {
    expect(placeKind("北邙山")).toBe("land");
    expect(placeKind("落雁渡")).toBe("travel");
    expect(placeKind("东城门")).toBe("travel");
  });

  it("「北门城楼」是城防不是酒楼（真机踩到：地图上写着「食 北门城楼」）", () => {
    expect(placeKind("北门城楼")).toBe("travel");
    expect(placeKind("望江楼")).toBe("food");
  });

  it("「的」后面的才是中心词", () => {
    expect(placeKind("沈记药铺的后院")).toBe("home");
    expect(placeKind("镇武司的牢房")).toBe("official");
  });

  it("判不出就是 other，不硬塞", () => {
    expect(placeKind("那个地方")).toBe("other");
    expect(placeKind("")).toBe("other");
  });

  it("每种类型都有字和label，不会渲染出空图标", () => {
    for (const glyph of Object.values(PLACE_GLYPH)) expect(glyph.length).toBe(1);
  });
});

describe("worthMapping：谁配上地图（小医馆、小家就挡在这）", () => {
  const site = (extra: Partial<{ isCurrent: boolean; peopleCount: number; loreChars: number }> = {}) =>
    ({ name: "临江渡", ...extra });

  it("当前所在必上", () => {
    expect(worthMapping(site({ isCurrent: true }))).toBe(true);
  });

  it("有人待着必上——人不能从图上消失", () => {
    expect(worthMapping(site({ peopleCount: 2 }))).toBe(true);
  });

  it("名字像场所就上：临江渡、北门城楼、断桥不该被挡（真机踩到的失明）", () => {
    expect(worthMapping({ name: "临江渡" })).toBe(true);
    expect(worthMapping({ name: "北门城楼" })).toBe(true);
    expect(worthMapping({ name: "断桥" })).toBe(true);
  });

  it("泛称一律不上，跟重不重要无关", () => {
    expect(worthMapping({ name: "小医馆", isCurrent: true })).toBe(false);
    expect(worthMapping({ name: "老王的家", peopleCount: 3 })).toBe(false);
    expect(worthMapping({ name: "一户人家" })).toBe(false);
    expect(worthMapping({ name: "破庙" })).toBe(false);
  });

  it("判不出是什么、又没分量 → 不上（会被列进「还没成地方」）", () => {
    expect(worthMapping({ name: "九域三十六州地理" })).toBe(false);
    expect(worthMapping({ name: "那个地方" })).toBe(false);
  });

  it("世界书写过正文也算分量（名字判不出是什么也上）", () => {
    expect(worthMapping({ name: "听雪斋", loreChars: 120 })).toBe(true);
    expect(worthMapping({ name: "听雪斋", loreChars: 19 })).toBe(false);
  });
});
