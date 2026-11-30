/**
 * 故事线 · 自动分线 / 暗线 / 起线草稿（2026-11-29）
 *
 * 这一批的判据来自用户原话：
 *   「故事线不是真正主线支线，支持自定义与自我生成线」
 *   「支线不一定与主角有关……可能是暗线，只会默默出结果，可能主角一直不知道」
 */
import { describe, expect, it } from "vitest";
import {
  adoptMilestones,
  AUTO_MAIN_ID,
  createLine,
  ensureAutoMain,
  lineAnchors,
  noteNpcChapter,
  pickLineFor,
} from "./storyline";
import { normalizeStoryline } from "./ledger";
import { parseLineDrafts, buildLineDraftPrompt } from "./draft";
import type { SagaStoryline } from "./types";

function seedLines(): SagaStoryline[] {
  const auto = ensureAutoMain([], 1).storylines;
  const r = createLine(auto, { title: "盐铁改制", type: "side", description: "朝中在争盐铁归谁管" }, 1);
  return r.storylines;
}

describe("自动分线（零模型）", () => {
  it("新本上开第一条线：自动补一条主线，不留孤儿旁线", () => {
    const r = createLine([], { title: "盐铁改制", type: "side" }, 1);
    expect(r.storylines.some((s) => s.id === AUTO_MAIN_ID)).toBe(true);
    expect(r.storylines.find((s) => s.title === "盐铁改制")!.parentId).toBe(AUTO_MAIN_ID);
  });

  it("事件里出现线的锚词 → 挂到那条线，不进自动主线", () => {
    const lines = seedLines();
    const r = adoptMilestones(lines, 2, [{ title: "盐铁使换了人", tag: "因果", content: "盐铁改制又推进一步" }]);
    const salt = r.storylines.find((s) => s.title === "盐铁改制")!;
    const auto = r.storylines.find((s) => s.id === AUTO_MAIN_ID)!;
    expect(salt.events.some((e) => e.title === "盐铁使换了人")).toBe(true);
    expect(auto.events.some((e) => e.title === "盐铁使换了人")).toBe(false);
  });

  it("一条都不沾 → 挂自动主线（不硬塞进别人的线）", () => {
    const lines = seedLines();
    const r = adoptMilestones(lines, 2, [{ title: "在城南吃了一碗面", tag: "因果" }]);
    const auto = r.storylines.find((s) => s.id === AUTO_MAIN_ID)!;
    expect(auto.events.some((e) => e.title === "在城南吃了一碗面")).toBe(true);
  });

  it("两字标题命中即挂：开一条「北门」，北门的事就归它", () => {
    const auto = ensureAutoMain([], 1).storylines;
    const r = createLine(auto, { title: "北门", type: "side" }, 1).storylines;
    const picked = pickLineFor(r, 1, "他往北门走去，顺口提了一句天气");
    expect(picked.line.title).toBe("北门");
  });

  it("事件只出现首二字也能挂上（不必写全标题）", () => {
    const lines = seedLines();
    const picked = pickLineFor(lines, 2, "盐铁使换了人");
    expect(picked.line.title).toBe("盐铁改制");
  });

  it("停用词不把事件拽走：说「自己」「眼前」不该命中这条线", () => {
    const auto = ensureAutoMain([], 1).storylines;
    const r = createLine(auto, { title: "自己的事", type: "side" }, 1).storylines;
    const picked = pickLineFor(r, 1, "我自己想了半天，眼前一片雾");
    expect(picked.line.id).toBe(AUTO_MAIN_ID);
  });

  it("lineAnchors：完整标题 + 二字词，去掉标点", () => {
    expect(lineAnchors("盐铁改制")).toContain("盐铁改制");
    expect(lineAnchors("盐铁改制")).toContain("盐铁");
    expect(lineAnchors("东宫·易储")).toContain("东宫易储");
    expect(lineAnchors("一")).toEqual([]);
  });
});

