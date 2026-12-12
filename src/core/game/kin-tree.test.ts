/**
 * 关系 → 谱系 判据（2026-11-27）
 *
 * 这张卡的意义是「15 个亲人排得下、读得懂」。所以判据必须钉死：
 * 谁在上一代、谁平辈、谁下一代，归错了整张族谱就是错的。
 * 下面每一条都是真机上踩过的或者一眼会踩的。
 */
import { describe, expect, it } from "vitest";
import { byCloseness, familyLine, genOf, groupOf, kinByGen, splitGroups } from "./kin-tree";

describe("① 归组只认字面", () => {
  it("义兄是结义，不是血亲", () => {
    expect(groupOf({ relation: "义兄" })).toBe("close");
    expect(groupOf({ relation: "结拜兄弟" })).toBe("close");
  });

  it("师兄是师门，不是亲哥", () => {
    expect(groupOf({ relation: "师兄" })).toBe("close");
  });

  it("父/妻/侄是家族", () => {
    expect(groupOf({ relation: "父亲" })).toBe("kin");
    expect(groupOf({ relation: "妻子" })).toBe("kin");
    expect(groupOf({ relation: "族侄" })).toBe("kin");
  });

  it("官府帮会进「其余」，不硬塞", () => {
    expect(groupOf({ relation: "朝廷使者" })).toBe("other");
    expect(groupOf({ relation: "漕帮舵主" })).toBe("other");
  });

  it("卡上写了 kind 就听卡的（人能改）", () => {
    expect(groupOf({ relation: "父亲", kind: "other" })).toBe("other");
  });
});

describe("② 辈分：先判的赢（顺序就是判据）", () => {
  it("妻子不能因为有个「子」被排到下一代", () => {
    expect(genOf("妻子")).toBe("same");
    expect(genOf("丈夫")).toBe("same");
    expect(genOf("嫂子")).toBe("same");
  });

  it("族侄是侄，不是同辈", () => {
    expect(genOf("族侄")).toBe("down");
    expect(genOf("族侄（旁支过继）")).toBe("down");
  });

  it("上一代：祖父母/父母/叔伯婶母/岳父", () => {
    for (const r of ["祖母", "父亲（已殁）", "母亲", "叔父", "婶母", "岳父"]) {
      expect(genOf(r), r).toBe("up");
    }
  });

  it("下一代：子女/侄甥/孙/媳婿", () => {
    for (const r of ["长子", "次女", "侄", "侄女", "孙", "儿媳", "女婿"]) {
      expect(genOf(r), r).toBe("down");
    }
  });

  it("同辈：兄弟姐妹/堂表", () => {
    for (const r of ["长兄", "三弟", "二姐", "幼妹", "堂兄", "表姐"]) {
      expect(genOf(r), r).toBe("same");
    }
  });

  it("判不出辈分就返回 null（组件把它留在同辈，不猜）", () => {
    expect(genOf("老仆")).toBe(null);
    expect(genOf("")).toBe(null);
    expect(genOf(undefined)).toBe(null);
  });

  it("双向词按名字判方向：「女儿 · 父女」是下一代，不是上一代", () => {
    expect(genOf("父女", "女儿")).toBe("down");
    expect(genOf("父子", "儿子")).toBe("down");
    expect(genOf("父女", "父亲")).toBe("up");
  });

  it("双向的平辈词（夫妻/兄弟）落同辈，不靠名字猜", () => {
    expect(genOf("夫妻", "徐氏")).toBe("same");
    expect(genOf("兄弟", "裴锦")).toBe("same");
    expect(genOf("姐妹", "裴银屏")).toBe("same");
  });
});

describe("③ 15 个亲人真的分得进三行", () => {
  const kin = [
    { name: "裴老太君", relation: "祖母" },
    { name: "裴承宗", relation: "父亲（已殁）" },
    { name: "李氏", relation: "母亲" },
    { name: "裴铉", relation: "叔父" },
    { name: "崔氏", relation: "婶母" },
    { name: "徐氏", relation: "妻子" },
    { name: "裴锦", relation: "长兄（三年前殁于北仓）" },
    { name: "裴铖", relation: "三弟" },
    { name: "裴银屏", relation: "二姐" },
    { name: "裴七", relation: "幼弟" },
    { name: "裴知微", relation: "长子" },
    { name: "裴知白", relation: "次女" },
    { name: "裴知远", relation: "侄" },
    { name: "裴阿鸾", relation: "侄女" },
    { name: "裴知礼", relation: "族侄（旁支过继）" },
  ];

  it("一个不漏、一个不重", () => {
    const g = kinByGen(kin);
    expect(g.up.length + g.same.length + g.down.length).toBe(15);
    expect(new Set([...g.up, ...g.same, ...g.down].map((r) => r.name)).size).toBe(15);
  });

  it("上一代 5 / 同辈 5 / 下一代 5", () => {
    const g = kinByGen(kin);
    expect(g.up.map((r) => r.name)).toEqual(["裴老太君", "裴承宗", "李氏", "裴铉", "崔氏"]);
    expect(g.same.map((r) => r.name)).toEqual(["徐氏", "裴锦", "裴铖", "裴银屏", "裴七"]);
    expect(g.down.map((r) => r.name)).toEqual(["裴知微", "裴知白", "裴知远", "裴阿鸾", "裴知礼"]);
  });

  it("「一门 15 口：裴姓 12 人、姻亲 1 人」是从关系算出来的", () => {
    expect(familyLine(kin)).toBe("一门 15 口：裴姓 12 人、姻亲 1 人");
  });
});

describe("④ 「一门几口」的两个边界", () => {
  it("少于 3 条不说这句（两口人也叫一门，听着像凑数）", () => {
    expect(familyLine([{ name: "张三", relation: "父亲" }, { name: "李氏", relation: "母亲" }])).toBe(null);
  });

  it("没有同姓的（全是姻亲/义亲）不说", () => {
    expect(
      familyLine([
        { name: "徐氏", relation: "妻子" },
        { name: "王氏", relation: "嫂子" },
        { name: "赵氏", relation: "婶母" },
      ])
    ).toBe(null);
  });
});

describe("⑤ 亲疏排序看绝对值", () => {
  it("仇人 -80 排在泛泛之交 +5 前面（有关系就是有关系）", () => {
    const sorted = byCloseness([
      { name: "甲", level: 5 },
      { name: "乙", level: -80 },
      { name: "丙", level: 30 },
    ]);
    expect(sorted.map((r) => r.name)).toEqual(["乙", "丙", "甲"]);
  });
});

describe("⑥ 分组不丢人、不造假", () => {
  it("没名字的条目丢掉，其余按组归位", () => {
    const g = splitGroups([
      { name: "", relation: "父亲" },
      { name: "裴钧", relation: "家主" },
      { name: "陈伯", relation: "老仆" },
      { name: "裴老太君", relation: "祖母" },
    ]);
    expect(g.kin.map((r) => r.name)).toEqual(["裴老太君"]);
    expect(g.other.map((r) => r.name)).toEqual(["裴钧", "陈伯"]);
    expect(g.close).toEqual([]);
  });

  it("空关系不炸", () => {
    expect(splitGroups(undefined)).toEqual({ kin: [], close: [], other: [] });
  });
});
