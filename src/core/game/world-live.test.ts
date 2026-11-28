import { describe, expect, it } from "vitest";
import {
  LIVE_CAP,
  LIVE_MAX_ACTS,
  describeLivePlan,
  gateLivePlans,
  lastActOf,
  listLiveActors,
  motiveForVerb,
  parseLivePlans,
  buildLivePrompt,
  type LiveActor,
  type LivePlan,
  type SheetLike,
} from "./world-live";
import { resolveVerb } from "./world-drive";

describe("listLiveActors —— 谁有资格自己想事", () => {
  it("卡上没打开开关的人，一次都不进名单（默认关是硬边界，不是提示）", () => {
    const sheets: Record<string, SheetLike> = {
      苏绾: { name: "苏绾", role: "剑修" },
      陈伯: { name: "陈伯", live: false },
    };
    expect(listLiveActors(sheets, { playerName: "林舟" })).toEqual([]);
  });

  it("打开开关的人进名单，带上身份与位置", () => {
    const sheets: Record<string, SheetLike> = {
      苏绾: { name: "苏绾", role: "剑修", live: true, status: { location: "断岭" } },
    };
    const got = listLiveActors(sheets, { playerName: "林舟" });
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ name: "苏绾", role: "剑修", anchor: "断岭" });
  });

  it("玩家、退场死亡、主角别名都不许自己动", () => {
    const sheets: Record<string, SheetLike> = {
      林舟: { name: "林舟", live: true, isPlayer: true },
      死者: { name: "死者", live: true, dead: true },
      主角: { name: "主角", live: true },
      苏绾: { name: "苏绾", live: true },
    };
    const got = listLiveActors(sheets, { playerName: "林舟" });
    expect(got.map((a) => a.name)).toEqual(["苏绾"]);
  });

  it("越久没动的越先想（同一轮读档能复现同一批人）", () => {
    const sheets: Record<string, SheetLike> = {
      甲: { name: "甲", live: true, lastAct: { line: "去渡口", round: 9 } },
      乙: { name: "乙", live: true },
      丙: { name: "丙", live: true, lastAct: { line: "递了话", round: 3 } },
    };
    const got = listLiveActors(sheets, { playerName: "林舟" });
    expect(got.map((a) => a.name)).toEqual(["乙", "丙", "甲"]);
    expect(listLiveActors(sheets, { playerName: "林舟" }).map((a) => a.name)).toEqual(["乙", "丙", "甲"]);
  });

  it("一次最多 6 人（闸门不许调大）", () => {
    const sheets: Record<string, SheetLike> = {};
    for (let i = 0; i < 20; i += 1) sheets[`人${i}`] = { name: `人${i}`, live: true };
    expect(listLiveActors(sheets, { playerName: "林舟" })).toHaveLength(LIVE_CAP);
    expect(listLiveActors(sheets, { playerName: "林舟", cap: 99 })).toHaveLength(LIVE_CAP);
  });
});

describe("buildLivePrompt —— 一次批量问，只要一个后果", () => {
  const actors: LiveActor[] = [{ name: "苏绾", role: "剑修", anchor: "断岭" }];
  const text = buildLivePrompt(actors, {
    round: 12, playerName: "林舟", here: "渡口",
    places: ["断岭", "渡口"],
    relations: [{ a: "苏绾", b: "林舟", level: 5 }],
    recent: ["清河宗被屠了满门"],
  });

  it("把人和他的处境都写进去（否则模型只能编）", () => {
    expect(text).toContain("苏绾");
    expect(text).toContain("断岭");
    expect(text).toContain("第 12 轮");
    expect(text).toContain("好感 5");
  });

  it("三个后果型都给出格式", () => {
    for (const k of ["relation", "place", "fact"]) expect(text).toContain(`"kind":"${k}"`);
  });

  it("把「散步不算」和「不许灭门」写死", () => {
    expect(text).toMatch(/吃饭|散步/);
    expect(text).toMatch(/不许写谁死了|灭/);
  });
});

