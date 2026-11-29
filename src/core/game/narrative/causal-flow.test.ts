/**
 * 因果与伏笔：记一颗因 → 标已了 → 开成一条线（2026-11-29）
 *
 * 用户三条口径，逐条钉住：
 *   ① 「因果伏笔也可以在这同步记录」——工作台能记，而且必须双写（种子 + 伏笔），
 *      只写界面不进引擎就是假成功；
 *   ② 「本身就可能是一条线的一个契机」——一颗因能开成一条线，lineId 要回写给两边；
 *   ③ 「因果/伏笔融入故事线系统」——提示词里只有一段，且按线分组。
 */

import { describe, it, expect } from "vitest";
import {
  CAUSALITY_TYPES,
  closeSeedManually,
  makeManualSeed,
  markSeedTriggered,
} from "../causality-ledger";
import { plantFromSeeds, commitmentFromSeed } from "./foreshadow";
import { createLine } from "./storyline";
import { collectCausalItems, isOpenCausal } from "./causal-view";
import { formatCausalityByLine } from "./context";
import { syncRound } from "./sync";
import { parseGameOutput } from "../game-prompts";
import type { CausalitySeed } from "../types";

const seed = (id: string, subject: string, description: string, extra?: Partial<CausalitySeed>): CausalitySeed => ({
  id,
  type: "仇怨",
  subject,
  description,
  plantedRound: 3,
  triggered: false,
  ...extra,
});

describe("手动记一颗因", () => {
  it("涉及谁 + 什么事，两样都要有；缺一样就不收", () => {
    expect(makeManualSeed({ subject: "", description: "打翻了酒" }, 4)).toBeNull();
    expect(makeManualSeed({ subject: "赌坊打手", description: "" }, 4)).toBeNull();
    const ok = makeManualSeed({ subject: "赌坊打手", description: "当众打翻了他" }, 4);
    expect(ok).not.toBeNull();
    expect(ok!.subject).toBe("赌坊打手");
    expect(ok!.triggered).toBe(false);
    expect(ok!.plantedRound).toBe(4);
    expect(CAUSALITY_TYPES).toContain(ok!.type);
  });

  it("非法类型退回「因果」，不编一个不存在的类型", () => {
    const s = makeManualSeed({ type: "天罚", subject: "老天", description: "雷劈了他" }, 1);
    expect(s!.type).toBe("因果");
  });

  it("手动记的因能被伏笔机认领（否则引擎永远看不见这颗账）", () => {
    const s = makeManualSeed({ subject: "赌坊打手", description: "当众打翻了他" }, 4)!;
    const planted = plantFromSeeds([], [s], 4);
    expect(planted.added).toHaveLength(1);
    expect(planted.added[0].linkedSeedId).toBe(s.id);
    expect(planted.added[0].status).toBe("pending");
  });
});

describe("标「已了」", () => {
  it("记下是谁标的：玩家手标一律 player", () => {
    const list = [seed("cs_1", "老陈", "当年欠他一条命")];
    const r = closeSeedManually(list, "cs_1", 9);
    expect(r.closed).not.toBeNull();
    expect(r.seeds[0].triggered).toBe(true);
    expect(r.seeds[0].triggeredRound).toBe(9);
    expect(r.seeds[0].triggeredBy).toBe("player");
  });

  it("已经了了的再点一次不重复记账", () => {
    const list = [seed("cs_1", "老陈", "欠他一条命", { triggered: true, triggeredRound: 5 })];
    const r = closeSeedManually(list, "cs_1", 9);
    expect(r.closed).toBeNull();
    expect(r.seeds[0].triggeredRound).toBe(5); // 第一次的轮次不能被覆盖
  });

  it("引擎按正文命中时标 engine，不冒充玩家", () => {
    const list = [seed("cs_1", "老陈", "欠他一条命", { lineId: "sl_1_1" })];
    const next = markSeedTriggered(list, [{ subject: "老陈", type: "仇怨" }], 7);
    expect(next[0].triggeredBy).toBe("engine");
    // 归线信息不能在兑现时被抹掉
    expect(next[0].lineId).toBe("sl_1_1");
  });
});

