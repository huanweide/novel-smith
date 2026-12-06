/**
 * 小说面板平移 · 接线（2026-11-29）
 *
 * 用户原话：「把小说模式的都平移过来就好了，改一点游戏模式的风格＋游戏模式目前的适配即可，
 * 其他都平移过来——功能性、风格、体系架构、端到端，前端可以不一样，后端学习」。
 *
 * 钉的是**搬过来没有**，不是"有没有这个功能"：
 *   · 世界卡：15 板块侧栏 + 板块内搜索 + 列表/网格 + 就地编辑 + 新建字段模板；
 *   · 角色卡：名录能搜、能筛、按势力分组、行里带身份，两处共用同一个建人函数；
 *   · 后端跟上：新建世界卡能带触发词（小说 POST /api/lorebook 就是标题 + keys 一起给）。
 *
 * 为什么要结构测试：这套东西全靠"界面看着有"很容易漏——上一次「会带哪几条」
 * 就是面板写了、引擎没给，功能像存在其实全空。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_WORLD_CATEGORIES } from "@/lib/world-category-classifier";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("世界卡工作台（平移 WorldPanel）", () => {
  const wb = read("src/components/game/saga/WorldWorkbench.tsx");
  const mods = read("src/components/game/saga/world-modules.ts");
  const page = read("src/app/gamesaga/[sagaId]/page.tsx");
  const css = read("src/app/globals.css");
  const api = read("src/app/api/game/saga/[sagaId]/narrative/route.ts");

  it("开在整页模态里，书脊「世」直接给入口", () => {
    expect(wb).toContain('panelClassName="nv-wb nv-wbw w-full max-w-[min(1760px,96vw)] h-[92vh] flex flex-col overflow-hidden"');
    expect(page).toContain("<WorldWorkbench");
    expect(page).toContain("setWorldOpen(true)");
    expect(page).toContain('title="世 · 世界设定 / 世界卡工作台"');
    // 目录「目」只放章目，不再重复内嵌世界摘要或整块世界面板。
    expect(page).not.toContain("<WorldSummary");
    expect(page).not.toContain("<NarrativeLorePanel");
  });

  it("三栏：板块 212 / 卡片 / 编辑 344（2026-12-01 大台面字号上调，栏宽随行高放宽）", () => {
    expect(wb).toContain('className="nv-wbw-rail"');
    expect(wb).toContain('className="nv-wbw-mid"');
    expect(wb).toContain('className="nv-wbw-detail"');
    expect(css).toContain(".nv-wbw-rail {");
    expect(css).toContain("flex: 0 0 212px");
    expect(css).toContain("flex: 0 0 344px");
  });

  it("15 个板块一个不少（增删分类时这条会红）", () => {
    for (const cat of ALL_WORLD_CATEGORIES) {
      expect(mods).toContain(`key: "${cat}"`);
    }
    // 板块名只认 core 的正本，不许在这里再抄一份
    expect(mods).toContain("WORLD_MODULE_LABELS");
    expect(mods).not.toContain('label: "地理地图"');
  });

  it("每个板块都有新建字段模板（不是空 textarea）", () => {
    expect(mods).toContain("export interface WorldFieldDef");
    expect(mods).toContain("fields: [");
    expect(mods).toContain("export function buildCardContent");
    expect(mods).toContain("【${f.label}】${v}");
  });

  it("板块内搜索 + 列表/网格两种看法（小说侧两样都搬）", () => {
    expect(wb).toContain("nv-wbw-view");
    expect(wb).toContain('view === "grid"');
    expect(wb).toContain("c.title.includes(needle)");
    expect(wb).toContain("(c.keys || []).some((k) => k.includes(needle))");
  });

  it("就地编辑走同一本账本，不另开一套写库", () => {
    expect(wb).toContain('action: "patchCard"');
    expect(wb).toContain('action: "addCard"');
    expect(wb).toContain('action: "approveCard"');
    expect(wb).toContain('action: "deleteCard"');
    expect(wb).toContain('action: "importMaterials"');
    expect(wb).toContain("useLedger");
  });

  it("正文上限写在界面上，不让引擎悄悄截断", () => {
    // 2026-11-29：上限 500 → 1200（势力要写七段，500 字写不下）。界面必须跟着改，
    // 否则贴了 800 字保存后只剩 500，那是丢数据不是省 token。
    expect(wb).toContain("maxLength={1200}");
    expect(wb).toContain("{draft.content.length}/1200");
  });

  it("新建世界卡能带触发词（小说侧标题 + keys 一起给）", () => {
    expect(wb).toContain("keys: [title, ...alias]");
    expect(wb).toContain("别名 / 触发词");
    expect(api).toContain("const newKeys = Array.isArray(body.keys)");
    expect(api).toContain("patchCard(r.cards, r.added.id, { keys: newKeys })");
  });

  it("删掉了召回预览：它常驻时列表永远只剩半屏", () => {
    // 「会带哪几条」是写本子的人查配置用的，玩家一辈子点一次——删掉，并把宽度还给列表
    expect(wb).not.toContain("pickSagaLore");
    // 注释里保留"为什么删"可以，代码里不许再有这套 UI
    expect(wb).not.toContain("placeholder=\"比如：我去北门城楼找守将\"");
    expect(wb).not.toContain("const [probe");
    // 右栏只在选中条目时出现；没选时列表占满整行
    expect(wb).toContain("{current && draft && (");
    expect(css).not.toContain(".nv-wbw-probe {");
  });

  it("按钮有按下态（与故事线工作台同一套转场）", () => {
    expect(css).toContain(".nv-wbw-new:active { transform: scale(0.97); }");
    expect(css).toContain(".nv-wbw-acts button:active:not(:disabled) { transform: scale(0.97); }");
    expect(css).toContain(".nv-wbw-card:hover");
  });

  it("窄屏不许三栏挤成一团", () => {
    expect(css).toContain("@media (max-width: 900px)");
    expect(css).toContain(".nv-wbw-body { flex-direction: column; }");
  });

  it("世界卡入口独立于目录，正文点名字仍带着板块和卡片进去", () => {
    // 带板块进去要真的落在那栏，不是每次从地理开始。
    expect(wb).toContain("if (open && initialModule) setModule(initialModule);");
    expect(page).toContain("initialModule={worldFocus}");
    expect(page).toContain("initialTitle={worldFocusName}");
    expect(page).toContain("setWorldFocus(target.category)");
    // 书脊直达时清空旧焦点，避免上一次从正文点进来的名字被再次打开。
    expect(page).toContain("setWorldFocus(null)");
    expect(page).toContain("setWorldFocusName(null)");
  });
});

describe("角色卡名录（平移 CharacterList）", () => {
  const panel = read("src/components/game/saga/CharacterSheetPanel.tsx");

  it("能搜：名字 / 身份 / 势力 / 位置都进匹配", () => {
    expect(panel).toContain("搜名字 / 身份 / 势力 / 位置");
    for (const f of ["sh?.role", "sh?.faction", "sh?.status?.location"]) {
      expect(panel).toContain(f);
    }
  });

  it("能筛：名册精简后不再摆筛选胶囊，搜索一栏够用", () => {
    expect(panel).not.toContain('["busy", "手上有事"]');
    expect(panel).toContain("搜名字 / 身份 / 势力 / 位置");
  });

  it("按势力分组已删：平铺名录，选中项用朱线标出", () => {
    expect(panel).not.toContain("nameGroups");
    expect(panel).not.toContain("setFolded");
    expect(panel).toContain("border-[var(--nv-creative)]");
  });

  it("行里带身份与境界", () => {
    expect(panel).toContain("const sub = [sh?.role || inlineTitle?.trim(), sh?.realm].filter(Boolean).join");
    expect(panel).toContain("{sub && (");
  });

  it("建人只有一份实现：空态和名录底部共用", () => {
    expect(panel).toContain("const createPerson = async (newName: string, prompt: string");
    expect(panel).toContain("createPerson(newName, prompt || \"\", { protagonist: true })");
    expect(panel).toContain("+ 新建");
    // 老写法（在 JSX 里内联整套 fetch）不许回潮
    expect(panel).not.toContain('body: JSON.stringify({ name: newName, patch: { role: "主角" } })');
  });

  it("第一张卡才是主角，后来新建的不抢主角位", () => {
    expect(panel).toContain('opts?.protagonist ? { role: "主角" } : {}');
  });

  it("面板里每个按钮按下都缩一档（小说侧同一套手感）", () => {
    const css = read("src/app/globals.css");
    expect(panel).toContain('"nv-sheet flex h-[88vh]');
    expect(css).toContain(".nv-sheet button:active:not(:disabled) { transform: scale(0.97); }");
  });

});

describe("导入回执只有一份说法", () => {
  it("describeImport 提到模块级，两个界面共用", () => {
    const panels = read("src/components/game/saga/NarrativePanels.tsx");
    const wb = read("src/components/game/saga/WorldWorkbench.tsx");
    expect(panels).toContain("export function describeImport(");
    expect(wb).toContain("describeImport");
    // 两处各写一份文案会漂成「补全 2 条 / 更新 2 条」
    expect(wb).not.toContain("看了 ${scanned} 条素材");
  });
});
