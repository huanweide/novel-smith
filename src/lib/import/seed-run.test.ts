import { describe, it, expect, vi, beforeEach } from "vitest";

const extractAssets = vi.fn();
const summarizeAssets = vi.fn();
const seedAssets = vi.fn();

vi.mock("./extract-assets", () => ({
  extractAssets: (...args: unknown[]) => extractAssets(...args),
  summarizeAssets: (...args: unknown[]) => summarizeAssets(...args),
}));
vi.mock("./seed-assets", () => ({
  seedAssets: (...args: unknown[]) => seedAssets(...args),
}));

import { extractAndSeedAssets, minCharacterMentionsFor, SHORT_NOVEL_CHAPTERS } from "./seed-run";
import type { ParsedChapter } from "./types";

const chapters: ParsedChapter[] = [
  { index: 0, title: "一", content: "沈砚走进药铺。" } as ParsedChapter,
  { index: 1, title: "二", content: "掌柜抬头。" } as ParsedChapter,
];

describe("导入提炼的唯一入口", () => {
  beforeEach(() => {
    extractAssets.mockReset();
    summarizeAssets.mockReset();
    seedAssets.mockReset();
    extractAssets.mockReturnValue({ characters: [], lore: [] });
    summarizeAssets.mockReturnValue({ characters: 0, lore: 0 });
    seedAssets.mockResolvedValue({ charactersCreated: 0 });
  });

  it("短篇 2 次、长书 5 次，边界就是 20 章", () => {
    expect(minCharacterMentionsFor(0)).toBe(2);
    expect(minCharacterMentionsFor(SHORT_NOVEL_CHAPTERS - 1)).toBe(2);
    expect(minCharacterMentionsFor(SHORT_NOVEL_CHAPTERS)).toBe(5);
    expect(minCharacterMentionsFor(120)).toBe(5);
  });

  it("默认按篇幅算门槛，并显式覆盖时用覆盖值", async () => {
    await extractAndSeedAssets(chapters, { projectId: "p1" });
    expect(extractAssets.mock.calls[0][1]).toMatchObject({ minCharacterMentions: 2 });

    await extractAndSeedAssets(chapters, { projectId: "p1", minCharacterMentions: 7 });
    expect(extractAssets.mock.calls[1][1]).toMatchObject({ minCharacterMentions: 7 });
  });

  it("正文一定传给 seedAssets —— 漏传就只剩空壳卡（这条是回归守卫）", async () => {
    await extractAndSeedAssets(chapters, { projectId: "p1", importSourceKey: "src-1" });
    expect(seedAssets).toHaveBeenCalledTimes(1);
    const arg = seedAssets.mock.calls[0][0];
    expect(arg.chapters).toBe(chapters);
    expect(arg.importSourceKey).toBe("src-1");
    expect(arg.projectId).toBe("p1");
  });

  it("dryRun 只出预览，不建卡", async () => {
    const r = await extractAndSeedAssets(chapters, { projectId: "p1", dryRun: true });
    expect(seedAssets).not.toHaveBeenCalled();
    expect(r.seeded).toBeNull();
  });
});
