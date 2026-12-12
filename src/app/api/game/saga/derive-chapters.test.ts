import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 导入 → 游戏本：章节必须真的入册（2026-12-12 用户反馈「导入后进游戏只有一章空的」）。
 *
 * 这条链路的病灶很具体：derive 只建一个空「第一章」，导入的几十章只躺在
 * sourceSnapshot 里当快照——玩家进游戏看到一章、点不进去，以为导入失败。
 * 这里钉三件事，任何一条退回去都算故障：
 *   ① 派生时把项目的导入章搬成 GameSagaChapter；
 *   ② 搬进来的是前史（archived），不是"正在进行的那一章"；
 *   ③ 开局章排在它们**之后**（index = 导入章数 + 1），不是压在第一章。
 */

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("派生游戏本：导入章节入册", () => {
  const route = read("src/app/api/game/saga/route.ts");

  it("派生时读项目里导入的正文（source=imported + 有字数的正文章）", () => {
    expect(route).toContain('source: "imported"');
    expect(route).toContain('type: "chapter"');
    expect(route).toContain("wordCount: { gt: 0 }");
  });

  it("搬进游戏本时标记为前史，不挤占进行中的章", () => {
    expect(route).toMatch(/status:\s*"archived"/);
    // 搬的是正文，不是只搬标题
    expect(route).toContain("content: n.content");
  });

  it("开局章排在导入章之后，而不是无条件的第 1 章", () => {
    expect(route).toContain("importedChapters.length + 1");
    expect(route).toContain("importedChapterCount");
  });
});

describe("首页导入入口：端到端三段", () => {
  const launcher = read("src/components/import/NovelImportLauncher.tsx");

  it("支持粘贴正文（与写作区入口能力一致）", () => {
    expect(launcher).toContain("粘贴正文");
    expect(launcher).toContain("pastedText");
  });

  it("完成页报数并给三个去处", () => {
    expect(launcher).toContain("已导入 {imported.summary.chapters} 章");
    expect(launcher).toContain("继续写小说");
    expect(launcher).toContain("进写作台");
    expect(launcher).toContain("进入游戏模式");
  });

  it("没有内容时不许进下一步（不能点了没反应）", () => {
    expect(launcher).toContain("const hasContent");
    expect(launcher).toContain("disabled={!hasContent || busy}");
  });

  it("对话框能接受粘贴文本并把书名兜住（不出现「粘贴文本」当书名）", () => {
    const dialog = read("src/components/import/NovelImportDialog.tsx");
    expect(dialog).toContain("appendSource");
    expect(dialog).toContain('fd.append("text", text)');
    expect(dialog).toContain('fd.append("title", titleHint.trim())');
  });
});
