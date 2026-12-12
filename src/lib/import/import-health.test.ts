import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { splitChapters } from "@/lib/import/splitter";
import { checkHealth, countWords } from "@/lib/import/types";
import { normalizeProse } from "@/lib/import/normalize-prose";

/**
 * 导入预览的三个数字必须自洽（2026-12-12 用户反馈「解析全是错的」）。
 *
 * 真机现场：预览显示「5 章 / 总字数 125 / 章均 25」，而每章行里写的是 37 字——
 * 5×37=185≠125。原因有两处，都要钉死：
 *   ① `checkHealth` 排在智能排版**之前**算，排版改了字数它还是旧值；
 *   ② 排版写回 `wordCount` 用 `text.length`（含标点空白），而 health 用 `countWords`
 *      （只算汉字与拉丁词）——两套口径永远对不上。
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

function sample() {
  const raw = [
    "第1章 山雨",
    "　　他推门进来，肩上带着雨。",
    "第2章 灯下",
    "　　屋里只有一盏灯，灯芯爆了一下。",
    "第3章 收束",
    "　　灯灭了。",
  ].join("\n");
  return splitChapters(raw);
}

describe("导入预览：章 / 字 / 章均三个数字自洽", () => {
  it("排版之后 totalWords 等于各章 wordCount 之和", () => {
    const novel = sample();
    for (const ch of novel.chapters) {
      const r = normalizeProse(ch.content);
      ch.content = r.text;
      ch.wordCount = countWords(r.text);
    }
    const health = checkHealth(novel);
    const sum = novel.chapters.reduce((s, c) => s + c.wordCount, 0);
    expect(health.totalWords).toBe(sum);
    expect(health.chapterCount).toBe(novel.chapters.length);
    if (novel.chapters.length > 0) {
      expect(health.avgWords).toBe(Math.round(sum / novel.chapters.length));
    }
  });

  it("字数口径不含标点空白（countWords 与 text.length 不是一回事）", () => {
    const text = "他推门进来，肩上带着雨。";
    // 汉字 10 个；带标点 11 个字位——口径必须是前者
    expect(countWords(text)).toBe(10);
    expect(text.length).toBeGreaterThan(countWords(text));
  });

  it("路由里 health 必须在智能排版之后算（顺序退回就会数字打架）", () => {
    const route = read("src/app/api/import/novel/route.ts");
    const atNormalize = route.indexOf("normalizeStats = {");
    const atHealth = route.indexOf("const health = checkHealth(novel)");
    expect(atNormalize).toBeGreaterThan(-1);
    expect(atHealth).toBeGreaterThan(-1);
    expect(atHealth).toBeGreaterThan(atNormalize);
  });

  it("排版写回 wordCount 必须用 countWords，不许用 text.length", () => {
    const route = read("src/app/api/import/novel/route.ts");
    expect(route).toContain("ch.wordCount = countWords(r.text)");
    expect(route).not.toContain("ch.wordCount = r.text.length");
  });
});
