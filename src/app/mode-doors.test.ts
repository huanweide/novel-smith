/**
 * 两种模式"在门口就分开"的接线判别测试（v3.1.171）。
 *
 * 这一轮改的是产品结构，最容易复发的病是「改回去一点」：
 * 首页又把游戏入口缩回一张等价小卡、探讨页又长出「切换为游戏模式」的暗门、
 * 游戏门厅又把人赶去聊 11 步、一句话开局之后又把玩家丢在空台上。
 * 四条各钉一个断言，谁改回去谁红。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("① 首页第一屏就是岔路口", () => {
  const home = read("src/app/home-dashboard.tsx");
  // 2026-12-12 用户令「不需要做成两套」：两道门并进唯一的 HomeHero，
  // 结构与配色不再按主题分叉，所以门的定义搬到了 home-hero.tsx。
  const hero = read("src/components/home/home-hero.tsx");

  it("两道门都在，且各自说清产出", () => {
    expect(hero).toContain("写成一本书");
    expect(hero).toContain("走进一个世界");
    expect(hero).toContain('href: "/explore"');
    expect(hero).toContain('href: "/gamesaga"');
    expect(home).toContain("<HomeHero />");
  });

  it("游戏门用的就是同一套皮肤（同一个组件、同一套令牌）", () => {
    expect(hero).not.toContain('data-game-theme="paper"');
    expect(hero).not.toContain("--zm-paper");
    // 两扇门共用一个 className，不许再给其中一扇套另一套模子
    expect(hero).toContain('className="yb-door"');
  });

  it("没有第二处选模式的区块（同一页让人选两遍等于没说清）", () => {
    expect(home).not.toContain('id="modes"');
    expect(home).not.toContain("nf-hero-legacy");
  });
});

describe("② 探讨页只做小说，不再通向游戏", () => {
  const explore = read("src/app/explore/page.tsx");

  it("游戏模式的产出目标彻底移除", () => {
    expect(explore).not.toContain("asGame");
    expect(explore).not.toContain("produceMode");
    expect(explore).not.toContain("GAME_STEP_DESCRIPTIONS");
  });

  it("没有「先选最终产出」的首屏弹窗，也没有切换暗门", () => {
    expect(explore).not.toContain("先选最终产出");
    expect(explore).not.toContain("切换为");
    expect(explore).not.toContain('get("as")');
  });

  it("右栏产出只有一种：生成小说项目", () => {
    const panel = read("src/components/explore/AdoptedContentPanel.tsx");
    expect(panel).toContain("开始写这本书");
    expect(panel).not.toContain("asGame");
  });
});

describe("③ 游戏门厅：先给感觉，进去前过设定的闸", () => {
  const gate = read("src/app/gamesaga/page.tsx");

  /**
   * 2026-11-27 用户改口径：「开场也要设定，不能随意进去，之前的讨论模式」。
   * 原来这条断言的是"一句话直开"，正好反过来——现在钉住"没有旁门"。
   */
  it("没有一句话直开的路：新世界只能从设定页进", () => {
    expect(gate).not.toContain('mode: "fresh"');
    expect(gate).not.toContain("world-sentence");
    expect(gate).toContain('href="/gamesaga/setup"');
    expect(gate).not.toContain("/explore?as=saga");
    expect(gate).not.toContain("从创作模式开始");
  });

  it("门厅也是纸本皮肤，进门前就换了材质", () => {
    // 2026-12-02 用户令「游戏模式内默认宣纸，别的看不清楚字体」：游戏三页固定 paper 皮
    expect(gate).toContain('data-game-theme="paper"');
  });

  it("以一本书为前传用的是 derive（冻结快照，不动正文）", () => {
    expect(gate).toContain('mode: "derive"');
  });
});

