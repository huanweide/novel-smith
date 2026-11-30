import { describe, it, expect } from "vitest";
import {
  seedPursuit, advancePursuit, describePursuit, pursuitItem, normalizePursuit, hasOwnLife,
  DEFAULT_WORLD_SETTINGS, normalizeWorldSettings, shouldLive,
} from "./npc-line";

/**
 * 「他自己有一件事在办，办完落到他手上」（2026-11-27）。
 * 判据：零模型、从卡上长出来、产出进他的背包。
 */
describe("npc-line · 他自己那条线", () => {
  it("有行当的人才起心：铁匠去打刀，带着产出", () => {
    const p = seedPursuit({ name: "老陈", role: "铁匠", round: 3, place: "西市" });
    expect(p).toBeTruthy();
    expect(p!.what).toContain("炉上");
    expect(p!.place).toBe("西市");
    expect(p!.yield?.name).toContain("短刀");
    expect(p!.yield?.category).toBe("equipment");
    expect(p!.since).toBe(3);
  });

  it("什么都没写的人不办什么事——不给他编", () => {
    expect(seedPursuit({ name: "路人甲", round: 1 })).toBeNull();
  });

  it("有账要算的人去摸底，但不产东西（他要的不是东西）", () => {
    const p = seedPursuit({
      name: "疤脸汉子",
      round: 2,
      relations: [{ name: "苏问渠", relation: "仇人" }],
    });
    expect(p).toBeTruthy();
    expect(p!.what).toBe("摸清苏问渠的底");
    expect(p!.yield).toBeUndefined();
  });

  it("冲谁办的记在 target 上：办成要落一条只有他知道的世界事实", () => {
    const p = seedPursuit({
      name: "疤脸汉子",
      round: 2,
      relations: [{ name: "苏问渠", relation: "仇人" }],
    });
    expect(p!.target).toBe("苏问渠");
    // 读档不能把 target 弄丢
    expect(normalizePursuit(JSON.parse(JSON.stringify(p)))!.target).toBe("苏问渠");
  });

  it("东西从谁手上来的：记下来才走 transfer，不会凭空多一件", () => {
    const p = normalizePursuit({
      what: "从柜台底下摸点东西", step: 1, of: 2, since: 1,
      yield: { name: "几枚铜钱", category: "currency", from: "沈砚" },
    });
    expect(p!.yield!.from).toBe("沈砚");
  });

  it("推进：一拍一格，到 of 才算办完（of 是总拍数，不是剩余拍数）", () => {
    let p = seedPursuit({ name: "老陈", role: "铁匠", round: 1 })!;
    expect(p.of).toBe(4);

    let r = advancePursuit(p, 2);
    expect(r.done).toBe(false);
    expect(r.pursuit!.step).toBe(2);
    expect(r.line).toContain("第 2 步");

    r = advancePursuit(r.pursuit, 3);
    expect(r.done).toBe(false);

    r = advancePursuit(r.pursuit, 4);
    expect(r.done).toBe(true);
    expect(r.justFinished).toBe(true);
    expect(r.pursuit).toBeNull();
    expect(r.yield?.name).toContain("短刀");
  });

  it("同一步重复推进不会跳过：step 永远不越过 of", () => {
    const p = seedPursuit({ name: "老陈", role: "铁匠", round: 1 })!;
    let cur = p;
    for (let i = 0; i < 20 && cur; i++) {
      const r = advancePursuit(cur, i + 2);
      if (r.pursuit) expect(r.pursuit.step).toBeLessThanOrEqual(r.pursuit.of);
      cur = r.pursuit as any;
    }
    // 最多 3 次推进就该结束（1→4）
    expect(cur).toBeNull();
  });

  it("没有线的人推进返回空，不崩", () => {
    const r = advancePursuit(null, 5);
    expect(r.pursuit).toBeNull();
    expect(r.done).toBe(false);
    expect(r.line).toBe("");
  });

  it("产出走同一个 GameItem 形状（owner 由调用方填，必须是那个人）", () => {
    const p = seedPursuit({ name: "老陈", role: "铁匠", round: 2 })!;
    const it = pursuitItem(p, 7)!;
    expect(it.name).toBeTruthy();
    expect(it.category).toBe("equipment");
    expect(it.quantity).toBe(1);
    expect(it.acquiredRound).toBe(7);
    expect(it.source).toContain("第7轮");
  });

  it("面板一行看得出办到哪儿了", () => {
    const p = seedPursuit({ name: "老陈", role: "铁匠", round: 1 })!;
    const line = describePursuit({ ...p, step: 2 });
    expect(line).toContain("2/4");
    expect(line).toContain("50%");
  });

  it("读档容错：坏了就丢，不猜", () => {
    expect(normalizePursuit(null)).toBeNull();
    expect(normalizePursuit({})).toBeNull();
    expect(normalizePursuit({ what: "盘账", step: 99, of: 3 })!.step).toBe(3);
    const ok = normalizePursuit({
      what: "盘账", step: 1, of: 3, since: 2,
      yield: { name: "现钱", category: "currency" },
    });
    expect(ok!.yield?.category).toBe("currency");
    // 分类不认识 → 不保留产出，但事还在
    expect(normalizePursuit({ what: "盘账", step: 1, of: 3, yield: { name: "x", category: "??" } })!.yield).toBeUndefined();
  });

  it("泛称不建线（店小二不是一个'人'）", () => {
    expect(hasOwnLife("老陈")).toBe(true);
    expect(hasOwnLife("店小二")).toBe(false);
    expect(hasOwnLife("他")).toBe(false);
  });
});

