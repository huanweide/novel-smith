import { describe, it, expect } from "vitest";
import {
  buildWorldPush, toNarrativeView, toEchoes, canContact, resolveSkin,
  collectTimeClues, WORLD_SKINS,
  type RawTurn, type WorldPushInput,
} from "./world-simulation";

const dirtyTurn: RawTurn = {
  round: 3,
  playerAction: "摸两包干粮",
  narrative: "你把手伸向柜台，指尖刚碰到粗布，她便抬了眼。",
  attemptLabel: "本轮未落定",
  attemptNote: "手悬在半空",
  attemptHint: "事情还能继续",
  inspectBrief: "只看得见表象",
  youLines: ["「干粮」进了背包（×2）"],
  worldLines: ["三更酒馆的柜台少了一包东西"],
  timeLine: "时　一刻　第二日 · 午",
};

const LEGACY_KEYS = [
  "youLines", "worldLines", "timeLine", "attemptLabel",
  "attemptNote", "attemptHint", "inspectBrief",
];

describe("正文 / 系统态分离（判别测试）", () => {
  it("旧渲染把系统态整块塞进正文 → 不满足干净契约（baseline 必红）；新正文视图只留三样（candidate 必绿）", () => {
    const legacyPayload = { ...dirtyTurn }; // 旧行为：整个 turn 直接交给正文渲染
    const assertClean = (payload: object) => {
      expect(Object.keys(payload).sort()).toEqual(["narrative", "playerAction", "round"]);
      expect(LEGACY_KEYS.some((k) => k in payload)).toBe(false);
    };
    expect(() => assertClean(legacyPayload)).toThrow();           // 旧版确实脏
    expect(() => assertClean(toNarrativeView(dirtyTurn))).not.toThrow(); // 新版干净
  });

  it("搬走不等于丢掉：系统态全数进了回声区，字段没被吞", () => {
    const echoes = toEchoes(dirtyTurn);
    expect(echoes.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["you", "world", "time", "attempt", "inspect"])
    );
    expect(echoes.some((e) => e.text.includes("干粮"))).toBe(true);
    expect(echoes.every((e) => e.round === 3)).toBe(true);
  });

  it("「做了什么」与「落没落定」是两条：内容不同就都在，内容相同就去重", () => {
    // 内容不同：youLines 只说做了什么，回执单独一条，不能被吞。
    const diff = toEchoes({ ...dirtyTurn, youLines: ["已得手"] });
    expect(diff.filter((e) => e.kind === "attempt" && e.text.includes("本轮未落定"))).toHaveLength(1);
    expect(diff.some((e) => e.kind === "you" && e.text === "已得手")).toBe(true);

    // 内容相同：生产端把回执也塞进了 youLines，此时只留一条（真机一屏出现两条一样的话）。
    const same = toEchoes({ ...dirtyTurn, youLines: ["本轮未落定：话到嘴边"] });
    expect(same.filter((e) => e.text.includes("本轮未落定"))).toHaveLength(1);

    const noYou = toEchoes({ ...dirtyTurn, youLines: undefined });
    expect(noYou.some((e) => e.text.includes("本轮未落定"))).toBe(true);
  });

  it("空轮不产生任何系统态行", () => {
    expect(toEchoes({ round: 1, playerAction: "", narrative: "风过。" })).toEqual([]);
  });
});

describe("社交门槛（用户：接受或者知道了之后才能私信 / 传音 / 群聊）", () => {
  it("知道即可，不必两边都齐", () => {
    expect(canContact({ known: true, accepted: false, channelOpen: true }).allowed).toBe(true);
    expect(canContact({ known: false, accepted: true, channelOpen: true }).allowed).toBe(true);
  });

  it("既不认识也没应允 → 拦下并给得出人话理由", () => {
    const r = canContact({ known: false, accepted: false, channelOpen: true });
    expect(r.allowed).toBe(false);
    expect(r.reason.length).toBeGreaterThan(0);
  });

  it("世界观没这条通道 → 拦下，不硬造微信", () => {
    expect(canContact({ known: true, accepted: true, channelOpen: false }).allowed).toBe(false);
  });
});

describe("世界观字形（纯声明，不带世界常识）", () => {
  it("现代＝微信式提示，修仙＝传音 / 阵盘，且各自稳定", () => {
    expect(resolveSkin("modern").privateLabel).toBe("私聊");
    expect(resolveSkin("modern").groupLabel).toBe("群聊");
    expect(resolveSkin("xianxia").privateLabel).toBe("传音");
    expect(resolveSkin("xianxia").groupLabel).toBe("阵盘");
    expect(resolveSkin("xianxia")).toEqual(resolveSkin("xianxia"));
    expect(WORLD_SKINS.scifi.groupLabel).toBe("公共频道");
  });

  it("未知世界观回退到中性字形，远程通道默认不开", () => {
    const s = resolveSkin("不存在的题材");
    expect(s.genre).toBe("other");
    expect(s.remoteEnabled).toBe(false);
  });

  it("字形表里没有任何时间 / 距离 / 昼夜判定词（引擎不许带世界常识）", () => {
    const all = JSON.stringify(WORLD_SKINS);
    expect(all).not.toMatch(/不能|夜里|必须|距离|睡觉|关门/);
  });
});

