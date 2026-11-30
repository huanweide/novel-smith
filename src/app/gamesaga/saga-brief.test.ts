import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 游戏本（唯一的「游戏模式」）的进入与离开（2026-11-27）。
 *
 * 用户口径：章节里那个只是自由模式，不算游戏模式；游戏模式＝/gamesaga 的游戏本。
 * 这一轮把「点进去到第一句话之间」补上，并把三个破坏性动作接上同一套确认弹窗。
 */
describe("游戏本 · 出发前", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("章节已选但没开局时，中栏是出发前，不是「从左侧选一章」的空台", () => {
    // 2026-11-28：加了「归档章不算出发前」的判据（否则回看会退回这张表，收尾看不见）
    expect(page).toContain('status === "idle" && activeChapter.sessionRound === 0 && activeChapter.status !== "archived" ? (');
    // 2026-11-29 文案规范：前端一律书面语（用户：「不能使用口语化前端」）
    expect(page).toContain("开场方式");
    expect(page).toContain("当前角色");
    expect(page).toContain("这一章");
  });

  it("开场意图真的传进开局接口（不是写了个输入框没人读）", () => {
    const start = page.slice(page.indexOf("const startChapter = async"));
    expect(start.slice(0, 600)).toContain("concept?: string");
    expect(start.slice(0, 1200)).toContain("...(concept && concept.trim() ? { concept: concept.trim() } : {}),");
    expect(page).toContain("void startChapter(activeChapter, openingIdea)");
  });

  it("出发前能换视角与改角色卡，不用先开局再说", () => {
    expect(page).toContain('{ v: "first", label: "沉浸"');
    expect(page).toContain("void setNarrativeMode(m.v)");
    expect(page).toContain("setSheetName(saga.playAsName || null); setSheetOpen(true);");
  });
});

describe("游戏本 · 进入时落到哪", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("没有可恢复的局就自动落到第一个未归档章（少两跳）", () => {
    expect(page).toContain("const autoPickedRef = useRef(false);");
    expect(page).toContain("setActiveChapter(live[0]);");
  });

  it("有进度的章让给「接着玩」，别被自动选章抢掉", () => {
    // 抢了的话：resumeChapter 因为 activeChapter 已存在直接 return，进度就停在空正文上
    expect(page).toContain("if (live.some((c) => c.sessionId && c.sessionRound > 0)) return;");
  });

  it("?fresh=1 不再偷偷开场（一次模型调用要玩家自己点）", () => {
    const fresh = page.slice(page.indexOf("const autoStartedRef"), page.indexOf("const autoStartedRef") + 900);
    expect(fresh).not.toContain("startChapter");
    expect(fresh).toContain('url.searchParams.delete("fresh")');
  });
});

describe("游戏本 · 破坏性动作都先问一句", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("结束本章用纸本弹窗，不用原生 confirm", () => {
    expect(page).toContain('title: "结束本章？"');
    expect(page).not.toContain('confirm("结束本章？');
  });

  /**
   * 2026-11-28：一次做两件不可逆事的那条路（收尾 + 立刻开新章）被用户砍掉了——
   * 他要「看完收尾自己去第二章」。所以确认框只剩一处：**结束本章**（写收尾 + 归档）。
   * 断言跟着改成"这一处必须问"，并钉死旧路径不许回来。
   */
  it("结束本章（写收尾+归档）必须先确认，且不再自动跳下一章", () => {
    const fn = page.slice(page.indexOf("const endChapter = async"));
    expect(fn.slice(0, 900)).toContain("await confirmDialog({");
    expect(fn.slice(0, 900)).toContain('title: "结束本章？"');
    expect(page).not.toContain("const continueNextChapter");
  });

  it("退出时说清「不丢进度但要结束本章才写进正文」", () => {
    expect(page).toContain('title: "退出这一程？"');
    expect(page).toContain("要等「结束本章」才会写进章节正文");
  });

  it("删除章节也不再弹系统框", () => {
    expect(page).toContain("const deleteChapter = async (c: SagaChapter) => {");
    expect(page).toContain("danger: true");
    expect(page).not.toContain("if (!confirm(`删除第");
  });
});

describe("游戏本 · 正文排版", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");

  it("历史轮次按行拆段（纸本段首要缩进）", () => {
    expect(page).toContain("{t.narrative.split(/\\n+/).filter(Boolean).map((para, pi) => (");
  });

  it("流式正文也拆段，末段才挂光标", () => {
    expect(page).toContain("const paras = streamed.split(/\\n+/).filter(Boolean);");
    expect(page).toContain("pi === list.length - 1 && <span className=\"nv-typing-caret\" aria-hidden />");
  });

  it("继续本章时的旧正文同样按段落排（不是一整块 pre-wrap）", () => {
    expect(page).toContain("{narrative.split(/\\n+/).filter(Boolean).map((para, pi) => (");
  });
});
