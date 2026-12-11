import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inheritCrossChapterMemory, parseExtensions, serializeExtensions } from "./session-extensions";

/**
 * 接线守卫（2026-12-11）——「攻防文风」不是只写了几个纯函数就算完。
 *
 * 项目里最贵的故障是**静默失效**：界面有入口、后端没有插口，谁都不报错。
 * 这次的四条验收里，第 4 条就是「确保指令一定能够执行，并且具备监测效果」，
 * 所以必须钉住「谁把文风拼进了哪条链路」，而不只测 buildStyleBlocks 本身。
 */

const ROOT = join(process.cwd(), "src");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("gameStyle 落库三处：解析 / 序列化 / 跨章搬运", () => {
  it("parse → serialize 往返不丢", () => {
    const ext = parseExtensions(JSON.stringify({ gameStyle: { attack: "招式写实", defense: "写承受" } }));
    expect(ext.gameStyle).toEqual({ attack: "招式写实", defense: "写承受" });
    const s = serializeExtensions(ext);
    expect(s.gameStyle).toEqual({ attack: "招式写实", defense: "写承受" });
  });

  it("跨章搬运：换章之后「打斗怎么写」不该被重置", () => {
    const carried = inheritCrossChapterMemory(parseExtensions(JSON.stringify({ gameStyle: { attack: "写实" } })));
    expect(carried.gameStyle).toEqual({ attack: "写实" });
  });

  it("空配置不落库（不占注入预算，也不在库里留空壳）", () => {
    const ext = parseExtensions(JSON.stringify({ gameStyle: {} }));
    expect(ext.gameStyle).toBeUndefined();
    expect(serializeExtensions(ext).gameStyle).toBeUndefined();
  });

  it("脏字段被白名单挡掉（表外通道不许进库）", () => {
    const ext = parseExtensions(JSON.stringify({ gameStyle: { attack: "猛", 攻击: "脏的", system: "越权" } }));
    expect(ext.gameStyle).toEqual({ attack: "猛" });
  });
});

