/**
 * 小说侧角色卡头像 + 筛选栏质感（2026-11-29）
 *
 * 用户原话：
 *   「同步把小说模式的角色卡界面加入可生成头像的设置与角色卡加入头像（完全同步我们的头像后端即可）」
 *   「这个地方的 ui 太素，增添效果与按钮 ui 同步其他 ui，删除存活选择 ui」
 *
 * 钉四件事：
 *   ① 头像不是另起一套：提示词五要素 / 尺寸 / 图片校验 / 生图配置全复用游戏本那套；
 *   ② 存储判据一致：图片落盘、表里只记版本号，不进 JSON；
 *   ③ 角色卡与列表行都真的显示头像（不是画完只存在接口里）；
 *   ④ 「存活」筛选项删掉，芯片与工具条有统一悬停/按下态。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("小说角色卡头像（复用游戏本后端）", () => {
  const route = read("src/app/api/characters/[id]/avatar/route.ts");
  const core = read("src/core/game/avatar.ts");
  const refine = read("src/core/llm/portrait.ts");
  const gameRoute = read("src/app/api/game/saga/[sagaId]/characters/avatar/route.ts");

  it("提示词与校验都走 core，不在路由里重写一份", () => {
    expect(route).toContain('from "@/core/game/avatar"');
    expect(route).toContain("composePortraitPrompt");
    expect(route).toContain("parseImageUpload");
    expect(route).toContain("PORTRAIT_SIZE");
    // 精炼那次调用两条链路共用一份：路由里不许再内联一遍提示词
    expect(route).toContain('from "@/core/llm/portrait"');
    expect(gameRoute).toContain('from "@/core/llm/portrait"');
    expect(gameRoute).not.toContain("你是插画师的提示词作者");
    expect(refine).toContain("你是插画师的提示词作者");
  });

  it("存储判据：图片落盘、表里只记版本号", () => {
    expect(route).toContain('data", "avatars", `character-${characterId}`');
    expect(route).toContain("avatarVersion: next");
    const schema = read("prisma/schema.prisma");
    expect(schema).toContain("avatarVersion Int    @default(0)");
    // 目录用 id 不用人名：改名不该丢头像，也不该和历史同名角色串图
    expect(route).toContain("`character-${characterId}`");
    expect(route).not.toContain("avatarFileHash(c.name)");
  });

  it("生图配置与游戏本同一处（AppSettings），不另开一套 Key", () => {
    expect(route).toContain("settings?.imageApiKey || settings?.llmApiKey");
    expect(route).toContain("settings?.imageBaseUrl || IMAGE_DEFAULTS.baseUrl");
    expect(route).toContain("settings?.imageModel");
  });

  it("角色卡与列表行都真的显示头像", () => {
    const row = read("src/components/workspace/CharacterRow.tsx");
    const dialog = read("src/components/workspace/CharacterDialog.tsx");
    const portrait = read("src/components/workspace/CharacterPortrait.tsx");
    expect(row).toContain("<CharacterAvatar");
    expect(dialog).toContain("<CharacterPortrait");
    expect(portrait).toContain("/avatar?v=${version}");
    // 没有立绘时退回首字，不显示破图
    expect(portrait).toContain("onError={() => setBroken(true)}");
    const types = read("src/types/workspace.ts");
    expect(types).toContain("avatarVersion?: number");
  });
});

describe("角色筛选栏：删存活、加质感", () => {
  const filters = read("src/components/workspace/CharacterFilters.tsx");
  const chip = read("src/components/workspace/TagChip.tsx");
  const toolbar = read("src/components/workspace/CharacterToolbar.tsx");

  it("「存活」筛掉——它点下去等于没筛", () => {
    // 注释里可以写"为什么删"，代码里不许再有这一档
    expect(filters).not.toContain('key: "alive"');
    expect(filters).not.toContain("StatusDot");
    // 状态筛选还留着（离场要用），只是不再有"存活"这一项
    expect(filters).toContain('statusFilter !== "all"');
    // 离场留下：它是真能把名单缩小的一档
    expect(filters).toContain('key: "dead"');
  });

  it("搜索框有图标、清空与聚焦环", () => {
    expect(filters).toContain('name="search"');
    expect(filters).toContain('aria-label="清空搜索"');
    expect(filters).toContain("focus:ring-2");
  });

  it("芯片与工具条与全站同一套手感：悬停抬、按下缩", () => {
    expect(chip).toContain("active:scale-[0.96]");
    expect(chip).toContain("hover:-translate-y-[1px]");
    expect(toolbar).toContain("active:scale-[0.97]");
    expect(toolbar).toContain("hover:-translate-y-[1px]");
    // 工具条收进一块面板：原来两颗按钮浮在空白里，看起来像没做完
    expect(toolbar).toContain("rounded-xl border border-[var(--nv-border-1)]");
  });
});
