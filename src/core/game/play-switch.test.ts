import { describe, it, expect } from "vitest";
import {
  canSwitchViewer, deriveViewerRelations, resolveViewerSwitch, semanticBrief,
  type SwitchContext,
} from "./play-switch";

const base: SwitchContext = {
  protagonistDead: true,
  currentViewer: "沈观澜",
  currentRelations: { 陆无咎: { level: -60, reason: "杀父仇人" }, 阿蘅: { level: 30, reason: " teammate" } },
  sheets: {
    沈观澜: { name: "沈观澜", relations: [{ name: "陆无咎", relation: "仇人", level: -60 }] },
    陆无咎: {
      name: "陆无咎",
      relations: [
        { name: "沈观澜", relation: "手下败将", level: -20 },
        { name: "阿蘅", relation: "旧识", level: 10 },
      ],
    },
  },
};

describe("换人 · 死亡闸门（换视角必须先死）", () => {
  it("活着时换人被一票否决，理由说清", () => {
    const r = canSwitchViewer({ ...base, protagonistDead: false }, "陆无咎");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("死亡判定成立");
  });

  it("活着时连 resolve 也不能绕过闸门", () => {
    const r = resolveViewerSwitch({ ...base, protagonistDead: false }, "take-over", "陆无咎");
    expect(r.ok).toBe(false);
    expect(r.playAsName).toBe("沈观澜"); // 视角没变
    expect(r.mustAdvanceChapter).toBe(false);
  });

  it("死了才能换，且没有目标也拒（接受死亡走另一分支）", () => {
    expect(canSwitchViewer(base, "陆无咎").ok).toBe(true);
    expect(canSwitchViewer(base, null).ok).toBe(true); // accept-death 不需要 target
    expect(canSwitchViewer(base, "  ").ok).toBe(false);
  });
});

describe("换人 · 两分支", () => {
  it("接受死亡 → 转第三人称目送、清空扮演者、账归档、必须进下一章", () => {
    const r = resolveViewerSwitch(base, "accept-death");
    expect(r.ok).toBe(true);
    expect(r.narrativeMode).toBe("third");
    expect(r.playAsName).toBe(null);
    expect(r.relations).toEqual({});
    expect(r.mustAdvanceChapter).toBe(true);
    // 旧视角的账没丢：归档到旧主角卡
    expect(r.sheetPatches["沈观澜"].viewRelations?.["沈观澜"]).toEqual(base.currentRelations);
  });

  it("换人（扮演凶手）→ 第一人称演凶手，账从凶手档案派生", () => {
    const r = resolveViewerSwitch(base, "take-over", "陆无咎");
    expect(r.ok).toBe(true);
    expect(r.narrativeMode).toBe("first");
    expect(r.playAsName).toBe("陆无咎");
    expect(r.mustAdvanceChapter).toBe(true);
    // 新视角的账 = 陆无咎自己档案记的，不是复制沈观澜的
    expect(r.relations["沈观澜"].level).toBe(-20);
    expect(r.relations["阿蘅"].level).toBe(10);
    expect(r.relations).not.toEqual(base.currentRelations);
    // 旧账归档保留
    expect(r.sheetPatches["沈观澜"].viewRelations?.["沈观澜"]).toEqual(base.currentRelations);
  });

  it("新角色档案没记关系 → 账空着，不编造", () => {
    const ctx = { ...base, sheets: { ...base.sheets, 陆无咎: { name: "陆无咎" } } };
    const r = resolveViewerSwitch(ctx, "take-over", "陆无咎");
    expect(r.relations).toEqual({});
    expect(deriveViewerRelations(undefined)).toEqual({});
  });
});

describe("语义降级 · 不够建卡只给简介，不报错", () => {
  it("够建卡：显示本人 + 简介", () => {
    const b = semanticBrief("苏绾", { admitted: true, description: "槐阴岗坐堂大夫" });
    expect(b.title).toBe("苏绾");
    expect(b.brief).toContain("槐阴岗");
    expect(b.admitted).toBe(true);
  });

  it("不够建卡：路人 + 语义简介，明说尚未建卡", () => {
    const b = semanticBrief("店小二", { admitted: false, description: "端茶递水，眼神躲闪" });
    expect(b.title).toContain("路人");
    expect(b.brief).toContain("端茶递水");
    expect(b.brief).toContain("尚未建立角色卡");
    expect(b.admitted).toBe(false);
  });

  it("连简介都没有也不空：给一句诚实的话", () => {
    const b = semanticBrief("某人", { admitted: false, reason: "无名之辈" });
    expect(b.brief).toContain("无名之辈");
    expect(b.brief).not.toMatch(/undefined|NaN/);
  });
});
