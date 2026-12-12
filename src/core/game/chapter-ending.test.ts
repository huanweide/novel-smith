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
    // 2026-11-29 改文案：从「去第 N 章」变成「继续第 N 章」——
    // 「去」像换一本书，「继续」才是同一程接着走。
    expect(card).toContain("继续第 {(chapterIndex ?? 0) + 1} 章");
    expect(page).toContain("onNext={() => void openNextChapter(chapterReview?.chapterIndex ?? activeChapter?.index ?? 1)}");
  });
});

describe("归档章能回看，且是只读", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("章节列表里归档章点得进去（2026-11-29 改成整行可点，不再挂一颗「回看」）", () => {
    // 旧断言钉的是那颗按钮；这一版把章节目录压成一行一章，归档章靠整行点击回看，
    // 所以钉的东西换成"点行真的进回看 + 标题写明只读"。
    expect(page).toContain("if (started || archived) resumeChapter(c);");
    expect(page).toContain("回看第 ${c.index} 章（只读）");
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
    // 2026-11-29：文案从「本章已收束」改成「本章停在这里」——
    // 用户原话「每一章只是一次停顿」，收束/结束这类词读起来像全书完了。
    expect(page).toContain("本章停在这里，收尾就在这段正文里。东西都带着——想接着走，去下一章。");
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

describe("章是停顿，不是全书结束（2026-11-29 用户第 4 条）", () => {
  const engine = read("src/core/game/game-engine.ts");
  const card = read("src/components/game/saga/ChapterRecapCard.tsx");

  it("收尾后备好下一章：只建章，不切会话、不写正文、不烧模型", () => {
    expect(engine).toContain("const nextIndex = (session.sagaChapter?.index ?? 0) + 1;");
    expect(engine).toContain("await prisma.gameSagaChapter.create({");
    expect(engine).toContain("data: { sagaId: session.sagaChapter!.sagaId, index: nextIndex, title: `第${nextIndex}章` },");
    // 并发 ensure 撞唯一约束时复用已有下一章，不能让收尾失败或另建一章
    expect(engine).toContain('if (e?.code !== "P2002") throw e;');
    // 收尾里绝不许调开局：那会多烧一次模型，还把玩家从收尾上撬到空白新章
    const start = engine.indexOf("自动备好下一章");
    expect(start).toBeGreaterThan(-1);
    const block = engine.slice(start, start + 1200);
    expect(block).not.toContain("/api/game/start");
    expect(block).not.toContain("prisma.gameSession.update");
  });

  it("章名跟着收尾走：只覆盖占位名，玩家自己改过的不动", () => {
    expect(engine).toContain('const placeholderTitle = /^\\s*(未命名章节|第\\s*\\d+\\s*章)?\\s*$/.test(session.sagaChapter?.title || "");');
    expect(engine).toContain("#章名# 候选1｜候选2｜候选3");
    // 章名那行必须从正文里剥掉，不许让玩家读到「#章名# 雪夜叩门｜灯下无书」
    expect(engine).toContain("endingNarrative.replace(nameLine[0], \"\")");
  });

  it("回顾卡不许再用「已收束归档」这种全书收尾的语气", () => {
    expect(card).not.toContain("本章已收束归档");
    expect(card).toContain("本章停在这里，东西都带着。");
  });
});

describe("缩放：版心与案头随屏宽长", () => {
  const css = read("src/app/globals.css");

  it("版心跟随屏宽长到 1080，不许再被固定上限盖住", () => {
    // 2026-11-29 第六轮（用户第四次说「界面填不满」）：
    // 上一版 clamp(680px,72vw,860px)——比例项在 1194 以上就永久失效，
    // 1920 的窗口里正文两侧各空 259，2560 各空 383。
    // 现在 60vw / 上限 1080：1280→768、1440→864、1920→1080。
    expect(css).toContain("max-width: clamp(680px, 60vw, 1080px);");
    // 守"不许写回固定值"：只要比例项还在、上限还够大，宽屏就不会再空
    const m = css.match(/main\.zm-col > \* \{[\s\S]{0,120}?max-width: clamp\((\d+)px, (\d+)vw, (\d+)px\)/);
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBeGreaterThanOrEqual(50);
    expect(Number(m![3])).toBeGreaterThanOrEqual(1000);
  });

  it("版心宽度只有一处定义：zm-col 本身不再卡死宽", () => {
    // 这条守的是"某个区间没人管"：容器铺满、宽度只由 main.zm-col > * 决定，
    // 就不会出现「≥1181 有人改、901~1180 漏了」那种白条。
    const colBlock = css.slice(css.indexOf("\n.zm-col {"), css.indexOf("\n.zm-col {") + 120);
    expect(colBlock).toContain("max-width: none");
    expect(colBlock).not.toContain("720px");
    expect(css).toContain("main.zm-col > * {");
  });

  it("案头跟着长到 400，否则新版心又会多出两条白", () => {
    expect(css).toContain("flex: 0 1 clamp(300px, 20vw, 400px); min-width: 248px; align-self: stretch;");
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
