import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 浮层层级守卫（2026-12-12 用户令：点开的东西必须在最上面，左右都被压）。
 *
 * 真机故障：抽屉 `z-index: 60`，但它渲染在 `relative z-10` 的正文容器里——
 * 只要祖先带 z-index 就新建层叠上下文，60 只在里面比大小；
 * 顶栏是同级的 `z-40`，于是整排顶栏控件压在抽屉与遮罩上
 * （浏览器 elementFromPoint 在抽屉区域命中 `.zm-topctl`）。
 *
 * 修法不是调大数字，而是让浮层挂到主题根、脱离那个层叠上下文。
 * 这组断言守的就是「别再有人把抽屉写回内容层里」。
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, "src", p), "utf8");

describe("游戏页浮层：三个抽屉都必须走 FloatingLayer", () => {
  const page = read("app/gamesaga/[sagaId]/page.tsx");

  it("抽屉数量与浮层数量一致（3 个：左栏 / 世界推演 / 右栏）", () => {
    const drawers = [...page.matchAll(/className="zm-drawer/g)].length;
    const open = [...page.matchAll(/<FloatingLayer>/g)].length;
    const close = [...page.matchAll(/<\/FloatingLayer>/g)].length;
    expect(drawers).toBe(3);
    expect(open).toBe(3);
    expect(close).toBe(3);
  });

  it("每个抽屉前面都能找到 FloatingLayer 开标签（缩进再深也不许写回容器里）", () => {
    for (const m of page.matchAll(/className="zm-drawer/g)) {
      const before = page.slice(Math.max(0, m.index! - 600), m.index);
      expect(before).toContain("<FloatingLayer>");
    }
  });

  it("遮罩与抽屉同属一个浮层（点外部关闭不会点到底下正文）", () => {
    // 三个 mask 后面紧跟的 drawer 必须被同一层包住：按顺序配对检查
    const masks = [...page.matchAll(/className="zm-mask"/g)].map((m) => m.index!);
    expect(masks.length).toBe(3);
    for (const i of masks) {
      const next = page.indexOf('className="zm-drawer', i);
      const layer = page.lastIndexOf("<FloatingLayer>", next);
      expect(layer).toBeGreaterThan(-1);
      expect(layer).toBeLessThan(i);
    }
  });
});

describe("两个文风面板：根节点就是浮层层，任何调用点都自动正确", () => {
  for (const f of ["components/game/saga/GameStylePanel.tsx", "components/game/saga/VoicePromptPanel.tsx"]) {
    it(`${f} 的 return 直出 FloatingLayer，且不复用裸 fragment`, () => {
      const src = read(f);
      expect(src).toMatch(/return \(\s*<FloatingLayer>/);
      expect(src).toContain("</FloatingLayer>");
      expect(src).toMatch(/className="zm-mask"/);
    });
  }
});

describe("FloatingLayer 本身：挂主题根，不是就地渲染", () => {
  const src = read("components/ui/floating-layer.tsx");

  it("用 createPortal 挂载", () => {
    expect(src).toContain("createPortal");
  });

  it("优先挂 [data-game-theme] 根：保住纸面主题作用域（84 条规则挂在这层）", () => {
    expect(src).toContain('document.querySelector<HTMLElement>("[data-game-theme]")');
    expect(src).toContain("?? document.body");
  });

  it("SSR 安全：挂载前返回 null，不在渲染期碰 document", () => {
    expect(src).toMatch(/if \(!host\) return null/);
    expect(src).toMatch(/useEffect\(\(\) => \{\s*setHost\(pickHost\(\)\)/);
  });
});
