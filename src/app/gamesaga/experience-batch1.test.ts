import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 体验第一批六条（2026-11-27 晚）。
 *
 * 这六条都是"根因已定位、改动很小"的接线问题，用源码断言钉住，
 * 免得以后重构又悄悄退回旧行为（这个仓库已经踩过好几次"修了又被覆盖"）。
 */
describe("① 恢复选章按「最近玩」而不是「轮次最多」", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("排序键是 sessionUpdatedAt", () => {
    expect(page).toContain("const at = (c: SagaChapter) => Date.parse(c.sessionUpdatedAt || \"\") || 0;");
    expect(page).toContain(".sort((a, b) => at(b) - at(a))[0]");
    expect(page).not.toContain(".sort((a, b) => b.sessionRound - a.sessionRound)[0]");
  });

  it("接口把 sessionUpdatedAt 与最近一局一起给出", () => {
    const api = read("src/app/api/game/saga/[sagaId]/route.ts");
    expect(api).toContain("sessionUpdatedAt: c.sessions[0]?.updatedAt ?? null");
    expect(api).toContain('orderBy: { createdAt: "desc" }');
    expect(api).toContain("updatedAt: true");
  });
});

describe("② 多开章节要能分辨", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const css = read("src/app/globals.css");

  it("左书脊刻度区分「玩过的章」并带 title", () => {
    expect(page).toContain("c.sessionRound > 0 ? \" played\"");
    expect(page).toContain("第 ${c.index} 章 · ${");
    expect(css).toContain(".zm-scale i.played {");
  });

  it("建新章时点名还有哪章开着（不静默归档，多开是允许的）", () => {
    expect(page).toContain("const stillOpen = (saga?.chapters || []).filter(");
    expect(page).toContain("还开着，左「目」目录可切回");
  });
});

describe("③ 「观察」要带探查通道", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("快捷动作 observe 声明 inspectChannel", () => {
    expect(page).toContain('inspectChannel: "observe" as const');
  });

  it("点击时透传给 act（此前只有「点人名开卡→打量」那条路会传）", () => {
    expect(page).toContain('"inspectChannel" in action ? { inspectChannel: action.inspectChannel } : undefined');
  });

  it("引擎的观察对象也从上一轮正文里找（快捷动作文本只有「观察」两个字）", () => {
    const engine = read("src/core/game/game-engine.ts");
    expect(engine).toContain("const lastNarrative = (ctx.previousTurns || [])");
    expect(engine).toContain("lastNarrative.includes(c.name)");
  });
});

describe("④ 聊天回话给长度口径", () => {
  const route = read("src/app/api/game/world/chat/route.ts");

  it("system prompt 里有「回话口径」并要求落地细节", () => {
    expect(route).toContain("回话口径");
    expect(route).toContain("40–120 字");
    expect(route).toContain("带一个具体的细节");
  });
});

describe("⑤ 列表页显示「玩到第几章」", () => {
  const api = read("src/app/api/game/saga/route.ts");
  const page = read("src/app/gamesaga/page.tsx");

  it("接口算的是有进度的最大章号，不是章节总数", () => {
    expect(api).toContain("playedChapterIndex: played?.index ?? null");
    expect(api).toContain(".filter((x) => x.sess && (x.sess.currentRound || 0) > 0)");
  });

  it("卡片用 playedChapterIndex 且带字数轮次", () => {
    expect(page).toContain("s.playedChapterIndex");
    expect(page).toContain("玩到第");
    expect(page).toContain("s.playedRound || 0");
  });
});

describe("⑥ 书口入口看得懂", () => {
  it("教程按家室/墨灵/往来分组解释，并保留下划线配色说明", () => {
    const page = read("src/app/gamesaga/[sagaId]/page.tsx");
    expect(page).toContain("右侧书口");
    expect(page).toContain("<b>家室</b>");
    expect(page).toContain("<b>墨灵</b>");
    expect(page).toContain("<b>传音</b> 找人说事");
    expect(page).toContain("朱红实线=人");
  });
});
