/**
 * 故事线 · 自己长（2026-11-29）
 *
 * 钉用户原话里的四条：
 *   「随着故事发展，自我发展进行线统计」——跨轮、累计，才成线；
 *   「小事情小任务不算一条线」——只出现一轮的，永远不开；
 *   「完成的收录掉放后面」——completed 排到列表底部；
 *   「可选择倾向：多线交汇 / 慢节奏 / 核心主线」——三种门槛真的不一样。
 */
import { describe, expect, it } from "vitest";
import { growLines, sortLinesForWorkbench, GROW_RULES } from "./grow";
import { AUTO_MAIN_ID, createLine, ensureAutoMain, mergeLineDetail } from "./storyline";
import { parseLineDrafts, buildLineDraftPrompt, parseLineDetail } from "./draft";
import { normalizeLedger } from "./ledger";
import type { SagaLineEvent, SagaStoryline } from "./types";

function ev(round: number, title: string, position = 1): SagaLineEvent {
  return {
    id: `ev_${round}_${position}_${title}`,
    kind: "EVENT",
    tag: "",
    title,
    content: "",
    position,
    round,
    sourceRefs: [],
  };
}

/** 自动主线 + 一条装着若干事件的线 */
function ledgerWith(events: SagaLineEvent[], extra?: Partial<SagaStoryline>): SagaStoryline[] {
  const base = ensureAutoMain([], 1).storylines;
  const line = createLine(base, { title: "旧事", type: "side" }, 1).storylines;
  return line.map((s) => (s.title === "旧事" ? { ...s, events, ...extra } : s));
}

describe("自己长线：小事不算", () => {
  it("一个名字只在同一轮出现过 → 不开线", () => {
    const lines = ledgerWith([ev(1, "沈砚拔刀"), ev(1, "沈砚收刀", 2), ev(1, "沈砚走了", 3)]);
    const r = growLines(lines, { round: 1, style: "weave", milestones: [], names: ["沈砚"], playerName: "林晚" });
    expect(r.opened).toHaveLength(0);
  });

  it("跨两轮、累计三条 → 开一条旁线挂自动主线", () => {
    const lines = ledgerWith([ev(1, "沈砚拔刀"), ev(1, "沈砚收刀", 2), ev(2, "沈砚又来了")]);
    const r = growLines(lines, { round: 2, style: "weave", milestones: [], names: ["沈砚"], playerName: "林晚" });
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0].title).toBe("沈砚");
    expect(r.opened[0].type).toBe("side");
    expect(r.opened[0].parentId).toBe(AUTO_MAIN_ID);
    expect(r.opened[0].origin).toBe("auto");
  });

  it("已经有线认领这个名字 → 不再开第二条", () => {
    const withLine = createLine(ledgerWith([]), { title: "沈砚", type: "side" }, 1).storylines;
    const lines = withLine.map((s) =>
      s.title === "沈砚" ? { ...s, events: [ev(1, "沈砚拔刀"), ev(2, "沈砚又来了")] } : s,
    );
    const r = growLines(lines, { round: 2, style: "weave", milestones: [], names: ["沈砚"], playerName: "" });
    expect(r.opened).toHaveLength(0);
  });

  it("泛称与主角自己不成线", () => {
    const lines = ledgerWith([ev(1, "店小二端菜"), ev(2, "店小二又端菜"), ev(3, "店小二还在端菜")]);
    const r = growLines(lines, {
      round: 3,
      style: "weave",
      milestones: [],
      names: ["店小二", "林晚"],
      playerName: "林晚",
    });
    expect(r.opened).toHaveLength(0);
  });
});

describe("自己长线：三种走法门槛不同", () => {
  const threeHits = () => ledgerWith([ev(1, "沈砚拔刀"), ev(1, "沈砚收刀", 2), ev(2, "沈砚又来了")]);
  const fourHits = () => ledgerWith([ev(1, "沈砚拔刀"), ev(1, "沈砚收刀", 2), ev(2, "沈砚又来了"), ev(2, "沈砚走了", 2)]);

  it("多线交汇：三条两轮就开", () => {
    const r = growLines(threeHits(), { round: 2, style: "weave", milestones: [], names: ["沈砚"] });
    expect(r.opened).toHaveLength(1);
  });

  it("核心主线：三条不够，四条才开", () => {
    expect(growLines(threeHits(), { round: 2, style: "core", milestones: [], names: ["沈砚"] }).opened).toHaveLength(0);
    expect(growLines(fourHits(), { round: 2, style: "core", milestones: [], names: ["沈砚"] }).opened).toHaveLength(1);
  });

  it("慢节奏：两轮不够，要跨三轮五条", () => {
    expect(growLines(fourHits(), { round: 2, style: "slow", milestones: [], names: ["沈砚"] }).opened).toHaveLength(0);
    const slow = ledgerWith([
      ev(1, "沈砚拔刀"), ev(1, "沈砚收刀", 2), ev(2, "沈砚又来了"),
      ev(2, "沈砚走了", 2), ev(3, "沈砚回来了"),
    ]);
    expect(growLines(slow, { round: 3, style: "slow", milestones: [], names: ["沈砚"] }).opened).toHaveLength(1);
  });

  it("一轮最多开几条：weave 两条、core 一条", () => {
    expect(GROW_RULES.weave.maxNewPerRound).toBe(2);
    expect(GROW_RULES.core.maxNewPerRound).toBe(1);
    const lines = ledgerWith([
      ev(1, "沈砚拔刀"), ev(2, "沈砚又来了"), ev(2, "沈砚走了", 2), ev(2, "沈砚留了话", 5),
      ev(1, "裴无咎入京", 3), ev(2, "裴无咎上朝", 3), ev(2, "裴无咎递了折子", 4),
    ]);
    const woven = growLines(lines, { round: 2, style: "weave", milestones: [], names: ["沈砚", "裴无咎"] });
    expect(woven.opened).toHaveLength(2);
    const cored = growLines(lines, { round: 2, style: "core", milestones: [], names: ["沈砚", "裴无咎"] });
    expect(cored.opened).toHaveLength(1);
  });
});