describe("parseLivePlans —— 模型怎么写都能读，读不懂就空", () => {
  it("标准数组", () => {
    const raw = '[{"npc":"苏绾","verb":"talk","target":"林舟","why":"她想问清渡口的事","line":"你打算怎么办","effect":{"kind":"relation","level":-3}}]';
    const got = parseLivePlans(raw);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ npc: "苏绾", verb: "talk", target: "林舟", effect: { kind: "relation", level: -3 } });
  });

  it("```json 围栏 + 外层包一个对象都认", () => {
    const raw = '```json\n{"plans":[{"npc":"陈伯","verb":"warn","target":"林舟","why":"哨上出过事","effect":{"kind":"fact","text":"陈伯在哨口加了岗"}}]}\n```';
    const got = parseLivePlans(raw);
    expect(got).toHaveLength(1);
    expect(got[0].effect).toEqual({ kind: "fact", text: "陈伯在哨口加了岗" });
  });

  it("中文动词也认（模型很爱直接写「传音」）", () => {
    const got = parseLivePlans('[{"npc":"苏绾","verb":"传音","target":"林舟","why":"有急事","effect":{"kind":"place","to":"渡口"}}]');
    expect(got[0].verb).toBe("talk");
  });

  it("没有 effect 的提案根本不进解析结果（散步在这一步就没了）", () => {
    expect(parseLivePlans('[{"npc":"苏绾","verb":"talk","target":"林舟","why":"想聊聊"}]')).toEqual([]);
  });

  it("effect 的 kind 不认识就丢", () => {
    expect(parseLivePlans('[{"npc":"苏绾","verb":"talk","target":"林舟","why":"想聊聊","effect":{"kind":"mood","level":3}}]')).toEqual([]);
  });

  it("不是 JSON 就空着，不抛错", () => {
    expect(parseLivePlans("他们说了一会儿话，各自散了。")).toEqual([]);
  });
});

describe("gateLivePlans —— 七道门", () => {
  const actors: LiveActor[] = [
    { name: "苏绾", role: "剑修" },
    { name: "陈伯", role: "守哨" },
    { name: "向庚", role: "散修" },
    { name: "阿吉", role: "伙计" },
  ];
  const base = { actors, playerName: "林舟", places: ["断岭", "渡口", "清河宗"], round: 12 };
  const plan = (o: Partial<LivePlan>): LivePlan => ({
    npc: "苏绾", verb: "talk", target: "林舟", why: "她有话要问", line: "在么",
    effect: { kind: "relation", level: 3 }, ...o,
  });

  it("正常的留下", () => {
    const r = gateLivePlans([plan({})], base);
    expect(r.take).toHaveLength(1);
    expect(r.dropped).toEqual([]);
  });

  it("① 名单外的人不能自己动", () => {
    const r = gateLivePlans([plan({ npc: "路人甲" })], base);
    expect(r.take).toEqual([]);
    expect(r.dropped[0].why).toContain("开关");
  });

  it("② 目标写成「众人」落地不了", () => {
    expect(gateLivePlans([plan({ target: "众人" })], base).take).toEqual([]);
    expect(gateLivePlans([plan({ target: "所有人" })], base).take).toEqual([]);
    expect(gateLivePlans([plan({ target: "主角" })], base).take).toEqual([]);
  });

  it("④ 说不出为什么就不许动", () => {
    const r = gateLivePlans([plan({ why: "想动" })], base);
    expect(r.take).toEqual([]);
    expect(r.dropped[0].why).toContain("为什么");
  });

  it("⑤ 好感 0 不算变化", () => {
    expect(gateLivePlans([plan({ effect: { kind: "relation", level: 0 } })], base).take).toEqual([]);
  });

  it("⑤ 好感超出 -30~30 不算", () => {
    expect(gateLivePlans([plan({ effect: { kind: "relation", level: 80 } })], base).take).toEqual([]);
  });

  it("⑤ 去一个不存在的地方不算", () => {
    const r = gateLivePlans([plan({ effect: { kind: "place", to: "天宫" } })], base);
    expect(r.take).toEqual([]);
    expect(r.dropped[0].why).toContain("不是这个世界里有的地方");
  });

  it("⑤ 本来就在那儿不算动", () => {
    const r = gateLivePlans([plan({ effect: { kind: "place", to: "断岭" } })], {
      ...base, placeOf: () => "断岭",
    });
    expect(r.take).toEqual([]);
  });

  it("⑤「一切如常」不是事", () => {
    expect(gateLivePlans([plan({ effect: { kind: "fact", text: "一切如常" } })], base).take).toEqual([]);
  });

  it("⑤ 一句话把天下改了 → 大事件不随机生", () => {
    const r = gateLivePlans([plan({ effect: { kind: "fact", text: "清河宗满门被杀光了" } })], base);
    expect(r.take).toEqual([]);
    expect(r.dropped[0].why).toContain("大事件");
  });

  it("⑥ 一人一件", () => {
    const r = gateLivePlans([plan({}), plan({ verb: "warn" })], base);
    expect(r.take).toHaveLength(1);
    expect(r.dropped[0].why).toContain("一件");
  });

  it("⑦ 全场最多 3 件（再多排下一拍）", () => {
    const many = actors.map((a) => plan({ npc: a.name }));
    const r = gateLivePlans(many, base);
    expect(r.take).toHaveLength(LIVE_MAX_ACTS);
    expect(r.dropped.filter((d) => d.why.includes("下一拍"))).toHaveLength(1);
  });
});

