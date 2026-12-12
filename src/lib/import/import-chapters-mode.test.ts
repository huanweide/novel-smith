/**
 * 导入第四档「识别章节 · 逐章放入」的守卫。
 *
 * 这一档是纯正则链路：切章 → 按序落库 → 幂等。它最容易坏的地方不是算法，
 * 是「用户删掉几章之后，落库到底写了哪几章」。所以这里钉两条：
 *   ① 过筛按 index，不按数组下标（下标在删行之后会整体错位）
 *   ② 全选与不传参数等价（整本落库），不能因为传了个空数组就写成 0 章
 */

import { describe, it, expect } from "vitest";
import { splitChapters } from "./splitter";
import { pickChapters, makeSourceKey } from "./commit";

/** 三章一附录的短书：附录进 frontMatter 或并回，这里只关心 index 稳定 */
function makeNovel() {
  const raw = [
    "第一章 开端",
    "他推门进来。",
    "第二章 转折",
    "屋里没人。",
    "第三章 收束",
    "门自己关上了。",
  ].join("\n");
  return splitChapters(raw);
}

describe("导入第四档：章节过筛", () => {
  it("不传 index 时原样返回整本（引用不变，不做无谓拷贝）", () => {
    const novel = makeNovel();
    expect(pickChapters(novel)).toBe(novel);
    expect(pickChapters(novel, [])).toBe(novel);
  });

  it("按 index 过筛，只留选中的章，顺序按原书", () => {
    const novel = makeNovel();
    const all = novel.chapters.map((c) => c.index);
    expect(all.length).toBeGreaterThanOrEqual(3);

    const keep = all.slice(0, 2);
    const picked = pickChapters(novel, keep);
    expect(picked.chapters.length).toBe(2);
    expect(picked.chapters.map((c) => c.index)).toEqual(keep);
    // 正文没有被换掉
    expect(picked.chapters[0]!.content).toBe(novel.chapters[0]!.content);
  });

  it("删过行之后按 index 过筛仍然命中正确章节（下标会错位的反向用例）", () => {
    const novel = makeNovel();
    const lastIndex = novel.chapters[novel.chapters.length - 1]!.index;

    // 模拟前端先移除第一行，剩下的选中项按「下标」算会变成 0 和 1，
    // 按 index 算仍是原本那两章
    const picked = pickChapters(novel, [lastIndex]);
    expect(picked.chapters.length).toBe(1);
    expect(picked.chapters[0]!.index).toBe(lastIndex);
    expect(picked.chapters[0]!.content).toBe(novel.chapters[novel.chapters.length - 1]!.content);
  });

  it("全部选中等价于整本（返回原对象）", () => {
    const novel = makeNovel();
    const all = novel.chapters.map((c) => c.index);
    expect(pickChapters(novel, all)).toBe(novel);
  });

  it("选中的 index 一个都不存在时给出空章节集，由落库层拒绝而不是静默写半本", () => {
    const novel = makeNovel();
    const picked = pickChapters(novel, [9999]);
    expect(picked.chapters.length).toBe(0);
  });
});

describe("导入幂等键：粘贴文本不能互相顶掉", () => {
  it("同一本书两次算出同一个键", () => {
    const a = makeSourceKey(makeNovel(), "粘贴文本.txt");
    const b = makeSourceKey(makeNovel(), "粘贴文本.txt");
    expect(a).toBe(b);
  });

  it("两段不同文本即使文件名与字数都相同，键也必须不同（旧形状过的坑）", () => {
    // 字数刻意对齐：各 6 个汉字
    const one = splitChapters("第一章 甲\n他来了。\n第二章 乙\n天黑了。");
    const two = splitChapters("第一章 丙\n她走了。\n第二章 丁\n天亮了。");
    const words = (n: ReturnType<typeof makeNovel>) => n.chapters.reduce((s, c) => s + c.wordCount, 0);
    expect(words(one)).toBe(words(two)); // 前提：字数确实相等，排除「靠字数区分」的假通过

    const k1 = makeSourceKey(one, "粘贴文本.txt");
    const k2 = makeSourceKey(two, "粘贴文本.txt");
    expect(k1).not.toBe(k2);
  });

  it("文件名缺失时不生成键（不写半截指纹）", () => {
    expect(makeSourceKey(makeNovel(), undefined)).toBeNull();
  });

  it("键长度受控，不会把书名撑爆字段", () => {
    const long = makeNovel();
    long.chapters[0]!.title = "第".repeat(300);
    const key = makeSourceKey(long, "很长的书名".repeat(30) + ".txt");
    expect(key!.length).toBeLessThanOrEqual(180);
  });
});
