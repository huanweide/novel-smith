/**
 * 心境 / 语义判定单测（2026-11-27）
 *
 * 这两块都是纯函数，测的是"口径"而不是实现：
 *  - 心境各分支的加减必须能对上，否则 NPC 在玩家看不见的地方就不是同一个人；
 *  - drive 必须夹在 0..1，否则接线方会拿到负的发力；
 *  - promptLine 不许出现"他感到"，这条是写作用词的硬规矩；
 *  - 判定必须可回放（同输入两次相同），撤档重算不能换结果；
 *  - fatal 必须双闸门（狠 + 顺），否则小混混推一把就能写死人。
 */
import { describe, it, expect } from "vitest";
import {
  CALM_MOOD,
  normalizeMood,
  deriveMood,
  moodInfluence,
  moodToPromptLine,
  readSeverity,
  judgeDeed,
  type DeedBand,
} from "./npc-mind";

const FORBIDDEN = /他感到|他内心|他意识到|感到焦虑/;

describe("normalizeMood —— 脏数据不猜", () => {
  it("空/非对象 → 全 0", () => {
    expect(normalizeMood(undefined)).toEqual(CALM_MOOD);
    expect(normalizeMood("nonsense")).toEqual(CALM_MOOD);
    expect(normalizeMood(null)).toEqual(CALM_MOOD);
  });

  it("越界夹到 0..100，小数取整，字符串归零", () => {
    const m = normalizeMood({ tension: 150, hesitation: -20, resolve: 33.6, regret: "80" });
    expect(m).toEqual({ tension: 100, hesitation: 0, resolve: 34, regret: 0 });
  });

  it("返回新对象，不把 CALM_MOOD 这个共享常量交出去", () => {
    expect(normalizeMood(CALM_MOOD)).not.toBe(CALM_MOOD);
  });
});

describe("deriveMood —— 从发生在他身上的事推心境", () => {
  it("什么都没有 → 平静", () => {
    expect(deriveMood({})).toEqual(CALM_MOOD);
  });

  it("压着事 +25；事里带要命/欠债/结仇再 +15", () => {
    expect(deriveMood({ burden: "替东家看铺子" }).tension).toBe(25);
    expect(deriveMood({ burden: "救师父" }).tension).toBe(40);
    expect(deriveMood({ burden: "还那笔债" }).tension).toBe(40);
    expect(deriveMood({ burden: "   " }).tension).toBe(0);
  });

  it("好感够深 → 替他悬着 +10（59 不算）", () => {
    expect(deriveMood({ tie: 60 }).tension).toBe(10);
    expect(deriveMood({ tie: 59 }).tension).toBe(0);
  });

  it("事办到七成五以上 → 决心 +20；不到三成 → 犹豫 +15；中间不动", () => {
    expect(deriveMood({ progress: 0.75 }).resolve).toBe(20);
    expect(deriveMood({ progress: 0.2 })).toMatchObject({ hesitation: 15, resolve: 0 });
    expect(deriveMood({ progress: 0.5 })).toMatchObject({ hesitation: 0, resolve: 0 });
  });

  it("被撞见 → 怕露底而焦灼 +10；flag 与事件关键词只叠一次", () => {
    expect(deriveMood({ witnessed: true }).tension).toBe(10);
    expect(deriveMood({ events: ["在廊下被人当面撞见"] }).tension).toBe(10);
    expect(deriveMood({ witnessed: true, events: ["当面撞见", "被看见"] }).tension).toBe(10);
  });

  it("办砸了 → 犹豫 +10、后悔 +8，多条同类也只计一次", () => {
    expect(deriveMood({ events: ["这一趟扑空了"] })).toMatchObject({ hesitation: 10, regret: 8 });
    expect(deriveMood({ events: ["扑空", "没成", "被拦在门外"] }).regret).toBe(8);
  });

  it("全叠满也不越界，且都是整数", () => {
    const m = deriveMood({
      burden: "救师父，拖不得",
      tie: 100,
      progress: 0.1,
      witnessed: true,
      events: Array.from({ length: 50 }, () => "当面撞见，扑空"),
    });
    for (const v of Object.values(m)) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
  });

  it("同输入同输出（回放要能对上）", () => {
    const input = { burden: "救师父", tie: 80, progress: 0.2, events: ["扑空"] };
    expect(deriveMood(input)).toEqual(deriveMood(input));
  });
});

