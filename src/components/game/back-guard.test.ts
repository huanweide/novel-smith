import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/**
 * 离开游戏页必须先问一句（2026-11-27）。
 *
 * 准备页写着「点结束并导出，整程自动收尾成正文」，但顶栏左上角那个返回箭头
 * 原来是直接 router.push 走人：既不收尾也不提示，玩家很容易以为退出即保存。
 * 现在两条路都摆明：先收尾（含对比模式）/ 直接离开（对局保留可续）。
 */
describe("返回工作区：进行中先确认", () => {
  const src = read("src/components/game/page/useGamePage.ts");

  it("handleBack 在 playing 且有 sessionId 时先 confirmDialog", () => {
    expect(src).toContain("const handleBack = async () => {");
    expect(src).toContain('if (state.status === "playing" && state.sessionId) {');
    expect(src).toContain("先收尾");
    expect(src).toContain("直接离开");
  });

  it("两个出口都在：收尾走结束确认，离开才 router.push", () => {
    expect(src).toContain("setShowEndConfirm(true);");
    expect(src).toContain("router.push(`/workspace/${projectId}`);");
  });

  it("没有活跃局（准备页）不该被这段拦住——判据要先看 status", () => {
    // 若改成只看 sessionId，准备页点返回也会弹「还没收尾」
    const back = src.slice(src.indexOf("const handleBack = async"));
    expect(back.indexOf('state.status === "playing"')).toBeLessThan(back.indexOf("confirmDialog("));
  });
});

/**
 * 「没有活跃局」不是 4xx（2026-11-27）。
 *
 * 前端每次进「出发前」都会按 nodeId 探一次活；没开局是常态。
 * 原来回 400，浏览器控制台每条都记一条红字，也把正常状态混进错误率。
 */
describe("state 探活：查无活跃局返回 200", () => {
  const src = read("src/app/api/game/state/route.ts");

  it("空 sessionId 走 ok:true + sessionId:null，而不是 400", () => {
    expect(src).toContain("return NextResponse.json({ ok: true, sessionId: null, summary: null });");
    expect(src).not.toContain('{ ok: false, error: "缺少 sessionId" }, { status: 400 }');
  });
});
