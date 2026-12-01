import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 沉浸感契约（源码级防回流）
 *
 * 这些断言在 2026-11-15 09:32 之前的 HEAD 上**必然红**：
 *  - game-prompts.ts 当时注入「- 时间：${ctx.worldNow.clock}」并要求正文时辰与之一致；
 *  - 规则 12 当时明写「季节推移 / 远方可能有消息传来 / 世界也在继续」；
 *  - page.tsx 当时在每轮正文下渲染「你 / 世 / 时」三行，书口显示 describeClock(clock)；
 *  - SagaMapPanel 当时默认显示「第一日 · 晨」与「世界刚刚动过什么」。
 *
 * 用户定调：正文只写当事人贴身经历，世界另有独立的窗，时间由叙事决定不算给玩家看。
 * 改动后这些字符串必须全数消失，一旦有人把它们加回来，这里立刻红。
 */
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf-8");

describe("正文不再被塞进世界与时间", () => {
  const prompts = read("src/core/game/game-prompts.ts");
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const map = read("src/components/game/saga/SagaMapPanel.tsx");

  it("提示词不再拿引擎推算的时间当「不得与之矛盾」的权威", () => {
    expect(prompts).not.toContain("- 时间：${ctx.worldNow.clock}");
    expect(prompts).not.toContain("正文里的时辰、所在地、随身物品必须与上面一致");
    expect(prompts).toContain("不要按轮次推算「第几日」");
    expect(prompts).toContain("可以一跳数年、可以倒叙");
  });

  it("旧「世界脉动」文案（远方 / 季节 / 全局时间）不再进正文规则", () => {
    expect(prompts).not.toContain("季节推移");
    expect(prompts).not.toContain("远方可能有消息传来");
    expect(prompts).not.toContain("时间持续流动");
    expect(prompts).not.toContain("让故事像活的世界");
  });

  it("新规则：眼前的事自己往前走，但只写当事人此刻感知得到的", () => {
    expect(prompts).toContain("这一段会自己往前走");
    expect(prompts).toContain("不跳到别处");
    expect(prompts).toContain("不必每轮都逼出一项选择");
  });

  it("正文轮次卡片里不再渲染「你 / 世 / 时」三行与尝试回执", () => {
    expect(page).not.toContain("后果三行：你 / 世 / 时");
    expect(page).not.toContain("t.timeLine.replace(/^时\\s*/, \"\")");
    expect(page).not.toContain("<span className=\"shrink-0 text-[var(--nv-text-tertiary)]\">世</span>");
    expect(page).not.toContain("🔍 {t.inspectBrief}");
    expect(page).toContain("扮演角色的人不该一边读小说一边读结算单");
  });

  it("书口不再显示推算时间，改回答「此身在哪」", () => {
    expect(page).not.toContain("describeClock(clock)");
    expect(page).not.toContain("import { describeClock");
    expect(page).toContain("此身");
    expect(page).not.toContain("<span>此刻</span>");
  });

  it("地图页回归纯地图：不显示第几日，也不复述世界回声", () => {
    expect(map).not.toContain("第一日 · 晨");
    expect(map).not.toContain("世界刚刚动过什么");
    expect(map).not.toContain("clockText");
    expect(map).not.toContain("worldLines");
  });

  it("世界推演是独立的一扇窗，默认收起（可看可不看）", () => {
    expect(page).toContain("WorldPushPanel");
    expect(page).toContain('const [showPushDrawer, setShowPushDrawer] = useState(false)');
    // 2026-11-26 书口五键统一两行：title 改成更具体的说明（原「世界推演 · 可看可不看」同义）
    expect(page).toContain("世界推演： NPC 自己过日子");
    expect(page).toContain("可看可不看，不打扰扮演");
  });

  it("玩家不指定动作也能让这一段继续：复用已有观察通道，不新增调用", () => {
    expect(page).toContain("不指定，让这一段自己往下走");
    expect(page).toContain('act("observe", "只是看着眼前，不做别的")');
  });
});

