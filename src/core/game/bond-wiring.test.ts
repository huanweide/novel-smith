import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureBondLink } from "./world-contacts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("关系请求 · 接线（真机功能必须在这几处都通）", () => {
  const route = read("src/app/api/game/world/social/route.ts");
  const social = read("src/components/game/saga/SocialPanel.tsx");
  const person = read("src/components/game/saga/PersonPanel.tsx");

  it("接口有 request-bond 与 unbind 两条路", () => {
    expect(route).toContain('action === "request-bond"');
    expect(route).toContain('action === "unbind"');
  });

  it("请求先过硬门槛，再让模型演他的反应，只有应了才落库", () => {
    expect(route).toContain("gateBondRequest(ctx)");
    expect(route).toContain("buildBondRequestPrompt({");
    expect(route).toContain("parseBondVerdict(raw)");
    expect(route).toContain('verdict?.verdict === "accepted"');
    expect(route).toContain("force: true");
  });

  it("血亲断不了——接口里明确一票否决", () => {
    expect(route).toContain("血缘断不了");
    expect(route).toContain("isDissolvable(cur)");
  });

  it("**前端不再一键设关系**：关系请求只走推演接口，入口在人物卡", () => {
    // 2026-12-08：SocialPanel 重构为多轮对手戏互动台，关系请求入口统一收进 PersonPanel；
    // 约束本身不变——任何前端都不许直接 action:"bond" 一键设关系。
    expect(social).not.toContain('action: "bond"');
    expect(person).not.toContain('action: "bond"');
    expect(person).toContain('action: "request-bond"');
  });

  /**
   * 2026-11-28 用户原话：「交互不需要这样 而是一段整体推演，这样太尬了，判定是后台不是前台的」。
   * 旧断言要求前端把「开口 / 他心里 / 他回你」四帧逐条摆出来——那正是被否掉的样子。
   * 现在两面都只渲染一段（.zc-proc-text / .zp-proc-text），不再有阶段标签。
   */
  it("前端把推演写成一段，而不是拆成带标签的四帧", () => {
    // 2026-12-08：SocialPanel 改为多轮对手戏（zi-compact-turns 逐轮对话 + 一句结果），
    // 仍然没有「他心里/开口/回应」四帧阶段标签；PersonPanel 保留一段式关系推演。
    expect(social).toContain("zi-compact-turns");
    expect(social).not.toContain('s.stage === "read" ? "他心里"');
    expect(social).not.toContain("zc-proc-steps");
    expect(person).toContain("zp-proc-text");
    expect(person).not.toContain("zp-proc-steps");
    expect(person).toContain('action: "request-bond"');
  });

  it("请求要能写想说的话（可留空，由角色自行应答）", () => {
    // 2026-11-29：只换文案口径（口语 → 书面），能力没变；
    // 2026-12-08：关系请求入口只在 PersonPanel，bondWords 随之只查 PersonPanel。
    expect(person).toContain("bondWords");
  });

  it("人物卡有求关系的入口，血亲不在请求列表里", () => {
    expect(person).toContain("求一段关系");
    expect(person).toContain("他得应，不是点了就有");
    // 请求列表里没有 kin（血缘只能看）——只查那个对象字面量本身，别把后文也算进来
    const start = person.indexOf("const BOND_ASK_LABEL");
    const block = person.slice(start, person.indexOf("};", start));
    expect(block).toContain("master");
    expect(block).not.toContain("kin");
  });

  it("人物卡是一张摊开的大图，不是小挂件", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("width: min(1180px, 94vw)");
    expect(css).toContain("height: min(88vh, 880px)");
    // 2026-11-25 对标鬼谷人物界面：立绘从 152×200 放大到 216×288
    expect(css).toContain("width: 216px; height: 288px");
    // 页签横跨顶栏（不是挤在右栏上方）
    expect(css).toContain(".zp-topbar");
    expect(css).toContain(".zp-topbar .zp-tab { padding: 13px 18px 11px; font-size: 15px");
  });

  it("关系图谱与判定日志都要真接进 UI（防止写了没人用）", () => {
    const person = read("src/components/game/saga/PersonPanel.tsx");
    expect(person).toContain("buildRelationGraph");
    expect(person).toContain('setGraphTab("kin")');
    expect(person).toContain('setAffinitySide("theirs")');

    const page = read("src/app/gamesaga/[sagaId]/page.tsx");
    expect(page).toContain("RollTracePanel");
    expect(page).toContain("showRollTrace");

    const css = read("src/app/globals.css");
    expect(css).toContain(".zg-map");
    expect(css).toContain(".rt-lines");

    // 五层属性也要真接进概览页
    expect(person).toContain("AttributeLayersPanel");
    // 2026-11-26 五层属性从手风琴改成并排卡片：展开态样式随之改名
    expect(css).toContain(".al-card.open");
    expect(css).toContain(".al-grid {");

    // NPC 主动行动的「结果 / 详情」分层也要真接进交互面板。
    // 2026-11-29：删掉「让他动」与「详推」开关，过程改成另开一页。
    // 2026-12-08：SocialPanel 重构为多轮对手戏，旧的 /api/game/world/process「生成经过」
    // 详情页被完整的场景轮次记录（zi-compact-turns + 结果 verdict）取代；
    // 判定日志 RollTracePanel 仍在 page.tsx，这里改钉新场景记录与结果的真实接线。
    const social = read("src/components/game/saga/SocialPanel.tsx");
    expect(social).toContain("interact_turn");
    expect(social).toContain("interact_settle");
    expect(social).toContain("displayScene.verdict");
    // 不许再把「让他动」这颗按钮加回来（NPC 自己过日子，不靠玩家催）。
    // 注释里引用了用户原话，所以钉的是"不再是按钮文案"这个形态。
    expect(social).not.toContain('"让他动"');
    expect(social).not.toContain('action: "step"');
    expect(css).toContain(".zc-detail");
    expect(css).toContain(".zc-outcome-stages");
  });
});

describe("ensureBondLink · 请求被应下之后才落库", () => {
  it("默认：不在开局互通之列的关系不会凭空建链（旧坑）", () => {
    const r = ensureBondLink([], { a: "甲", b: "乙", bond: "ally", round: 1 });
    expect(r.created).toBe(false);
  });

  it("force：对方应下时强制建立，来路记为 request", () => {
    const r = ensureBondLink([], { a: "甲", b: "乙", bond: "ally", round: 1, force: true });
    expect(r.created).toBe(true);
    expect(r.link?.bond).toBe("ally");
    expect(r.link?.status).toBe("accepted");
    expect(r.link?.origin).toBe("request");
  });

  it("血亲的来路仍然是 kin", () => {
    const r = ensureBondLink([], { a: "甲", b: "乙", bond: "kin", round: 1 });
    expect(r.link?.origin).toBe("kin");
  });
});
