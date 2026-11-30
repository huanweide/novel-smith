/**
 * 故事线工作台 · 接线（2026-11-29）
 *
 * 用户原话：「我让你学的是这个前端到后端……小说模块模式很多闪光点可复用模块，
 * 请你细致 1:1 复刻即可」——配图是小说模式的「故事线工作台」两栏模态。
 *
 * 所以钉的不是"有故事线功能"，而是**结构真的搬过来了**：
 * 整页模态（不是 392px 抽屉）、左树 + 右详情、四个页签、两句原样的空态文案。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("故事线工作台", () => {
  const wb = read("src/components/game/saga/StoryWorkbench.tsx");
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const css = read("src/app/globals.css");

  it("开在整页模态里，不再塞在抽屉里", () => {
    // 2026-11-29：max-w-5xl + max-h 改成固定 92vh 高。
    // 原来只有「最大高度」，内容少时模态缩成中间一小块（用户截图：因果页空态时只有 300px 高），
    // 两栏工作台读起来像弹窗而不像工作台。
    expect(wb).toContain('panelClassName="nv-wb w-full max-w-[min(1180px,96vw)] h-[92vh] flex flex-col overflow-hidden"');
    expect(page).toContain("<StoryWorkbench");
    expect(page).toContain("setStoryOpen(true)");
    // 抽屉里只留入口，不许再内嵌整个面板
    expect(page).not.toContain("<NarrativeStoryPanel");
  });

  it("两栏：左树 300px + 右详情", () => {
    expect(wb).toContain('className="nv-wb-left"');
    expect(wb).toContain('className="nv-wb-right"');
    expect(css).toContain(".nv-wb-left {");
    expect(css).toContain("flex: 0 0 300px");
  });

  it("四个页签与小说工作台同构", () => {
    for (const t of ["总纲", "时间轴", "线索", "因果"]) {
      expect(wb).toContain(t);
    }
    expect(wb).toContain('["elements", "总纲"]');
    expect(wb).toContain('["causal", "因果"]');
  });

  it("两句空态文案与小说界面一字不差", () => {
    expect(wb).toContain("还没有故事线");
    expect(wb).toContain("请选择左侧故事线以查看详情");
  });

  it("明暗分开：暗线只在上帝视角出现，且标一个「暗」字", () => {
    expect(wb).toContain("data?.canSeeHidden");
    expect(wb).toContain("暗线 · 仅上帝视角可见");
    expect(wb).toContain("visibility === \"hidden\"");
  });

  it("按钮按下要缩一档（小说侧是 active:scale-[0.97]）", () => {
    expect(css).toContain(".nv-wb-gen:active:not(:disabled) { transform: scale(0.97); }");
    expect(css).toContain(".nv-wb-zero-btn:active:not(:disabled) { transform: scale(0.97); }");
    expect(css).toContain(".nv-wb-tabs button.on");
  });

  it("纸本皮肤压掉 Modal 的圆角玻璃：同一个组件，游戏模式是纸", () => {
    expect(css).toContain(".nv-wb.surface-floating {");
    expect(css).toContain("border-radius: 0;");
  });
});