describe("时间：只罗列叙事里出现过的说法，不推算", () => {
  it("500 年前跳到今年，两种说法都收下，不排成时间轴、不换算成第 N 日", () => {
    const clues = collectTimeClues([
      "五百年前那场大战之后，山门就封了。",
      "今年开春，山门外又来了人。",
    ]);
    expect(clues).toContain("五百年前");
    expect(clues).toContain("今年");
    expect(clues.every((c) => !/第[0-9]+日/.test(c))).toBe(true);
  });

  it("没有时间词的正文不硬编时间", () => {
    expect(collectTimeClues(["她抬了抬眼。"])).toEqual([]);
  });
});

describe("世界推演是对已有轮次的确定性投影", () => {
  const input: WorldPushInput = {
    turns: [
      { ...dirtyTurn, round: 1 },
      { ...dirtyTurn, round: 2, worldLines: ["东市有人盘下一间铺子"] },
      { ...dirtyTurn, round: 3, worldLines: ["三更酒馆换了掌柜"] },
      { ...dirtyTurn, round: 4, worldLines: ["三更酒馆后院起了争执"] },
      { ...dirtyTurn, round: 5, worldLines: ["三更酒馆的争执惊动了巡夜的人"] },
    ],
    places: { current: "三更酒馆", known: ["三更酒馆", "东市"], visits: { 三更酒馆: 3, 东市: 1 } },
    knownPeople: ["苏绾", "陈伯", "店小二"],
    peopleByPlace: { 三更酒馆: ["苏绾", "陈伯"], 东市: ["店小二"] },
    genre: "xianxia",
    seed: 7,
  };

  it("同一份输入两次 → 逐字段全等（刷新可重算、回放可核对）", () => {
    expect(JSON.stringify(buildWorldPush(input))).toBe(JSON.stringify(buildWorldPush(input)));
  });

  it("recorded 是已记录轮次数，不是「第 N 日」", () => {
    const v = buildWorldPush(input);
    expect(v.recorded).toBe(5);
    expect(JSON.stringify(v)).not.toMatch(/第[0-9]+日/);
  });

  it("每条事件都能指到来源轮次，且默认是局部事件、不广而告之", () => {
    const v = buildWorldPush(input);
    expect(v.events.length).toBe(5);
    expect(v.events.every((e) => e.round >= 1 && e.source === "turn")).toBe(true);
    expect(v.events.every((e) => e.scope === "local")).toBe(true);
    // 三更酒馆的事，知情范围里不该出现只在东市的人
    const tavern = v.events.filter((e) => e.place === "三更酒馆");
    expect(tavern.length).toBeGreaterThan(0);
    expect(tavern.every((e) => !e.audience.includes("店小二"))).toBe(true);
  });

  it("故事线从事例里长出来：一条事例够不上主线，聚多了才升主线", () => {
    const one = buildWorldPush({ ...input, turns: input.turns.slice(0, 1) });
    expect(one.threads.some((t) => t.kind === "incident")).toBe(true);
    const many = buildWorldPush(input);
    expect(many.threads.some((t) => t.kind === "main" || t.kind === "side")).toBe(true);
    expect(many.threads.every((t) => t.evidenceRounds.length > 0)).toBe(true);
  });

  it("没有事实就没有内容：不编事件、不编故事线、不编聊天", () => {
    const v = buildWorldPush({ turns: [{ round: 1, playerAction: "", narrative: "风过。" }] });
    expect(v.events).toEqual([]);
    expect(v.threads).toEqual([]);
    expect(v.messages).toEqual([]);
    expect(v.notice).toContain("不会自己往正文里塞字");
  });

  it("没有已知人物 / 没有远程通道 → 不凭空冒出私聊群聊", () => {
    expect(buildWorldPush({ ...input, knownPeople: [] }).messages).toEqual([]);
    expect(buildWorldPush({ ...input, remoteEnabled: false }).messages).toEqual([]);
  });

  it("往来只围绕已发生的事，且字形随世界观变（修仙用传音 / 阵盘，不出现微信字样）", () => {
    const v = buildWorldPush(input);
    expect(v.messages.length).toBeGreaterThan(0);
    expect(v.messages.every((m) => m.text.includes("「"))).toBe(true);
    expect(v.messages.every((m) => !m.form.includes("微信"))).toBe(true);
    expect(v.messages.some((m) => m.initiatedBy === "npc")).toBe(true);
  });

  it("换 seed 只影响往来是否冒头，不动事件与故事线（世界事实不随随机数变）", () => {
    const a = buildWorldPush({ ...input, seed: 1 });
    const b = buildWorldPush({ ...input, seed: 999 });
    expect(a.events).toEqual(b.events);
    expect(a.threads).toEqual(b.threads);
  });

  it("观察点：选了某地就只看此地，且切换观察点不改任何状态", () => {
    const v = buildWorldPush({ ...input, focusPlace: "东市" });
    expect(v.events.every((e) => e.place === "东市" || e.scope === "global")).toBe(true);
    const all = buildWorldPush(input);
    expect(all.events.length).toBeGreaterThan(v.events.length);
    expect(all.events).toEqual(buildWorldPush({ ...input, focusPlace: "" }).events);
  });
});