describe("④ 开局之后直接进场景，不落在空台上", () => {
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const gate = read("src/app/gamesaga/page.tsx");

  it("门厅带 fresh 标记，页面据此自动开场", () => {
    expect(gate).toContain("?fresh=1");
    expect(page).toContain("autoStartedRef");
    expect(page).toContain('get("fresh")');
  });

  it("开场后把参数抹掉（刷新不重复花一次模型调用）", () => {
    expect(page).toContain('url.searchParams.delete("fresh")');
  });
});

describe("⑤ 游戏设定页：先立世界，再开局", () => {
  const gate = read("src/app/gamesaga/page.tsx");
  const setup = read("src/app/gamesaga/setup/page.tsx");

  it("门厅的开局入口就是设定页，没有一句话的旁门", () => {
    expect(gate).toContain('href="/gamesaga/setup"');
    expect(gate).toContain("开始设定世界");
    expect(gate).not.toContain("赶时间？一句话直接开局");
    expect(gate).not.toContain("world-sentence");
    expect(gate).not.toContain("startWorld");
  });

  it("设定页是另一套皮肤，但借用了聊天＋卡片的机器", () => {
    // 2026-12-02 同上：固定 paper 皮
    expect(setup).toContain('data-game-theme="paper"');
    expect(setup).toContain("<ChatPanel");
    expect(setup).toContain("<StepProgress");
    expect(setup).toContain("WORLD_SETUP_LABELS");
  });

  it("事例故事和门槛不是一句空话", () => {
    expect(setup).toContain("setupReadiness");
    expect(setup).toContain("事例故事");
    expect(setup).toContain("buildSagaPayload");
    expect(setup).toContain("?fresh=1");
  });
});

describe("⑥ 聊天可读、每步有说明、收下的设定可改可撤", () => {
  const setup = read("src/app/gamesaga/setup/page.tsx");
  const panel = read("src/components/explore/ChatPanel.tsx");

  it("paper 皮肤下用户气泡文字反白（真机截图：深绿底深黑字读不出来）", () => {
    // 不能只靠 CSS 变量：构建工具会把「只在 JSX 内联样式里引用」的自定义令牌优化掉，
    // 真机实测 computed color 仍是 #211E19。必须由游戏页显式传入字色。
    expect(setup).toContain('userBubbleColor="#F6EFE1"');
    expect(panel).toContain("userBubbleColor ??");
  });

  it("每步在聊天上方显示为什么聊与对故事的帮助", () => {
    expect(setup).toContain("WORLD_SETUP_PURPOSES[currentStep].why");
    expect(setup).toContain("WORLD_SETUP_PURPOSES[currentStep].helps");
    expect(setup).toContain("为什么聊");
    expect(setup).toContain("对后面的故事");
  });

  it("模型也收到目的，不只是玩家看到", () => {
    expect(setup).toContain("可讨论方向：${purpose.why}");
  });

  it("已收的设定可以改、让 AI 打磨、去掉", () => {
    expect(setup).toContain("startEdit(a)");
    expect(setup).toContain("startPolish(a)");
    expect(setup).toContain("removeItem(a.id)");
  });
});

describe("⑦ 广域聊与大纲导入导出流程", () => {
  const setup = read("src/app/gamesaga/setup/page.tsx");

  it("流程可选：分步设定 / 广域自由 / 大纲导入", () => {
    expect(setup).toContain("分步设定");
    expect(setup).toContain("广域自由聊");
    expect(setup).toContain("大纲导入解析");
    expect(setup).toContain('value="free"');
  });

  it("导出与导入都存在，且能接着同一份世界聊", () => {
    expect(setup).toContain("exportSetup");
    expect(setup).toContain("importSetup");
    expect(setup).toContain('accept=".json,application/json"');
  });

  it("多意图不会丢：剩下的摆成继续聊的 chips", () => {
    expect(setup).toContain("multiIntents");
    expect(setup).toContain("接着聊 ·");
    expect(setup).toContain("continueIntent");
  });

  it("开局设定清单可见（游戏口径，不再写“写小说”）", () => {
    expect(setup).toContain("开局设定清单");
  });
});

