import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VERSIONS } from "./changelog-data";
import { LATEST_VERSION, CHANGELOG_BRIEF } from "./changelog-meta";

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const firstHeading = changelog.match(/^##\s+(v?[0-9.]+)/m)?.[1] ?? "";

describe("更新面板与版本事实一致", () => {
  it("package / meta / CHANGELOG / 面板第一条是同一个版本", () => {
    expect(LATEST_VERSION).toBe(`v${pkg.version}`);
    expect(firstHeading).toBe(LATEST_VERSION);
    expect(VERSIONS[0]?.version).toBe(LATEST_VERSION);
    expect(VERSIONS[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(VERSIONS[0]?.sections.length).toBeGreaterThan(0);
  });

  it("首页摘要与面板最新条目都有实质内容", () => {
    expect(CHANGELOG_BRIEF.length).toBeGreaterThanOrEqual(3);
    for (const line of CHANGELOG_BRIEF) {
      expect(line.trim().length).toBeGreaterThan(12);
    }
    const items = VERSIONS[0]!.sections.flatMap((s) => s.items);
    expect(items.length).toBeGreaterThanOrEqual(3);
  });

  it("最新面板只写用户看得懂的话，不写开发黑话", () => {
    const latest = VERSIONS[0]!;
    const text = [latest.title, ...latest.sections.flatMap((s) => [s.label, ...s.items])].join("\n");
    const forbidden = /\b(tsc|vitest|prisma|next build|commit|push|SSE|API|route|health|reviewStatus|PLAN|CHANGELOG|README)\b|测试用例|提交哈希|数据库迁移/i;
    const hit = text.match(forbidden);
    expect(hit ? hit[0] : "").toBe("");
  });
});
