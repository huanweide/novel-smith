/**
 * 连续多轮跑通（零 LLM、零数据库、不碰任何存档）
 *
 * 用户要的是「多轮跑通与好玩的感觉」：不是单点函数绿，而是**连起来玩五轮**
 * 之后，时间、位置、背包、后果三行还能互相对得上。这里把玩家会点的五下
 * 依次喂给同一条纯函数链，逐轮核对状态，最后做一次撤回。
 *
 * 为什么用仿真而不是真机 LLM：跑真实回合会写真实存档（不可逆）且依赖 Key；
 * 状态层是纯函数，链路可复现、可核对，正是「先得到真的结论」的那部分。
 */
import { describe, it, expect } from "vitest";
import { INITIAL_CLOCK, advanceClock, clockIndex, describeClock, normalizeClock } from "./world-clock";
import { EMPTY_PLACES, normalizePlaces, travelTo, registerPlace, type PlaceState } from "./place-ledger";
import { buildConsequenceLines, consequenceToRows, type ConsequenceLines } from "./world-tick";

interface Snapshot {
  clock: ReturnType<typeof normalizeClock>;
  places: PlaceState;
}

/** 与 DELETE /api/game/state 同一口径：按轮次取快照做真回退 */
function rollback(history: Record<string, Snapshot>, toRound: number): Snapshot {
  const snap = history[String(toRound)];
  return snap
    ? { clock: normalizeClock(snap.clock), places: normalizePlaces(snap.places) }
    : { clock: { ...INITIAL_CLOCK }, places: normalizePlaces(EMPTY_PLACES) };
}