describe("moodInfluence —— 发力系数", () => {
  it("按 决心/焦灼/犹豫 加权：50/50/50 → 0.35", () => {
    expect(moodInfluence({ tension: 50, hesitation: 50, resolve: 50, regret: 0 }).drive).toBe(0.35);
  });

  it("夹在 0..1：只有犹豫 → 0；全满 → 不越 1", () => {
    expect(moodInfluence({ tension: 0, hesitation: 100, resolve: 0, regret: 0 }).drive).toBe(0);
    expect(moodInfluence({ tension: 100, hesitation: 100, resolve: 100, regret: 100 }).drive).toBe(0.7);
    expect(moodInfluence({ tension: 100, hesitation: 0, resolve: 100, regret: 0 }).drive).toBeCloseTo(0.9, 3);
  });

  it("平静时也给一句人话，不返回空串", () => {
    expect(moodInfluence(CALM_MOOD).line.length).toBeGreaterThan(0);
  });
});

describe("moodToPromptLine —— 只写看得见的动作", () => {
  it("焦灼高 → 坐不住、反复看门口", () => {
    const line = moodToPromptLine({ tension: 80, hesitation: 0, resolve: 0, regret: 0 }, "张三");
    expect(line).toContain("张三");
    expect(line).toContain("坐不住");
  });

  it("任何心境都不许出现'他感到/他内心/他意识到'", () => {
    const moods = [
      CALM_MOOD,
      { tension: 100, hesitation: 0, resolve: 0, regret: 0 },
      { tension: 0, hesitation: 100, resolve: 0, regret: 0 },
      { tension: 0, hesitation: 0, resolve: 100, regret: 0 },
      { tension: 0, hesitation: 0, resolve: 0, regret: 100 },
      { tension: 40, hesitation: 40, resolve: 40, regret: 40 },
    ];
    for (const m of moods) {
      const line = moodToPromptLine(m, "李四");
      expect(line).not.toMatch(FORBIDDEN);
      expect(line).toContain("李四");
      expect(line.endsWith("。")).toBe(true);
    }
  });

  it("平静 → 照旧做事，不硬凑情绪", () => {
    expect(moodToPromptLine(CALM_MOOD, "王五")).toContain("照旧");
  });
});

describe("readSeverity —— 只读字面，读不出给 40", () => {
  it("要命类落在 80..95，且同一句稳定", () => {
    for (const s of ["杀了他", "把他做掉", "下毒", "推下崖", "放火", "灭口"]) {
      const v = readSeverity(s);
      expect(v).toBeGreaterThanOrEqual(80);
      expect(v).toBeLessThanOrEqual(95);
      expect(readSeverity(s)).toBe(v);
    }
  });

  it("伤人 55 / 偷抢 40 / 说话 15 / 其余 40", () => {
    expect(readSeverity("打他一顿")).toBe(55);
    expect(readSeverity("砍断他一条腿")).toBe(55);
    expect(readSeverity("偷他钱袋")).toBe(40);
    expect(readSeverity("撬开后门")).toBe(40);
    expect(readSeverity("求他救师父")).toBe(15);
    expect(readSeverity("打听一下他的底细")).toBe(15);
    expect(readSeverity("把刀磨快")).toBe(40);
    expect(readSeverity("")).toBe(40);
  });

  it("从重到轻读：动嘴的歧义词不被'打'带偏，也不被'废'带重", () => {
    expect(readSeverity("打听一下他的底细")).toBe(15);
    expect(readSeverity("劝他别废话")).toBe(15);
    expect(readSeverity("打他一顿")).toBe(55);
  });
});