describe("暗线（他自己那条路）", () => {
  it("第一次写他的章 → 建一条 hidden/npc 线，事件挂上", () => {
    const lines = ensureAutoMain([], 1).storylines;
    const r = noteNpcChapter(lines, { name: "陆沉舟", title: "夜访北门", text: "他一个人上了城楼。", round: 3 }, 3);
    expect(r.added).toBe(true);
    const line = r.storylines.find((s) => s.id === "sl_npc_陆沉舟")!;
    expect(line.visibility).toBe("hidden");
    expect(line.origin).toBe("npc");
    expect(line.parentId).toBe(AUTO_MAIN_ID);
    expect(line.events).toHaveLength(1);
  });

  it("同一轮重复写回不叠事件（后台写会重入）", () => {
    const lines = ensureAutoMain([], 1).storylines;
    const once = noteNpcChapter(lines, { name: "陆沉舟", title: "夜访北门", text: "他一个人上了城楼。", round: 3 }, 3);
    const twice = noteNpcChapter(once.storylines, { name: "陆沉舟", title: "夜访北门", text: "他又写了一遍。", round: 3 }, 3);
    expect(twice.added).toBe(false);
    expect(twice.storylines.find((s) => s.id === "sl_npc_陆沉舟")!.events).toHaveLength(1);
  });

  it("无名无姓不建线（泛称不配有一条线）", () => {
    const lines = ensureAutoMain([], 1).storylines;
    const r = noteNpcChapter(lines, { name: "", title: "无", text: "有。", round: 1 }, 1);
    expect(r.added).toBe(false);
    expect(r.storylines).toHaveLength(lines.length);
  });
});

describe("明暗字段的向后兼容", () => {
  it("老存档没有 visibility/origin → 按明线/引擎自生补", () => {
    const s = normalizeStoryline({ id: "sl_1", title: "旧线", type: "side", status: "active", events: [] })!;
    expect(s.visibility).toBe("open");
    expect(s.origin).toBe("auto");
  });

  it("脏值不通过：visibility 认不得就退回 open", () => {
    const s = normalizeStoryline({ id: "sl_2", title: "脏线", visibility: "secret" })!;
    expect(s.visibility).toBe("open");
  });
});

describe("起线草稿", () => {
  it("解析：坏条丢掉、同一个标题不重复、最多 4 条", () => {
    const raw = JSON.stringify({
      lines: [
        { title: "盐铁改制", description: "a", type: "main", visibility: "open" },
        { title: "盐铁改制", description: "重复", type: "side" },
        { title: "", description: "空标题" },
        { title: "东宫易储", description: "b", type: "side", visibility: "hidden" },
        { title: "北门那把钥匙", description: "c" },
        { title: "第五条", description: "d" },
      ],
    });
    const out = parseLineDrafts(raw);
    expect(out.map((x) => x.title)).toEqual(["盐铁改制", "东宫易储", "北门那把钥匙", "第五条"]);
    expect(out[1].visibility).toBe("hidden");
  });

  it("不是 JSON 就返回空，不抛错、不编造", () => {
    expect(parseLineDrafts("我想了想，还是算了")).toEqual([]);
  });

  it("玩家没写要求时，提示词要求至少一条暗线", () => {
    const { prompt } = buildLineDraftPrompt({
      sagaTitle: "三垣江湖",
      chapterIndex: 0,
      round: 1,
      existing: [],
      chronicle: [],
      worldTitles: [],
      brief: "",
    });
    expect(prompt).toContain("至少一条要与主角无关");
  });

  it("玩家写了要求时，不加这条硬指令（他要的可能就是主角的线）", () => {
    const { prompt } = buildLineDraftPrompt({
      sagaTitle: "三垣江湖",
      chapterIndex: 0,
      round: 1,
      existing: [],
      chronicle: [],
      worldTitles: [],
      brief: "给主角加一条复仇线",
    });
    expect(prompt).not.toContain("至少一条要与主角无关");
    expect(prompt).toContain("给主角加一条复仇线");
  });
});