describe("连续五轮 · 世界会走，我动过的东西留得下", () => {
  it("移动 → 用物 → 送物 → 观察 → 再移动，状态逐轮可核对；撤回真的退回去", () => {
    const history: Record<string, Snapshot> = {};
    const lines: ConsequenceLines[] = [];
    let clock = INITIAL_CLOCK;
    let places = normalizePlaces(EMPTY_PLACES);

    // 第 1 轮：点地图格子去「三更酒馆」——位置从此是字段，不是正文里猜出来的
    let prev = { clock, places };
    const t1 = travelTo(places, "三更酒馆", 1);
    places = t1.next;
    clock = advanceClock(clock, 1);
    lines.push(buildConsequenceLines({
      prevClock: prev.clock, nextClock: clock, periods: 1,
      prevPlaces: prev.places, nextPlaces: places, round: 1,
      travel: { from: t1.from, to: t1.to, isNew: t1.isNew, moved: t1.moved },
      attempt: { outcome: "undecided", label: "本轮未落定" },
    }));
    history["1"] = { clock, places };
    expect(places.current).toBe("三更酒馆");
    expect(lines[0].world.join("|")).toContain("头一回被记进可去的地方");

    // 第 2 轮：点背包「使用干粮」——确定性扣减，不靠模型记不记得打 CI|
    prev = { clock, places };
    clock = advanceClock(clock, 2); // 半日
    lines.push(buildConsequenceLines({
      prevClock: prev.clock, nextClock: clock, periods: 2,
      prevPlaces: prev.places, nextPlaces: places, round: 2,
      usedItemNames: ["干粮"],
      itemChanges: [{ operation: "consume", name: "干粮", quantity: 1 }],
      attempt: { outcome: "gained", label: "得手" },
    }));
    history["2"] = { clock, places };
    expect(lines[1].you.filter((x) => x.includes("干粮"))).toHaveLength(1);
    expect(lines[1].you.join("|")).toContain("动用了");

    // 第 3 轮：把「旧刀」送给陈伯——世界行记「换了主人」，位置没跟着乱动
    prev = { clock, places };
    places = registerPlace(places, "东市");
    clock = advanceClock(clock, 1);
    lines.push(buildConsequenceLines({
      prevClock: prev.clock, nextClock: clock, periods: 1,
      prevPlaces: prev.places, nextPlaces: places, round: 3,
      itemChanges: [{ operation: "transfer", name: "旧刀", to: "陈伯" }],
      seeds: [{ description: "欠陈伯一次人情", plantedRound: 1 }],
      attempt: { outcome: "gained", label: "得手" },
    }));
    history["3"] = { clock, places };
    expect(lines[2].world.join("|")).toContain("「旧刀」换了主人");
    expect(lines[2].world.join("|")).toContain("还悬着");
    expect(places.current).toBe("三更酒馆");

    // 第 4 轮：什么都没做，只看一眼——你/世 两行留空，时行必须在
    prev = { clock, places };
    clock = advanceClock(clock, 1);
    lines.push(buildConsequenceLines({
      prevClock: prev.clock, nextClock: clock, periods: 1,
      prevPlaces: prev.places, nextPlaces: places, round: 4,
      attempt: { outcome: "undecided" },
    }));
    history["4"] = { clock, places };
    expect(lines[3].you).toEqual([]);
    expect(lines[3].world).toEqual([]);
    expect(consequenceToRows(lines[3]).map((r) => r.key)).toEqual(["时"]);

    // 第 5 轮：隔几轮再回「三更酒馆」——还认得，不是新地方
    prev = { clock, places };
    const away = travelTo(places, "东市", 5);
    const back = travelTo(away.next, "三更酒馆", 5);
    places = back.next;
    clock = advanceClock(clock, 2);
    lines.push(buildConsequenceLines({
      prevClock: prev.clock, nextClock: clock, periods: 2,
      prevPlaces: prev.places, nextPlaces: places, round: 5,
      travel: { from: back.from, to: back.to, isNew: back.isNew, moved: back.moved },
      elsewhere: [{ name: "苏绾", place: "东市" }],
      attempt: { outcome: "undecided", label: "本轮未落定" },
    }));
    history["5"] = { clock, places };
    expect(back.isNew).toBe(false);
    expect(places.visits["三更酒馆"]).toBe(2);
    expect(lines[4].world.join("|")).toContain("苏绾仍在「东市」");

    // ── 整局核对 ──
    // 时间只会往前，五轮合计 1+2+1+1+2 = 7 段
    expect(clockIndex(clock) - clockIndex(INITIAL_CLOCK)).toBe(7);
    expect(describeClock(clock)).toBe("第二日 · 夜");
    for (let i = 1; i < lines.length; i += 1) {
      expect(clockIndex(history[String(i + 1)].clock)).toBeGreaterThan(clockIndex(history[String(i)].clock));
    }
    // 每轮都至少有一行「时」；五轮里至少三轮有「你」或「世」的回声
    expect(lines.every((l) => l.time.includes("时　"))).toBe(true);
    expect(lines.filter((l) => l.you.length || l.world.length).length).toBeGreaterThanOrEqual(3);
    // 渲染行顺序恒为 你 → 世 → 时，没有空占位
    for (const l of lines) {
      const keys = consequenceToRows(l).map((r) => r.key);
      expect(keys[keys.length - 1]).toBe("时");
      expect(keys.every((k, i) => i === 0 || ["你", "世", "时"].indexOf(k) >= ["你", "世", "时"].indexOf(keys[i - 1]))).toBe(true);
    }

    // 撤回第 5 轮：正文/背包之外，时钟与地点也必须退回第 4 轮（不是假撤销）
    const rolled = rollback(history, 4);
    expect(describeClock(rolled.clock)).toBe(describeClock(history["4"].clock));
    expect(rolled.places.current).toBe(history["4"].places.current);
    expect(clockIndex(rolled.clock)).toBeLessThan(clockIndex(clock));
  });

  it("旧假时辰在这五轮里无法表达代价：同一串轮次换任何代价都长一样", () => {
    const SHICHEN = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
    const legacy = (round: number) => SHICHEN[round % 12];
    const costs = [1, 2, 1, 1, 2];
    const cheap = [1, 1, 1, 1, 1];
    // 旧实现只看轮次，代价怎么变都一样
    expect(costs.map((_, i) => legacy(i + 1))).toEqual(cheap.map((_, i) => legacy(i + 1)));
    // 新实现按代价推进，两组结果不同
    let a = INITIAL_CLOCK, b = INITIAL_CLOCK;
    costs.forEach((p) => { a = advanceClock(a, p); });
    cheap.forEach((p) => { b = advanceClock(b, p); });
    expect(clockIndex(a)).toBeGreaterThan(clockIndex(b));
  });
});