describe("judgeDeed —— 四档判定", () => {
  it("本钱 0 硬碰满防备满难度 → 分档严格跟着 margin 走", () => {
    for (let seed = 0; seed < 20; seed++) {
      const v = judgeDeed({ actor: "甲", what: "杀了他", force: 0, guard: 100, difficulty: 100, round: 1, seed });
      const margin = v.roll - (100 * 0.3 + 100 * 0.4);
      const expected: DeedBand = margin < -20 ? "foiled" : margin <= 5 ? "costly" : "done";
      expect(v.band).toBe(expected);
      // 本钱为 0 的硬碰永远够不到 fatal
      expect(v.band).not.toBe("fatal");
      expect(v.roll).toBeGreaterThanOrEqual(0);
      expect(v.roll).toBeLessThanOrEqual(99);
    }
  });

  it("本钱拉满对毫无防备的软活 → done，且永远不会 fatal", () => {
    for (let seed = 0; seed < 20; seed++) {
      const v = judgeDeed({ actor: "甲", what: "劝他回头", force: 100, guard: 0, difficulty: 0, round: 2, seed });
      expect(v.band).toBe("done");
      expect(v.severity).toBeLessThan(75);
    }
  });

  it("四档都能出现：中等本钱对中等防备，扫一遍种子", () => {
    const seen = new Set<DeedBand>();
    for (let seed = 0; seed < 500; seed++) {
      seen.add(judgeDeed({ actor: "刀客", what: "杀了他", force: 20, guard: 20, round: 3, seed }).band);
    }
    expect(seen.size).toBe(4);
    expect([...seen].sort()).toEqual(["costly", "done", "fatal", "foiled"]);
  });

  it("determinism：同输入两次完全一致", () => {
    const input = { actor: "刀客", what: "夜里翻墙放火", force: 60, guard: 40, difficulty: 70, round: 9, seed: 20261127 };
    expect(judgeDeed(input)).toEqual(judgeDeed(input));
  });

  it("换 seed / 换 round 会换点（否则回放等于没掷）", () => {
    const base = { actor: "刀客", what: "堵他", force: 50, guard: 50, difficulty: 50 };
    const rolls = new Set<number>();
    for (let seed = 0; seed < 8; seed++) rolls.add(judgeDeed({ ...base, round: 1, seed }).roll);
    expect(rolls.size).toBeGreaterThan(1);
    const byRound = new Set<number>();
    for (let round = 0; round < 8; round++) byRound.add(judgeDeed({ ...base, round, seed: 1 }).roll);
    expect(byRound.size).toBeGreaterThan(1);
  });

  it("fatal 是双闸门：狠劲不够绝不出人命", () => {
    for (let seed = 0; seed < 100; seed++) {
      const v = judgeDeed({ actor: "甲", what: "递个话", force: 100, guard: 0, difficulty: 0, round: 4, seed });
      expect(v.severity).toBeLessThan(75);
      expect(v.band).not.toBe("fatal");
    }
  });

  it("fatal 只在 severity>=75 且 margin>25 时出现", () => {
    for (let seed = 0; seed < 200; seed++) {
      const input = { actor: "甲", what: "杀了他", force: 40, guard: 10, round: 5, seed };
      const v = judgeDeed(input);
      const force = input.force;
      const guard = input.guard;
      const margin = v.roll + force * 0.5 - (guard * 0.3 + v.against * 0.4);
      if (v.band === "fatal") {
        expect(v.severity).toBeGreaterThanOrEqual(75);
        expect(margin).toBeGreaterThan(25);
      }
      // 反过来：够狠但不够顺，最多 done
      if (v.severity >= 75 && margin <= 25) expect(v.band).not.toBe("fatal");
    }
  });

  it("severity 取自字面，difficulty 只影响难度不影响狠劲", () => {
    const easy = judgeDeed({ actor: "甲", what: "杀了他", difficulty: 10, round: 1, seed: 7 });
    const hard = judgeDeed({ actor: "甲", what: "杀了他", difficulty: 99, round: 1, seed: 7 });
    expect(easy.severity).toBe(hard.severity);
    expect(easy.against).toBe(10);
    expect(hard.against).toBe(99);
    expect(easy.roll).toBe(hard.roll);
  });

  it("不给 difficulty 时用 severity 兜底；force/guard 越界被夹住", () => {
    const v = judgeDeed({ actor: "甲", what: "杀了他", round: 1, seed: 7 });
    expect(v.against).toBe(v.severity);
    const wild = judgeDeed({ actor: "甲", what: "杀了他", force: 500, guard: -30, round: 1, seed: 7 });
    const capped = judgeDeed({ actor: "甲", what: "杀了他", force: 100, guard: 0, round: 1, seed: 7 });
    expect(wild).toEqual(capped);
  });

  it("每档都给一句能念的中文，不带评价腔", () => {
    const seen = new Map<DeedBand, string>();
    for (let seed = 0; seed < 500; seed++) {
      const v = judgeDeed({ actor: "刀客", what: "杀了他", force: 20, guard: 20, round: 3, seed });
      if (!seen.has(v.band)) seen.set(v.band, v.line);
    }
    expect(seen.size).toBe(4);
    for (const line of seen.values()) {
      expect(line.length).toBeGreaterThan(0);
      expect(line).toContain("刀客");
    }
  });
});