describe("因果与伏笔合成一份", () => {
  it("同一条因只出现一次，状态取同源伏笔", () => {
    const s = seed("cs_1", "老陈", "当年欠他一条命");
    const planted = plantFromSeeds([], [s], 3).commitments;
    const detected = planted.map((c) => ({ ...c, status: "detected" as const }));
    const items = collectCausalItems(detected, [s]);
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("detected");
    expect(items[0].hasSeed).toBe(true);
  });

  it("手埋的伏笔（没有种子）也要露出来，不能因为没种就没这条账", () => {
    const c = commitmentFromSeed(seed("cs_x", "漕帮", "欠了一船盐"), 3);
    const manual = { ...c, id: "cm_player_1", linkedSeedId: undefined, description: "替苏问渠挡了一刀" };
    const items = collectCausalItems([manual], []);
    expect(items).toHaveLength(1);
    expect(items[0].hasSeed).toBe(false);
    expect(items[0].subject).toBe("替苏问渠挡了一刀");
    expect(isOpenCausal(items[0])).toBe(true);
  });

  it("由种子派生的伏笔不把「类型：关于「X」，」再念一遍", () => {
    const s = seed("cs_1", "老陈", "当年欠他一条命");
    const planted = plantFromSeeds([], [s], 3).commitments;
    const items = collectCausalItems(planted, []);
    expect(items[0].subject).toBe("老陈");
    expect(items[0].description).toBe("当年欠他一条命");
  });

  it("归线后带上那条线的标题；线没了就退回「还没归线」", () => {
    const lines = createLine([], { title: "京城夺嫡", type: "side" }, 1).storylines;
    const lineId = lines[lines.length - 1].id;
    const s = seed("cs_1", "东宫", "换了太子", { lineId });
    const items = collectCausalItems([], [s], lines);
    expect(items[0].lineTitle).toBe("京城夺嫡");

    const orphan = collectCausalItems([], [seed("cs_2", "西厂", "掌印换了人", { lineId: "gone" })], lines);
    expect(orphan[0].lineTitle).toBeUndefined();
  });
});

describe("提示词里只有一段，而且按线分组", () => {
  it("按线分组：这条线欠什么、还没归线的有哪些", () => {
    const lines = createLine([], { title: "京城夺嫡", type: "side" }, 1).storylines;
    const lineId = lines[lines.length - 1].id;
    const items = collectCausalItems(
      [],
      [
        seed("cs_1", "东宫", "换了太子", { lineId }),
        seed("cs_2", "漕帮", "扣了一船盐"),
      ],
      lines,
    );
    const text = formatCausalityByLine(items, lines, { payoffRate: 0.25 });
    expect(text).toContain("## 因果与伏笔");
    expect(text).toContain("【线：京城夺嫡】还欠着：");
    expect(text).toContain("【还没归到线上】");
    expect(text).toContain("关于「东宫」");
    expect(text).toContain("关于「漕帮」");
    expect(text).toContain("收束率 25%");
    // 只有一段：老的两段标题不许再出现
    expect(text).not.toContain("## 待收伏笔");
    expect(text).not.toContain("## 因果脉络");
  });

  it("已了的不占正文，只在末尾一行提名字", () => {
    const done = seed("cs_1", "老陈", "欠他一条命", { triggered: true, triggeredRound: 5 });
    const text = formatCausalityByLine(collectCausalItems([], [done]), []);
    expect(text).toContain("已经了了的");
    expect(text).toContain("老陈");
    expect(text).not.toContain("以上「因」尚未兑现");
  });

  it("一条都没有时返回空串，不往提示词里塞空标题", () => {
    expect(formatCausalityByLine([], [])).toBe("");
  });
});

describe("这一拍（BEAT）", () => {
  it("认裸行 BEAT，不进正文", () => {    const raw = [
      "门开了，风灌进来。",
      "【情节进度：20%】",
      "RESULT|未定|刚推开门",
      "BEAT|夜探北楼，撞见换防",
      "1. 进去看看",
      "2. 先退回去",
    ].join("\n");
    const r = parseGameOutput(raw);
    expect(r.beat).toBe("夜探北楼，撞见换防");
    expect(r.narrative).toContain("门开了");
    expect(r.narrative).not.toContain("BEAT");
    expect(r.narrative).not.toContain("RESULT");
    expect(r.narrative).not.toContain("【情节进度");
  });

  it("模型把 BEAT 写在句子中间也能截掉，不残一行进正文", () => {
    const raw = "他抬头看了一眼。BEAT|替苏问渠挡了一刀\n后面还有事。";
    const r = parseGameOutput(raw);
    expect(r.beat).toBe("替苏问渠挡了一刀");
    expect(r.narrative).not.toContain("BEAT|");
  });

  it("没写就空着——不拿玩家行动兜底编一拍", () => {
    const r = parseGameOutput("他站着没动。\n【情节进度：5%】");
    expect(r.beat).toBe("");
  });

  it("这一拍会挂到故事线时间轴（不然时间轴永远是空的）", () => {
    const r = syncRound(null, {
      round: 2, chapterIndex: 0, chapterTitle: "第一章", totalChapters: 1,
      narrative: "他推门进去。", playerAction: "推门",
      newEntities: [], gainedItems: [], titles: [],
      plantedSeeds: [], triggeredSeeds: [],
      beat: "夜探北楼，撞见换防",
    });
    const events = r.ledger.storylines.flatMap((s) => s.events);
    expect(events.some((e) => e.title.includes("夜探北楼"))).toBe(true);
  });

  it("没给这一拍就不编——时间轴宁可可空", () => {
    const r = syncRound(null, {
      round: 2, chapterIndex: 0, chapterTitle: "第一章", totalChapters: 1,
      narrative: "他推门进去。", playerAction: "推门",
      newEntities: [], gainedItems: [], titles: [],
      plantedSeeds: [], triggeredSeeds: [],
    });
    expect(r.ledger.storylines.flatMap((s) => s.events)).toHaveLength(0);
  });
});
