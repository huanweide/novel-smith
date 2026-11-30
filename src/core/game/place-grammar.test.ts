import { describe, it, expect } from "vitest";
import { tierOf, canNest, canEnter, TIER_LABEL } from "./place-grammar";

/**
 * 地名语法（2026-11-28）。
 *
 * 用户要的是嵌套地图：「这里是天临城，点击前往，前往后可点击再进入」。
 * 建树先得知道每处地方在第几层，以及谁能装谁——这里钉的就是这两条。
 */

describe("层判据", () => {
  it("按名字尾字判层：斗界 / 西域 / 青州 / 天临城", () => {
    expect(tierOf("斗界")).toBe(0);
    expect(tierOf("西域")).toBe(1);
    expect(tierOf("青州")).toBe(2);
    expect(tierOf("天临城")).toBe(3);
  });

  it("判不出的按「处」（4）——这是最有用的默认值", () => {
    // 判成 1 会让它凭空装下一堆东西，判成 5 会让它进不了任何地方
    expect(tierOf("临江渡")).toBe(4);
    expect(tierOf("三更茶楼")).toBe(4);
    expect(tierOf("")).toBe(4);
  });

  it("「天临城北宅」不能因为带个「城」就判成城", () => {
    // 尾字是宅，规则按"最外面那圈"先判，城在州之后就断了——它是一处宅子
    expect(tierOf("天临城北宅")).toBe(4);
  });

  it("屋子（微层）要「已经有上级」才认", () => {
    // 屋子词直接判 5，不看有没有父——否则会死循环（微处靠父判层、父靠层判合法）
    expect(tierOf("东厢房")).toBe(5);
    expect(tierOf("正厅")).toBe(5);
    expect(tierOf("后院")).toBe(5);
  });

  it("括号里的注不算地名", () => {
    expect(tierOf("天临城（北境首府）")).toBe(3);
  });

  it("十五个字以内都是人能念的层名", () => {
    expect(TIER_LABEL[0]).toBe("界");
    expect(TIER_LABEL[3]).toBe("城");
    expect(TIER_LABEL[5]).toBe("微");
  });
});

describe("谁能装谁", () => {
  it("城装得下场所，场所装得下屋子", () => {
    expect(canNest(3, 4)).toBe(true);
    expect(canNest(4, 5)).toBe(true);
  });

  it("同层不能互为父子：两个茶楼是邻居", () => {
    expect(canNest(4, 4)).toBe(false);
    expect(canNest(3, 3)).toBe(false);
  });

  it("处装不下城：一间酒楼里不能有一座城", () => {
    expect(canNest(4, 3)).toBe(false);
    expect(canNest(4, 2)).toBe(false);
  });

  it("界装不下微处：斗界下面不会直接是一间厢房", () => {
    expect(canNest(0, 5)).toBe(false);
    expect(canNest(0, 3)).toBe(false);
    // 但界可以直接是州（简写世界时常见）
    expect(canNest(0, 2)).toBe(true);
  });

  it("屋子装不下任何东西", () => {
    expect(canNest(5, 5)).toBe(false);
  });
});

describe("能不能进去", () => {
  it("屋子进不去，其余都能", () => {
    expect(canEnter(5)).toBe(false);
    expect(canEnter(4)).toBe(true);
    expect(canEnter(3)).toBe(true);
  });
});