describe("⑧ 否掉上一批要有新卡、张数少而准、听用户", () => {
  const route = read("src/app/api/explore/chat/route.ts");
  const prompt = read("src/core/explore/prompt.ts");
  const setup = read("src/app/gamesaga/setup/page.tsx");

  it("否掉上一批仍每轮出卡，信息不足时给方向卡", () => {
    expect(route).not.toContain("他否掉了你的方案");
    expect(prompt).toContain("默认 1-3 张，每张真正不同");
    expect(prompt).toContain("每一轮回复都必须带 1 张以上标准卡");
  });

  it("卡仍在正文判断前，闭卡实时推送保留", () => {
    expect(prompt).toContain("顺序：先出卡");
    expect(route).toContain('send("card"');
  });

  it("侧重不同、听用户、正文短仍在提示词中", () => {
    expect(prompt).toContain("默认 1-3 张，每张真正不同");
    expect(prompt).toContain("不否定他的创作方向");
    expect(prompt).toContain("正文最多 2 句、合计不超过 60 字");
  });

  it("上一批卡回传模型，并标明收下/没接（没收下就不硬推）", () => {
    expect(setup).toContain("你上一轮给的卡——按「收下/没接」分开看");
    expect(setup).toContain("prevCards");
    expect(setup).toContain("不要重复标题、思路或换皮再推");
  });

  it("换一批指令保留全新、不同侧重、别黑深长、正文短，但不强制三张", () => {
    expect(setup).toContain("给 3 张全新的卡");
    expect(setup).toContain("用户点名几张就给几张");
    expect(setup).toContain("每张侧重点真的不同");
    expect(setup).toContain("不要为了显得深刻");
    expect(setup).toContain("正文最多两句");
  });

  it("路由不再强行跳步骤条——用户聊别的就拐一拐", () => {
    expect(setup).toContain("不再强行跳步骤条");
    expect(setup).toContain("只有用户主动点了步骤条/chip");
  });
});

describe("⑨ AI 打磨＝提示词侧重点 + 带上下文 + 收下替换原条", () => {
  const setup = read("src/app/gamesaga/setup/page.tsx");
  const types = read("src/core/explore/types.ts");

  it("打磨卡片带替换标记，收下时替换原条而不是新增", () => {
    expect(types).toContain("polishOf?: string");
    expect(setup).toContain("card.polishOf");
    expect(setup).toContain("a.id === card.polishOf ? { ...item, id: a.id } : a");
  });

  it("侧重点是提示词：输入框 + 常用 chips + 回车即发", () => {
    expect(setup).toContain("打磨侧重点（写给 AI 的提示词");
    expect(setup).toContain("POLISH_HINTS");
    expect(setup).toContain("confirmPolish(a)");
    expect(setup).toContain("开始打磨");
  });

  it("提示词明确让模型自己咬合上下文，不要求用户复述", () => {
    expect(setup).toContain("自己咬合上下文，不要问我");
    expect(setup).toContain("打磨任务 · 短平快");
  });

  it("打磨是就地替换，不跳步骤；同批其余卡不再带替换标记", () => {
    expect(setup).toContain("打磨是就地替换，不该顺手跳到下一步");
    expect(setup).toContain("c.polishOf === card.polishOf ? { ...c, polishOf: undefined } : c");
  });
});

describe("⑩ 打磨兜底：模型把设定写在正文却漏给卡", () => {
  const setup = read("src/app/gamesaga/setup/page.tsx");

  it("打磨模式正文有料却 0 卡时，从正文造一张可收下的卡（真机踩过）", () => {
    expect(setup).toContain("打磨兜底：模型有时把新设定写在正文里却忘了给卡");
    expect(setup).toContain("fresh.length === 0 && replyText.length >= 30");
    expect(setup).toContain("打磨版 ·");
  });

  it("全文用 fullReply 累积，不依赖尚未 flush 的 pending", () => {
    expect(setup).toContain("let fullReply = \"\"");
    expect(setup).toContain("fullReply += t");
  });
});