describe("正文链路：文风真的拼进本轮 user 消息，并回报 applied", () => {
  const src = read("core/game/game-engine.ts");

  it("按行动类型挑通道（战斗攻防同时带）", () => {
    expect(src).toMatch(/channelsForAction\(input\.actionType/);
  });

  it("拼在 userPrompt 末尾——不在 system 尾随段（长 system 尾巴会被忽略）", () => {
    expect(src).toMatch(/styleBlock\.text \? `\\n\\n\$\{styleBlock\.text\}`/);
  });

  it("开场也注入正文叙事笔法", () => {
    expect(src).toMatch(/openingStyleText/);
    expect(src).toMatch(/buildStyleBlocks\(normalizeGameStyle\(openingCarriedExt\?\.gameStyle\)/);
  });

  it("回报的是 applied（真拼进去的），不是配置", () => {
    expect(src).toMatch(/type: "style",\s*channels: styleBlock\.applied/);
  });

  it("叙事文风：读 Project.llmConfig（与小说模式同一份），不另存一套", () => {
    expect(src).toMatch(/injectNarrativeStyle\(/);
    expect(src).toMatch(/narrativeStyleFromConfig\(\(proj\?\.llmConfig \|\| \{\}\) as Record<string, unknown>\)/);
    expect(src).toMatch(/select: \{ llmConfig: true \}/);
  });

  it("同时也读 StyleCard——量化规格在卡里，只读 llmConfig 就只剩一段散文", () => {
    expect(src).toMatch(/prisma\.styleCard\s*\.findFirst\(\{ where: \{ projectId: styleRow\.projectId \}/);
    expect(src).toMatch(/card: \(card \|\| null\) as never/);
  });

  it("叙事文风落在两条消息上：system 与本轮 action 都可能被改", () => {
    expect(src).toMatch(/finalSystemPrompt = injected\.system/);
    expect(src).toMatch(/narrativeAction = injected\.action/);
  });

  it("监测回报里带层级与块数（0 块＝没设，界面据此不显示角标）", () => {
    expect(src).toMatch(/narrativeLayer: narrativeInfo\?\.layer/);
    expect(src).toMatch(/narrativeBlocks: narrativeInfo\?\.blocks/);
  });
});

describe("战斗链路：独立 system 不读 voicePrompt，所以必须单独接文风", () => {
  const src = read("app/api/game/battle/route.ts");

  it("两处推演（停手 / 正轮）都走同一个文风入口", () => {
    const hits = src.match(/withBattleStyle\(prompt, await battleStyleBlock\(battle\.sessionId\)\)/g) || [];
    expect(hits.length).toBe(2);
  });

  it("读的是本场绑定会话的 gameStyle，读不到就不注入", () => {
    expect(src).toMatch(/findUnique\(\{ where: \{ id: sessionId \}, select: \{ extensions: true \} \}\)/);
    expect(src).toMatch(/buildStyleBlocks\(cfg, \["attack", "defense"\]\)/);
    expect(src).toMatch(/if \(!sessionId\) return "";/);
  });

  it("文风钉在 user 消息末尾（withBattleStyle 的注释与实现一致）", () => {
    expect(src).toMatch(/function withBattleStyle[\s\S]{0,200}return style \? `\$\{prompt\}\\n\\n\$\{style\}` : prompt;/);
  });
});

describe("前端面板：预览与生产同源，保存走同一个 op", () => {
  const src = read("components/game/saga/GameStylePanel.tsx");

  it("叙事文风预览调 injectNarrativeStyle（与生产同一函数，含文风卡与自定义条目）", () => {
    expect(src).toMatch(/injectNarrativeStyle\(\s*\{ system: "", action: "" \}/);
    expect(src).toMatch(/\/api\/projects\/\$\{encodeURIComponent\(projectId\)\}\/stylecard/);
  });

  it("自定义提示词：JSON 与普通文本都收，各自带标题与层级", () => {
    expect(src).toMatch(/parseStylePayload\(newRaw\)/);
    expect(src).toMatch(/customStyleEntries: entries/);
    expect(src).toMatch(/setNewLayer/);
  });

  it("套用工坊必须走 apply 写文风卡——只拼笔记会丢掉十项量化规格", () => {
    expect(src).toMatch(/\/api\/presets\/\$\{encodeURIComponent\(preset\.id\)\}\/apply/);
    expect(src).toMatch(/已写入「\$\{preset\.title\}」的文风卡/);
  });

  it("叙事文风保存走 /api/projects/[id]/style —— 与小说模式同一接口", () => {
    expect(src).toMatch(/\/api\/projects\/\$\{encodeURIComponent\(projectId\)\}\/style/);
    expect(src).toMatch(/styleInjectionLayer: narrative\.styleInjectionLayer/);
  });

  it("层级四选来自 NARRATIVE_STYLE_LAYERS，不写死标签", () => {
    expect(src).toMatch(/NARRATIVE_STYLE_LAYERS\.map/);
  });

  it("工坊预设从 /api/presets?type=style 取，套用是追加不是覆盖", () => {
    expect(src).toMatch(/\/api\/presets\?type=style/);
    expect(src).toMatch(/prev\.customStyleNotes \? `\$\{prev\.customStyleNotes\}\\n\\n\$\{added\}` : added/);
  });

  it("战斗笔法预览调 buildStyleBlocks(cfg, STYLE_CHANNELS)", () => {
    expect(src).toMatch(/buildCombatBlocks\(cfg, STYLE_CHANNELS\)/);
  });

  it("战斗笔法保存走 setGameStyle", () => {
    expect(src).toMatch(/op: "setGameStyle"/);
  });

  it("撤销只回退编辑区，不擅自写库", () => {
    expect(src).toMatch(/setNarrative\(savedNarrative\)/);
    expect(src).toMatch(/setCfg\(saved\)/);
  });
});