describe("世界能自生长：种子入口（持续更新 agent 的 KNOWN-LIMITATION 收口）", () => {
  const panel = read("src/components/game/saga/WorldPushPanel.tsx");
  const route = read("src/app/api/game/world/tick/route.ts");

  // 2026-11-17 契约升级：种子从「面板本地 useState」搬到「服务端落库」。
  // 旧断言锁的是本地自算——那正是「面板里世界被灭了、正文不知道」的根因，必须改。
  it("面板的种子走服务端落库，不再在本地 useState 里自算（2026-12-01：只留后果一种模式）", () => {
    expect(panel).toContain('action: "seed"');
    // 2026-12-01 用户令：删「重后果/重意图」双模式——玩家看不懂区别。种因只走 consequence。
    expect(panel).toContain('mode: "consequence"');
    expect(panel).not.toContain('mode: "intent"');
    expect(panel).not.toContain("seedIntent(s,");
    expect(panel).not.toContain("setSim(");
  });

  it("种子真的有落点：服务端调用 seedIntent / seedConsequence 并写库", () => {
    expect(route).toContain("seedIntent(");
    expect(route).toContain("seedConsequence(");
    expect(route).toContain("gameSession.update");
  });

  it("种子 id 用 tick + 序号，不拿 Date.now 破坏可回放", () => {
    expect(route).toContain("id: `seed-${sim.tick}-${sim.consequences.length + 1}`");
    expect(route).not.toContain("Date.now()");
    expect(route).not.toContain("Math.random()");
  });

  it("说明诚实：种下去约两拍成真、进大事记；且不再宣称「刷新即逝」（已经落库了）", () => {
    // 2026-12-01：意图模式删了，旧文案「后果到期必出，意图有机会兑现」随之删。
    expect(panel).toContain("约两拍后成真");
    expect(panel).not.toContain("刷新即逝");
    // 反向锁死：必须明写它会进存档，下一轮正文才知道
    expect(panel).toContain("正文必须与之相符");
  });

  it("2026-12-01 重排：无意义选项删了就不许回来", () => {
    // 「让世界走一步」：世界每轮都自动走一拍（DEFAULT_TICK_EVERY=1），手动按钮只产困惑
    expect(panel).not.toContain("让世界走一步");
    expect(panel).not.toContain('action: "tick"');
    // 「去哪看」过滤：把本来就少的条目再砍一遍，只会更空
    expect(panel).not.toContain("去哪里看");
    // 「世界观」手选行：从正文关键词自动认
    expect(panel).not.toContain("种意图");
    expect(panel).toContain("detectGenre");
  });

  it("2026-12-01 作者窗：主角不知道的事也推演出来（面板标「尚不知情」，正文不沾）", () => {
    // 面板层：unknown 有专门标注
    expect(panel).toContain("尚不知情");
    // 路由层：GET/POST 两处都得开 includeUnknown（面板=作者窗）
    expect(route).toContain("includeUnknown: true");
    // 正文层铁律不动摇：game-prompts 的 worldFactsSection 不带这个开关（grep 断言）
    const prompts = read("src/core/game/game-prompts.ts");
    expect(prompts).toContain("没列在这里的事，就是这个人还不知道的事");
  });
});

describe("maxloop 批次一 UI 哨兵（2026-11-15，Chair 批次表 B1-1/2/4/9/10/11）", () => {
  const panelPath = "src/components/game/saga/WorldPushPanel.tsx";
  const cssPath = "src/app/globals.css";
  const pagePath = "src/app/gamesaga/[sagaId]/page.tsx";
  const panel = read(panelPath);
  const css = read(cssPath);
  const page = read(pagePath);

  it("B1-1 流式隐藏锚覆盖全部结构标记（模型漏写段头也不闪现）", () => {
    const body = page.slice(page.indexOf("function hideStructBlocks"), page.indexOf("function SagaDetailInner"));
    expect(body).toContain("【情节进度");
    for (const k of ["RESULT", "CAUSE", "NE", "CI", "TRICK", "REVEAL"]) {
      expect(body).toContain(k);
    }
  });

  it("B1-2 面板底部文案不退化成「看板」，要说明它会进正文", () => {
    expect(panel).not.toContain("正文不会因此增长");
    // 2026-11-17：牵引仍走 action 通道；同时新增的一句是「这里陈列的会写进存档，正文必须与之相符」。
    // 旧文案「真会推故事走」被更硬的说法取代，断言语义不变：不能变成纯展示。
    expect(panel).toContain("正文必须与之相符");
  });

  it("B1-4 events/messages 渲染有上限（2026-12-01：大事记 slice(0,30)，往来 MESSAGE_CAP）", () => {
    expect(panel).toContain("MESSAGE_CAP");
    expect(panel).toContain("slice(0, 30)");
    expect(panel).not.toContain("view.messages.slice().reverse().map");
  });

  it("B1-9 fetch 失败不清空认识的人（保留旧值，网络抖动不闪断）", () => {
    expect(panel).not.toContain("if (alive) setPeopleByPlace({})");
  });

  it("B1-10 发现 pill 可手动消散", () => {
    expect(page).toContain("dismissDiscovery");
  });

  it("B1-11 抽屉偏移走 CSS 变量，窄视口不把关闭按钮推出屏幕", () => {
    expect(page).not.toContain("style={{ left: 66 }}");
    expect(page).not.toContain("style={{ right: 56 }}");
    expect(css).toContain("--zm-drawer-offset");
  });
});

// ── 「做事需要时间」：提示词里必须硬写，不能靠模型自觉 ──────────────────────
describe("不能虚空成功：提示词层也得挡住", () => {
  const prompts = read("src/core/game/game-prompts.ts");

  it("明确规定「需要时间的事一轮做不完」", () => {
    expect(prompts).toContain("需要时间的事，一轮做不完");
  });

  it("杀人第一轮最多写到摸时机，绝不写「他死了」", () => {
    expect(prompts).toMatch(/杀人尤其/);
    expect(prompts).toContain("绝不写「他死了」");
  });

  it("偷东西 / 送信同样不许一轮完成", () => {
    expect(prompts).toContain("绝不写「东西到手了」");
    expect(prompts).toContain("绝不写「人已经收到了」");
  });

  it("底层也挡住了：planAction 只返回 waiting，杀人最少两回合", async () => {
    const { planAction, MIN_ROUNDS } = await import("./world-actions");
    const a = planAction({ actor: "苏绾", kind: "kill", target: "陈伯", round: 5, seed: 1 });
    expect(a.status).toBe("waiting");
    expect(MIN_ROUNDS.kill).toBeGreaterThanOrEqual(2);
  });
});