describe("motiveForVerb —— 让「不熟就先递帖」在 live 通道里也生效", () => {
  it("按动作反推动机", () => {
    expect(motiveForVerb("fight")).toBe("rival");
    expect(motiveForVerb("spar")).toBe("rival");
    expect(motiveForVerb("warn")).toBe("comrade");
    expect(motiveForVerb("gift")).toBe("business");
    expect(motiveForVerb("teach")).toBe("master");
    expect(motiveForVerb("talk")).toBe("peer");
  });

  it("模型让他传音，但两人没通过传音 → 降级成递帖（真机就是这样空过一拍的）", () => {
    const r = resolveVerb({
      want: "talk", motive: motiveForVerb("talk"),
      actor: "苏绾", target: "林舟", why: "渡口的事要问清",
      links: [], round: 3, coLocated: false,
    });
    expect(r.verb).toBe("befriend");
    expect(r.reason).toMatch(/先递帖|先搭上线/);
  });
});

describe("describeLivePlan / lastActOf —— 面板上的一句话", () => {
  it("断符不写成病句", () => {
    const p: LivePlan = {
      npc: "苏绾", verb: "sever", target: "林舟", why: "他不肯说真话", line: "",
      effect: { kind: "relation", level: -12 },
    };
    expect(describeLivePlan(p)).toBe("苏绾 断了与林舟的传音（好感 -12）");
  });

  it("去了哪也说得清", () => {
    const p: LivePlan = {
      npc: "陈伯", verb: "talk", target: "林舟", why: "哨上出了事", line: "",
      effect: { kind: "place", to: "断岭" },
    };
    expect(describeLivePlan(p)).toContain("去了断岭");
  });

  it("lastAct 带上轮次（卡上那一行要能说清是第几轮）", () => {
    const p: LivePlan = {
      npc: "苏绾", verb: "talk", target: "林舟", why: "她想问清渡口那件事到底怎么办", line: "",
      effect: { kind: "relation", level: 2 },
    };
    const la = lastActOf(p, 12);
    expect(la.round).toBe(12);
    expect(la.line).toContain("苏绾");
    expect(la.line).toContain("——");
  });
});