/**
 * ⑪ 小说章节的「玩着写」（2026-11-27）。
 *
 * 用户的判断：小说章节里那套独立游戏页**本身不重要**，重要的是——
 * 「第一章正常写，第二章可以选进游戏模式，退出自动收尾成这一章的正文」，
 * 而且**纸本朱墨不能丢**。此前该页默认 night（紫罗兰），从工作台点进来是另一套观感。
 */
describe("⑪ 章节的玩着写：默认纸本、有牌可点、退出自动收尾", () => {
  const hook = read("src/components/game/page/useGamePage.ts");
  const page = read("src/app/workspace/[projectId]/game/[nodeId]/page.tsx");
  const center = read("src/components/workspace/CenterPanel.tsx");
  const end = read("src/app/api/game/end/route.ts");

  it("游戏固定纸本浅色，旧的 night/twilight/day 选择不再生效", () => {
    expect(hook).toContain('type GameTheme = "paper"');
    expect(hook).toContain('useState<GameTheme>("paper")');
    expect(hook).toContain('localStorage.setItem("nf-game-theme-v2", "paper")');
    // 掉落粒子的默认色也是朱，不是紫
    expect(hook).toContain('paper: "155,58,44"');
    expect(hook).toContain('GLOW[gameTheme] ?? "155,58,44"');
  });

  it("右上角只显示纸本浅色状态，不再提供深色皮肤切换", () => {
    expect(page).toContain("纸本浅色");
    expect(page).not.toContain('label: "黑夜"');
    expect(page).not.toContain('label: "苍青"');
  });

  it("有六张牌可点（空输入框不是自由的全部），且数据源可靠", () => {
    expect(page).toContain("buildIntentDeck");
    expect(page).toContain("const intentCards = useMemo");
    // 真机踩过：第 1 轮 entities 为空 → 只剩两张兜底牌。项目角色卡补上。
    expect(page).toContain('ents.filter((e) => e.type === "location")');
    expect(page).toContain('ents.filter((e) => e.type === "character")');
    expect(page).toContain("cardPeople");
    expect(page).toContain("handleAction(c.actionType, c.actionText, undefined, c.target, c.targetItem)");
    // 反向：世界书标题常是大类名，拼出「去九域三十六州地理」是假牌
    expect(page).not.toContain("lorePlaces");
  });

  it("入口叫「玩着写」，并写清退出会自动收尾", () => {
    expect(center).toContain("玩着写");
    expect(center).toContain("退出时自动收尾成正文");
    expect(center).not.toContain("> 游戏模式\n");
  });

  it("收尾链路还在：end 接口把游戏过程导出成章节正文", () => {
    expect(end).toContain("endGameAndExport");
    expect(end).toContain("finalContent");
    expect(end).toContain("originalContent");
  });

  it("三处入口都指向本章的玩着写，不再被丢进游戏本门厅", () => {
    // 这条是"又变回以前的样子"的真根因：F6 把入口整体改成了 /gamesaga，
    // 作者点哪一章都落到"重新设一个世界"，本章上下文与正文全不在。
    const ws = read("src/app/workspace/[projectId]/page.tsx");
    const right = read("src/components/workspace/RightPanel.tsx");
    const jsx = "/workspace/${project.id}/game/${selectedNode.id}";
    expect(ws).toContain(jsx);          // CenterPanel 的 onOpenGame
    expect(ws).toContain("if (selectedNode?.id) {");  // 顶栏常驻入口
    expect(right).toContain(jsx);       // 右栏工具箱快捷入口
    // 没选章节才退到游戏本门厅（另开一局），两件事不许混
    expect(ws).toContain("router.push(`/gamesaga?projectId=");
    expect(right).toContain("router.push(`/gamesaga?projectId=");
  });

  it("纸面不许再浮出白玻璃卡（真机截图：纸中间一块白、还带深色投影）", () => {
    const css = read("src/app/globals.css");
    // 旧玻璃类在 paper 作用域被收成"比纸略暖的底 + 一道细线 + 零阴影"
    expect(css).toMatch(/\[data-game-theme="paper"\] \.surface-floating,/);
    expect(css).toMatch(/\[data-game-theme="paper"\] \.glass-surface,/);
    const seg = css.slice(css.indexOf('[data-game-theme="paper"] .surface-floating,'));
    const block = seg.slice(0, seg.indexOf("}"));
    expect(block).toContain("background: #F6EFE1");
    expect(block).toContain("box-shadow: none !important");
  });

  /**
   * 纸本的"光"这套语言要删干净（2026-11-27）。
   * 光晕、跟随光斑、hover 浮起，都是玻璃/霓虹的表达；纸不发光，也不会离开桌面。
   */
  it("纸本删掉发光语言：光晕清零、跟随光斑关闭、hover 不浮起", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\[data-game-theme="paper"\] \.nv-glow,/);
    // 换行符不参与断言：globals.css 用 CRLF，写死 \n 的断言会在一次格式化后无故变红
    expect(css).toMatch(/\[data-game-theme="paper"\] \.pointer-blob \{\s*display: none !important;/);
    // 主行动按钮在纸面上是朱底纸字
    expect(css).toMatch(/\[data-game-theme="paper"\] \.btn-creative \{[\s\S]{0,200}background: var\(--zm-zhu/);
    // 正文用宋体 17px/1.98
    expect(css).toContain('[data-game-theme="paper"] .gc-body {');
    expect(css).toContain("font-size: 17px");
  });

  it("画图中心也声明纸本作用域，深色全局的占位符/禁用色不会穿透", () => {
    const images = read("src/app/gamesaga/[sagaId]/images/page.tsx");
    expect(images).toContain('data-game-theme="paper"');
  });

  it("写作纸跟随当前主题，不再用一套内联浅色变量把深灰字放到深底上", () => {
    expect(center).toContain('className="paper-sheet relative');
    expect(center).not.toContain('"--nv-prose": "#2E3038"');
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\.paper-sheet \{\s*background-color: var\(--nv-abyss\)/);
    expect(css).toContain("html.theme-dusk .paper-sheet");
    expect(css).toContain("html.theme-inkgold .paper-sheet");
  });

  it("探讨页直接跟随五档全局主题，浅色主题不再被强制套夜肤", () => {
    const explore = read("src/app/explore/page.tsx");
    expect(explore).not.toContain("nightSkin");
    expect(explore).not.toContain("explore-night");
  });

  it("主色实底与禁用控件使用独立可读令牌，不再复用页面正文色", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("--nv-on-primary:");
    expect(css).toContain("--nv-disabled-text:");
    expect(css).toContain("html.theme-dusk .bg-\\[var\\(--nv-primary\\)\\]");
    expect(css).toContain("[data-game-theme=\"paper\"] button:disabled");
  });

  it("纸本的粒子只当墨尘：数量、半径、透明度一起收，且不吸附鼠标", () => {
    const p = read("src/components/game/GameParticles.tsx");
    expect(p).toContain('const isPaper = theme === "paper"');
    expect(p).toContain('isPaper ? (denoiseRef.current ? 6 : 10)');
    expect(p).toContain("r: isPaper ? Math.random() * 0.6 + 0.3");
    expect(p).toContain("const maxAlpha = isPaper ? 0.16");
    // hover 聚拢是"磁场"语言，纸面不学
    expect(p).toContain("if (mouse.active && !isPaper) {");
  });

  /**
   * 真机跑出来的三个问题（2026-11-27 自测）：
   *   ① 正文区上方出现了「=== 新实体 === / NE| 苏问渠 | character | …」——后台标记画到前台；
   *   ② 开局第一屏滚到整段结尾，正文一句没看见；
   *   ③ 刷新回「未开局」，再点开写等于重开，进度全丢。
   */
  it("后台标记不上前台：GameCanvas 不再画 NE| / === 新实体 === / 物品变动", () => {
    const canvas = read("src/components/game/GameCanvas.tsx");
    // 检查渲染特征而不是文字——注释里会提到这些标记名（解释为什么删），不该误判
    expect(canvas).not.toContain("font-mono shrink-0");
    expect(canvas).not.toContain("新实体展示");
    expect(canvas).not.toContain("newEntityFlash");
    expect(canvas).not.toContain("border-[var(--nv-success)]/20");
    // 只留叙事流
    expect(canvas).toContain("只展示叙事流");
  });

  it("滚动：新轮落定回到本轮开头，只有流式跟字才贴底", () => {
    const canvas = read("src/components/game/GameCanvas.tsx");
    expect(canvas).toContain("lastTurnRef.current?.scrollIntoView({ behavior: \"smooth\", block: \"start\" })");
    expect(canvas).toContain("if (isStreaming) bottomRef.current?.scrollIntoView");
    // 旧的"每次都滚到底"必须消失
    expect(canvas).not.toContain("}, [lastNarrative, turns.length]);\n\n  return (");
  });

  it("六张牌不跟快捷动作重复，「找」不再挂「险」", () => {
    const page2 = read("src/app/workspace/[projectId]/game/[nodeId]/page.tsx");
    expect(page2).toContain('c.id !== "self:look" && c.id !== "self:rest"');
    const deck = read("src/core/game/intent-deck.ts");
    // elsewhere 的牌不标 risk（risk: true 只在真正有代价的牌上）
    const seg = deck.slice(deck.indexOf("认识但不在场的人"), deck.indexOf("事：手头没了的线索"));
    expect(seg).not.toContain("risk: true");
  });

  it("刷新能接回上一局：state 接口按 nodeId 查 active 局，initGame 会恢复", () => {
    const route = read("src/app/api/game/state/route.ts");
    expect(route).toContain("const nodeId = searchParams.get(\"nodeId\")");
    expect(route).toContain("status: \"active\"");
    expect(route).toContain("sessionId,");
    const hook2 = read("src/components/game/page/useGamePage.ts");
    expect(hook2).toContain("const resumeRes = await fetch(");
    expect(hook2).toContain("`/api/game/state?nodeId=");
    expect(hook2).toContain("(s.currentRound || 0) > 0");
  });

  /**
   * 自动推进（2026-11-27 用户报「无效」）。
   *
   * 旧实现在 handleAction 成功结束处才排下一轮 setTimeout——所以刚进页面点它
   * 什么都不发生，必须自己先手动走一步，循环才会启动，看着就像坏了。
   * 现在由 status 驱动：`autoAdvance && status === "playing"` 就排一拍，开启即起步。
   */
  it("自动推进是状态驱动：开启即起步，不靠「先手动走一步」", () => {
    const hook2 = read("src/components/game/page/useGamePage.ts");
    expect(hook2).toContain("自动推进循环（2026-11-27 改成状态驱动）");
    expect(hook2).toContain('actionRef.current("custom", "自动推进剧情")');
    // 用 actionRef 取最新的 handleAction，否则它每轮重建会让定时器被无限重排
    expect(hook2).toContain("const actionRef = useRef(handleAction);");
    // 旧注释里的"本轮结束后延迟触发"必须不再作为唯一驱动
    expect(hook2).not.toContain("自动推进：开启时，本轮结束后延迟触发下一轮");
  });

  it("未开局不显示「第?轮」，也不挂在「游戏模式」这个名字下", () => {
    expect(page).not.toContain('第{state.currentRound || "?"}轮');
    expect(page).toContain('state.currentRound > 0 ? `第${state.currentRound}轮` : "未开局"');
    expect(page).toContain("玩着写 — ");
    // 2026-11-27：「可以开写了」换成「出发前」——点进来先交代这一章接的是什么，
    // 再让玩家写一句开场意图，而不是一个只有「开写」的空壳卡片。
    expect(page).toContain("出发前");
    expect(page).toContain("你想怎么开场");
    expect(page).toContain("这一章");
  });
});