describe("自己长线：暗线", () => {
  const lines = () => ledgerWith([
    ev(1, "沈砚拔刀"), ev(2, "沈砚又来了"), ev(2, "沈砚走了", 2), ev(2, "沈砚留下话", 3),
  ]);

  it("weave + 主角一次都没出现在这条线里 → 暗线", () => {
    const r = growLines(lines(), { round: 2, style: "weave", milestones: [], names: ["沈砚"], playerName: "林晚" });
    expect(r.opened[0].visibility).toBe("hidden");
  });

  it("core 不开暗线（玩家看不见的线突然变多，看起来像少了几条）", () => {
    const r = growLines(lines(), { round: 2, style: "core", milestones: [], names: ["沈砚"], playerName: "林晚" });
    expect(r.opened[0].visibility).toBe("open");
  });

  it("主角在这条线里出现过 → 明线", () => {
    const withPlayer = ledgerWith([ev(1, "林晚撞见沈砚拔刀"), ev(2, "沈砚又来了"), ev(2, "沈砚走了", 2)]);
    const r = growLines(withPlayer, { round: 2, style: "weave", milestones: [], names: ["沈砚"], playerName: "林晚" });
    expect(r.opened[0].visibility).toBe("open");
  });
});

describe("要素渐进：慢慢长，不写结局", () => {
  it("线有两件真事 → 补空白要素，ending 永远空", () => {
    const lines = ledgerWith([ev(1, "沈砚欠下一笔债"), ev(2, "债主找上门")]);
    const r = growLines(lines, { round: 2, style: "core", milestones: [], names: [], playerName: "" });
    const line = r.storylines.find((s) => s.title === "旧事")!;
    expect(line.sevenElements.desire).toBeTruthy();
    expect(line.sevenElements.ending).toBe("");
    expect(r.enriched).toContain(line.id);
  });

  it("只有一件事的线不急着补（一根线头还不是故事）", () => {
    const lines = ledgerWith([ev(1, "沈砚欠下一笔债")]);
    const r = growLines(lines, { round: 1, style: "core", milestones: [], names: [], playerName: "" });
    expect(r.storylines.find((s) => s.title === "旧事")!.sevenElements.desire || "").toBe("");
  });
});

describe("已完成收在后面", () => {
  it("活跃在前、已完结居中、已废弃最后", () => {
    const base = ensureAutoMain([], 1).storylines;
    const a = createLine(base, { title: "甲", type: "side" }, 1).storylines;
    const b = createLine(a, { title: "乙", type: "side" }, 1).storylines;
    const c = createLine(b, { title: "丙", type: "side" }, 1).storylines;
    const marked = c.map((s) =>
      s.title === "甲" ? { ...s, status: "completed" as const } : s.title === "乙" ? { ...s, status: "abandoned" as const } : s,
    );
    const sorted = sortLinesForWorkbench(marked).map((s) => s.title);
    expect(sorted.indexOf("丙")).toBeLessThan(sorted.indexOf("甲"));
    expect(sorted.indexOf("甲")).toBeLessThan(sorted.indexOf("乙"));
  });

  it("线超过上限时，自动主线不会被砍掉（旧实现的 slice 永远先砍它）", () => {
    const raw = {
      storylines: [
        { id: AUTO_MAIN_ID, title: "眼前这条路", type: "main", order: -1, events: [] },
        ...Array.from({ length: 40 }, (_, i) => ({
          id: `sl_${i}`,
          title: `线${i}`,
          type: "side",
          order: i,
          origin: "auto",
          updatedRound: i,
          events: [],
        })),
      ],
    };
    const lines = normalizeLedger(raw).storylines;
    expect(lines.some((s) => s.id === AUTO_MAIN_ID)).toBe(true);
  });
});