/**
 * 世界开关（2026-11-27 用户定）：「主动是可以自己给任何 npc 的，可以设置全开，只要是角色卡」。
 * 判据：全开时角色卡上的每个人都动；关掉才退回"只有 live 的人动"。
 */
describe("npc-line · 世界开关", () => {
  const all = { ...DEFAULT_WORLD_SETTINGS, allLive: true };
  const off = { ...DEFAULT_WORLD_SETTINGS, allLive: false };

  it("默认就是全开——省 token 是玩家主动关的路径，不是默认把人关掉", () => {
    expect(DEFAULT_WORLD_SETTINGS.allLive).toBe(true);
    expect(normalizeWorldSettings(null).allLive).toBe(true);
  });

  it("全开：没开 live 的人也过日子（只要是角色卡）", () => {
    expect(shouldLive({ name: "老陈", sheet: { name: "老陈", role: "铁匠" }, settings: all })).toBe(true);
  });

  it("关掉：只有自己开了「他自己会动」的人才动", () => {
    expect(shouldLive({ name: "老陈", sheet: { name: "老陈" }, settings: off })).toBe(false);
    expect(shouldLive({ name: "老陈", sheet: { name: "老陈", live: true }, settings: off })).toBe(true);
  });

  it("死人不算、泛称不算、玩家自己不算", () => {
    expect(shouldLive({ name: "苏问渠", sheet: { dead: true }, settings: all })).toBe(false);
    expect(shouldLive({ name: "店小二", sheet: { role: "小二" }, settings: all })).toBe(false);
    expect(shouldLive({ name: "沈砚", sheet: {}, settings: all, playerName: "沈砚" })).toBe(false);
  });

  it("chaptersPerRound 是物理上限，夹在 0..8（不是内容上限）", () => {
    expect(normalizeWorldSettings({ chaptersPerRound: 99 }).chaptersPerRound).toBe(8);
    expect(normalizeWorldSettings({ chaptersPerRound: -3 }).chaptersPerRound).toBe(0);
    expect(normalizeWorldSettings({ chaptersPerRound: "x" }).chaptersPerRound).toBe(DEFAULT_WORLD_SETTINGS.chaptersPerRound);
  });
});
