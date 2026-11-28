/**
 * 章末收尾与回看（2026-11-28 用户两条要求）
 *
 *   ①「能回看上一章」 —— 归档章要能打开，且**看得到收尾**；
 *   ②「点击收尾后应该固化章节+生成最后收尾，并且用户看完收尾自己去第二章」
 *     —— 收尾之后停在原地，不自动跳。
 *
 * 这两条各自都有过"看起来做了其实没有"的版本：
 *   · 收尾只拼进 chapter.content、没进 states → 刷新就消失，回看是残的；
 *   · 归档章一个按钮都没有（旧代码 `c.status !== "archived"` 才渲染按钮）→ 根本打不开；
 *   · 「继续下一章」收尾完直接 startChapter → 收尾还没读，屏幕已经在第二章。
 * 所以这些断言全部钉在接线处，不靠注释自觉。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("收尾是一轮真正的正文，不是旁注", () => {
  const engine = read("src/core/game/game-engine.ts");
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("有一个共用标签，前后端一字不差", () => {
    expect(engine).toContain('export const ENDING_TURN_LABEL = "本章收束";');
    // 前端不能 import 引擎（会把 prisma 拖进 client），所以只能靠这条断言对齐字面量
    expect(page).toContain('playerAction: "本章收束"');
  });

  it("saga 归档时把收尾 upsert 进 GameState（刷新/回看才看得到）", () => {
    expect(engine).toContain("await prisma.gameState.upsert({");
    expect(engine).toContain("where: { sessionId_round: { sessionId, round: endingRound } },");
    // 收尾不改家底：背包与实体沿用最后一轮，否则回看时背包突然空了
    expect(engine).toContain("entities: (lastState?.entities ?? []) as any,");
    expect(engine).toContain("items: (lastState?.items ?? []) as any,");
  });

  it("重复收束就地更新，不叠轮次", () => {
    expect(engine).toContain("const alreadyEnded = lastState?.playerAction === ENDING_TURN_LABEL;");
    expect(engine).toContain("? lastState!.round");
  });

  it("currentRound 与字数都跟着走到收尾（否则摘要比正文少一轮 / 少几百字）", () => {
    expect(engine).toContain("data: { currentRound: endingRound, totalWords: tailWords },");
    // 真机：顶栏写「第 2 轮 · 369 字」而正文 692 字——玩家只会觉得数字坏了
    expect(engine).toContain("const tailWords = alreadyEnded ? (session.totalWords || 0) : (session.totalWords || 0) + tailText.length;");
  });
});

describe("收尾之后停在原地，下一章由玩家自己点", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("那条「收尾 + 建章 + 立刻开写」的旧路径已删干净", () => {
    expect(page).not.toContain("const continueNextChapter");
    expect(page).not.toContain("continueNextChapter(");
  });

  it("openNextChapter 只坐到「出发前」：建章、切换、清空轮次，不调 start", () => {
    expect(page).toContain("const openNextChapter = async (index: number, opts: { create?: boolean } = {}) => {");
    const body = page.slice(page.indexOf("const openNextChapter"), page.indexOf("const openNextChapter") + 2200);
    expect(body).not.toContain("/api/game/start");
    expect(body).toContain("setStatus(\"idle\");");
    expect(body).toContain("第 ${index + 1} 章已备好——写一句就开");
  });

  it("回顾卡上那颗按钮也是同一件事（不是偷偷开写）", () => {
    const card = read("src/components/game/saga/ChapterRecapCard.tsx");
    expect(card).toContain("onNext?: () => void;");
    expect(card).toContain("去第 {(chapterIndex ?? 0) + 1} 章");
    expect(page).toContain("onNext={() => void openNextChapter(chapterReview?.chapterIndex ?? activeChapter?.index ?? 1)}");
  });
});

describe("归档章能回看，且是只读", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("章节列表给归档章一颗「回看」", () => {
    expect(page).toContain('{c.status === "archived" && c.sessionId && activeChapter?.id !== c.id && (');
    expect(page).toContain("回看");
  });

  it("回看进来是 idle（行动框不渲染），不是 playing", () => {
    expect(page).toContain('setStatus(chapter.status === "archived" ? "idle" : "playing");');
  });

  it("回退与收尾按钮只在 playing 给——归档章按下去只会被后端拒绝", () => {
    const m = /\{status === "playing" && \(\s*<>/.exec(page);
    expect(m?.index).toBeGreaterThan(-1);
    const block = page.slice(m!.index, m!.index + 1800);
    expect(block).toContain("回退一轮");
    expect(block).toContain("结束本章");
  });

  it("回看态给一条去下一章的路（不然只能自己找目录）", () => {
    expect(page).toContain("本章已收束，收尾就在这段正文里。这是回看——想接着写，去下一章。");
    expect(page).toContain("去第 {activeChapter.index + 1} 章");
  });

  it("归档章不落入「出发前」那张表（真机：收尾完点留在这章，正文一个字都看不见）", () => {
    // 「出发前」= idle + sessionRound 0；归档章必须被排除在外
    expect(page).toContain('status === "idle" && activeChapter.sessionRound === 0 && activeChapter.status !== "archived"');
  });

  it("开局与归档都把 sessionRound 写回 activeChapter（不写就永远停在「未开局」）", () => {
    expect(page).toContain("sessionId: done.sessionId, sessionRound: done.currentRound || 1, sessionWords: done.totalWords || 0");
    expect(page).toContain("sessionRound: Math.max(prev.sessionRound || 0, endingRounds),");
  });
});

describe("缩放：版心与案头随屏宽长", () => {
  const css = read("src/app/globals.css");

  it("版心不再写死 720（写死会让大屏两侧越来越空）", () => {
    // 2026-11-28 第五轮：这一条从「只在 ≥1181 生效」挪进基础层，
    // 并且下限那一档从 45vw 抬到 72vw——因为 901~1180 那一档书口被藏了，
    // 版心还卡 720，1100 的窗口右边就挂 157px 死白（用户：「右侧很空 修复」）。
    expect(css).toContain("max-width: clamp(680px, 72vw, 860px);");
  });

  it("版心宽度只有一处定义：zm-col 本身不再卡死宽", () => {
    // 这条守的是"某个区间没人管"：容器铺满、宽度只由 main.zm-col > * 决定，
    // 就不会出现「≥1181 有人改、901~1180 漏了」那种白条。
    const colBlock = css.slice(css.indexOf("\n.zm-col {"), css.indexOf("\n.zm-col {") + 120);
    expect(colBlock).toContain("max-width: none");
    expect(colBlock).not.toContain("720px");
    expect(css).toContain("main.zm-col > * {");
  });

  it("案头上限跟着长到 420，否则新版心又会多出两条白", () => {
    expect(css).toContain("flex: 0 1 clamp(302px, 22vw, 420px); min-width: 248px; align-self: stretch;");
  });

  /**
   * 2026-11-28 第四轮（用户真机原话）：
   * 「不是啊 之前的效果与背景是融合一体的色泽 你目前都是不统一的」。
   * 上一轮画的纸带让版心出现第三层色（页底 #EFE6D3 / 容器 #F6EFE1 / 纸带 #FAF4E4），
   * 版心像贴在背景上的一块异色板。判定：版心留白就是页边距，不是另一张纸——
   * 宽度仍随屏宽长，但底色与页面同色，不画纸带、不描纸边。
   */
  it("版心与页面同色：不画纸带、不描纸边", () => {
    // 只取基础 .zm-col 块（media 里那份是 main.zm-col，别切错）；注释里提到历史色值不算
    const start = css.indexOf("\n.zm-col {");
    const colBlock = css.slice(start, css.indexOf(".zm-skyline", start));
    expect(start).toBeGreaterThan(-1);
    expect(colBlock).not.toContain("background-image");
    expect(colBlock).not.toContain("linear-gradient(#FAF4E4");
    expect(css).not.toContain("--zm-page:");
  });

  it("纸带不许用百分比 padding 算（那会按父容器算，把正文挤成一行 12 字）", () => {
    expect(css).not.toContain("padding-inline: calc((100% - var(--zm-page)) / 2)");
    expect(css).not.toContain("padding-inline: calc((100% - 860px) / 2)");
  });
});