describe("第一条路：LLM 起线要带要素 / 人物 / 脉络", () => {
  it("解析：收要素、丢 ending、去重人物、脉络只留标题", () => {
    const raw = JSON.stringify({
      lines: [{
        title: "东宫易储",
        description: "储位在争",
        type: "side",
        visibility: "hidden",
        cast: ["裴无咎", "", "裴无咎", "萧照野"],
        elements: { desire: "扶太子上位", obstacle: "皇帝不肯", ending: "太子登基", 乱写: "x" },
        beats: ["御史台先动", { title: "边军被调回京", content: "以勤王为名" }, ""],
      }],
    });
    const [d] = parseLineDrafts(raw);
    expect(d.cast).toEqual(["裴无咎", "萧照野"]);
    expect(d.elements.desire).toBe("扶太子上位");
    // 结局不落库：写了结局，后面的正文就只剩演一遍
    expect(d.elements.ending).toBeUndefined();
    expect(d.elements["乱写"]).toBeUndefined();
    expect(d.beats.map((b) => b.title)).toEqual(["御史台先动", "边军被调回京"]);
  });

  it("提示词写明：要素、人物、发展脉络，且不许写结局", () => {
    const { system, prompt } = buildLineDraftPrompt({
      sagaTitle: "三垣江湖",
      chapterIndex: 0,
      round: 1,
      existing: [],
      chronicle: [],
      worldTitles: [],
      brief: "构建一条暗线，京城皇权争夺",
    });
    expect(system).toContain("不写结局");
    expect(system).toContain("cast");
    expect(system).toContain("beats");
    expect(system).toContain("发展脉络");
    expect(prompt).toContain("构建一条暗线，京城皇权争夺");
    expect(prompt).toContain("要素、涉及人物");
  });
});

describe("把只有标题的线填清楚", () => {
  it("解析：要素丢 ending，人物去重，脉络只留标题", () => {
    const d = parseLineDetail(JSON.stringify({
      description: "东宫与中宫在抢同一张椅子",
      cast: ["裴无咎", "", "裴无咎", "萧照野"],
      elements: { desire: "扶太子上位", ending: "太子登基" },
      beats: ["御史台先动", { title: "边军回京", content: "以勤王为名" }, ""],
    }), "side")!;
    expect(d.description).toBe("东宫与中宫在抢同一张椅子");
    expect(d.cast).toEqual(["裴无咎", "萧照野"]);
    expect(d.elements.desire).toBe("扶太子上位");
    expect(d.elements.ending).toBeUndefined();
    expect(d.beats.map((b) => b.title)).toEqual(["御史台先动", "边军回京"]);
  });

  it("什么都没补出来 → null（界面照实说，不编）", () => {
    expect(parseLineDetail("{}", "side")).toBeNull();
    expect(parseLineDetail("不是 JSON", "side")).toBeNull();
  });

  it("合并只补空白：已有的描述/要素一个字不动，结局永不写", () => {
    const lines = ledgerWith([]);
    const target = createLine(lines, {
      title: "东宫易储",
      type: "side",
      description: "作者自己写的",
      elements: { desire: "作者已经写了欲望" },
    }, 1).storylines;
    const lineId = target.find((s) => s.title === "东宫易储")!.id;
    const r = mergeLineDetail(target, lineId, {
      description: "AI 想改的描述",
      elements: { desire: "AI 想改的欲望", obstacle: "皇后不肯" },
      cast: ["裴无咎"],
      beats: [{ title: "御史台先动" }],
    }, 2);
    const line = r.storylines.find((s) => s.id === lineId)!;
    expect(line.description).toBe("作者自己写的");
    expect(line.sevenElements.desire).toBe("作者已经写了欲望");
    expect(line.sevenElements.obstacle).toBe("皇后不肯");
    expect(line.sevenElements.ending).toBe("");
    expect(line.cast).toEqual(["裴无咎"]);
    expect(line.beats?.map((b) => b.title)).toEqual(["御史台先动"]);
    expect(r.filled).toContain("obstacle");
    expect(r.filled).not.toContain("描述");
  });

  it("已经有脉络的不再换一套（玩家看过的东西不能每点一次就变）", () => {
    const base = ledgerWith([]);
    const withBeats = createLine(base, {
      title: "东宫易储",
      type: "side",
      beats: [{ title: "原来的第一步" }],
    }, 1).storylines;
    const lineId = withBeats.find((s) => s.title === "东宫易储")!.id;
    const r = mergeLineDetail(withBeats, lineId, { beats: [{ title: "新的一套" }] }, 2);
    expect(r.storylines.find((s) => s.id === lineId)!.beats?.map((b) => b.title)).toEqual(["原来的第一步"]);
    expect(r.filled).not.toContain("脉络");
  });
});
