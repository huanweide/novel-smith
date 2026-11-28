// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ProseBody } from "./GameCanvas";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 正文分段与段首缩进（2026-11-27）。
 *
 * 真机：整块 whitespace-pre-wrap 渲染时，text-indent 只作用于第一行——
 * 屏幕上每段都顶格，读起来像日志，不像书页。模型输出基本一行一段，
 * 所以按 \n 拆成 <p> 是让「段首缩进两字」真正生效的唯一办法。
 */
describe("ProseBody：正文按行分段，段首缩进", () => {
  it("多行文本拆成多个段落，每段都带缩进类", () => {
    const { container } = render(
      <ProseBody text={"第一段话。\n第二段话。\n\n第三段话。"} />
    );
    const ps = container.querySelectorAll("p");
    expect(ps).toHaveLength(3);
    for (const p of Array.from(ps)) {
      expect(p.className).toContain("indent-[2em]");
    }
    expect(ps[2].textContent).toBe("第三段话。");
  });

  it("空行与首尾空白不产生空段落", () => {
    const { container } = render(<ProseBody text={"\n\n甲。\n\n\n乙。\n\n"} />);
    const ps = Array.from(container.querySelectorAll("p"));
    expect(ps.map((p) => p.textContent)).toEqual(["甲。", "乙。"]);
  });

  it("流式生成时带光标，且光标在段落之外", () => {
    const { container } = render(<ProseBody text={"写到一半"} streaming />);
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.querySelector("span.animate-pulse")).toBeTruthy();
  });

  it("接线：画布用 ProseBody 渲染历史与流式文本（不是回到整块 pre-wrap）", () => {
    const src = read("src/components/game/GameCanvas.tsx");
    expect(src).toContain("<ProseBody text={turn.narrative} />");
    expect(src).toContain("<ProseBody text={lastNarrative} streaming />");
    expect(src).not.toContain("{turn.narrative}\n            </div>");
  });
});
