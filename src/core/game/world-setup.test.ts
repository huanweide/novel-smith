/**
 * 游戏模式「先设定再进去」的判据测试（v3.1.172）
 *
 * 用户原话：「你的开局太草率了……不是莫名其妙就直接开始的」「可以去写自己的世界观和事例故事」。
 * 这里钉两条：
 *  ① 门槛——没有世界、没有一段发生过的事，就不许开局；
 *  ② 事例故事必须同时到达开场提示词与世界书（只写一处＝另一处读不到，本项目反复踩过）。
 */
import { describe, it, expect } from "vitest";
import type { AdoptedItem } from "@/core/explore/types";
import {
  WORLD_SETUP_LABELS,
  WORLD_SETUP_PROMPTS,
  WORLD_SETUP_PURPOSES,
  WORLD_SETUP_STEPS,
  buildSagaPayload,
  detectIntents,
  inferCardStep,
  mapOutlineToAdopted,
  normalizeAdoptedSteps,
  primaryIntent,
  setupReadiness,
} from "./world-setup";

const item = (step: AdoptedItem["step"], title: string, content: string): AdoptedItem => ({
  id: `${step}-${title}`,
  step,
  title,
  content,
  timestamp: 1,
});

const WORLD = [
  item("opening", "乱葬岗药铺", "铺子开在乱葬岗旁，只给死人抓药"),
  item("worldview", "收名字的规矩", "抓药收真名，被收的人从世上被抹掉"),
  item("power_system", "名字的分量", "名字越重，药越灵，代价越大"),
];

describe("① 开局门槛", () => {
  it("什么都没有不许开局", () => {
    expect(setupReadiness([]).ready).toBe(false);
  });

  it("只有世界没有事例故事不许开局", () => {
    expect(setupReadiness(WORLD).ready).toBe(false);
  });

  it("有世界 + 事例故事 + 至少 3 条，才开放开局", () => {
    const r = setupReadiness([...WORLD, item("plot_thread", "三年前那场病", "三年前掌柜收了一个孩子的名字，整条街都忘了他")]);
    expect(r).toMatchObject({ count: 4, hasWorld: true, hasStory: true, ready: true });
  });

  it("事例故事写在自由补充里也算（别卡死玩家的表达方式）", () => {
    const r = setupReadiness([...WORLD, item("free_talk", "旧账本", "账本上有一个被划掉的名字")]);
    expect(r.ready).toBe(true);
  });
});

describe("② 事例故事必须同时到达开场与世界书", () => {
  const story = item("plot_thread", "三年前那场病", "三年前掌柜收了一个孩子的名字，第二天整条街都忘了他");
  const payload = buildSagaPayload([...WORLD, story], { title: "乱葬岗药铺" });

  it("进 synopsis（开场提示词读这里）", () => {
    expect(payload.synopsis).toContain("三年前那场病");
    expect(payload.synopsis).toContain("整条街都忘了他");
  });

  it("进 lore（长期世界书读这里）", () => {
    expect(payload.lore.some((l) => l.content.includes("整条街都忘了他"))).toBe(true);
  });

  it("进首章章纲——开场就照这件事写", () => {
    expect(payload.outline).toContain("三年前那场病");
  });

  it("角色卡带玩家扮演的人", () => {
    const p = buildSagaPayload([...WORLD, story, item("protagonist", "伙计·阿槐", "在铺子里长大的伙计")], {});
    expect(p.playAsName).toBe("阿槐");
    expect(p.characters[0].background).toContain("伙计");
  });

  it("没给名字就退到默认，不让创建接口 400", () => {
    expect(buildSagaPayload([]).title).toBe("未命名世界");
  });

  it("人物卡即使被路由到力量步骤，也能通过 kind 找回扮演者并入册", () => {
    const shen = {
      ...item("power_system", "主角沈砚：外门杂役与古镜持有者", "十七岁，青岚宗外门杂役，炼气三层，擅长辨认草药。"),
      kind: "character" as const,
      name: "沈砚",
      role: "青岚宗外门杂役·炼气三层",
    };
    const payload = buildSagaPayload([...WORLD, story, shen], {});
    expect(inferCardStep(shen)).toBe("protagonist");
    expect(payload.playAsName).toBe("沈砚");
    expect(payload.characters.some((c) => c.name === "沈砚" && c.role === "玩家扮演")).toBe(true);
  });

  it("主角步骤里 NPC 排在前面，也优先选明确标记为玩家扮演的人", () => {
    const npc = {
      ...item("protagonist", "苏晚晴：盗袋受伤的散修", "左肩受伤，被周恒追杀。"),
      kind: "character" as const,
      name: "苏晚晴",
      role: "散修·炼气七层",
    };
    const player = {
      ...item("protagonist", "沈砚：青岚宗杂役", "炼气三层，擅长草药。"),
      kind: "character" as const,
      name: "沈砚",
      role: "玩家扮演",
    };
    const payload = buildSagaPayload([...WORLD, story, npc, player], {});
    expect(payload.playAsName).toBe("沈砚");
    expect(payload.characters[0]).toMatchObject({ name: "沈砚", role: "玩家扮演" });
  });

  it("手选扮演卡优先于自动识别的主角标记", () => {
    const marked = {
      ...item("protagonist", "沈砚", "玩家扮演的杂役。"),
      kind: "character" as const,
      name: "沈砚",
      role: "玩家扮演",
    };
    const picked = {
      ...item("protagonist", "苏晚晴", "本次由玩家扮演苏晚晴。"),
      kind: "character" as const,
      name: "苏晚晴",
      role: "玩家扮演",
    };
    const payload = buildSagaPayload([...WORLD, story, marked, picked], { playAsCardId: picked.id });
    expect(payload.playAsName).toBe("苏晚晴");
  });

  it("手动填写扮演者会补一张角色卡，避免有名字却没有 persona 档案", () => {
    const payload = buildSagaPayload([...WORLD, story], { playAsName: "沈砚" });
    expect(payload.playAsName).toBe("沈砚");
    expect(payload.characters[0]).toMatchObject({ name: "沈砚", role: "玩家扮演" });
  });

  it("故事卡按 kind/category 回到事例故事，世界基调卡不会从 rules 丢失", () => {
    const old = { ...item("power_system", "黑风林追杀旧事", "周恒追苏晚晴入林。"), kind: "story" as const };
    const opening = item("opening", "清冷修仙", "灵气稀缺，宗门控制灵脉。");
    const normalized = normalizeAdoptedSteps([old, opening]);
    expect(normalized[0].step).toBe("plot_thread");
    const payload = buildSagaPayload(normalized, {});
    expect(payload.outline).toContain("黑风林追杀旧事");
    expect(payload.lore.some((l) => l.content.includes("灵气稀缺"))).toBe(true);
  });
});

describe("③ 游戏口径覆盖所有步骤（不能有漏网的小说话术）", () => {
  it("每一步都有游戏专属名称与至少一条引导", () => {
    for (const s of WORLD_SETUP_STEPS) {
      expect(WORLD_SETUP_LABELS[s]).toBeTruthy();
      expect(WORLD_SETUP_PROMPTS[s].length).toBeGreaterThan(0);
    }
  });

  it("关键步骤确实是游戏口径，不是小说章纲口径", () => {
    expect(WORLD_SETUP_LABELS.plot_thread).toBe("事例故事");
    expect(WORLD_SETUP_LABELS.protagonist).toBe("你扮演谁");
    expect(WORLD_SETUP_LABELS.power_system).toBe("力量与代价");
    expect(WORLD_SETUP_PROMPTS.plot_thread[0]).toContain("已经发生过");
  });
});

describe("④ 讨论有目的、前后有依赖", () => {
  const idx = (s: AdoptedItem["step"]) => WORLD_SETUP_STEPS.indexOf(s);

  it("先有地方才谈势力，先有力量的代价才写事例故事，先有旧事才问你是谁", () => {
    expect(idx("opening")).toBeLessThan(idx("worldview"));
    expect(idx("map")).toBeLessThan(idx("factions"));
    expect(idx("factions")).toBeLessThan(idx("power_system"));
    expect(idx("power_system")).toBeLessThan(idx("plot_thread"));
    expect(idx("plot_thread")).toBeLessThan(idx("protagonist"));
    expect(idx("protagonist")).toBeLessThan(idx("core_conflict"));
    expect(idx("currency")).toBe(-1);
  });

  it("每一步都有「为什么聊」和「对后面故事的帮助」，不是光秃秃一个题名", () => {
    for (const s of WORLD_SETUP_STEPS) {
      const p = WORLD_SETUP_PURPOSES[s];
      expect(p.why.length).toBeGreaterThan(12);
      expect(p.helps.length).toBeGreaterThan(12);
      expect(p.example.length).toBeGreaterThan(5);
    }
  });

  it("事例故事说清了它是风格参考，而不是让模型照抄", () => {
    const p = WORLD_SETUP_PURPOSES.plot_thread;
    expect(p.why).toContain("样例");
    expect(p.helps).toContain("参考");
    expect(p.helps).toContain("不照抄");
  });
});

describe("⑤ 意图路由：一句话问多件事，卡片不能贴错步骤", () => {
  it("战斗/域界/反转归到力量与代价，不是当前停在哪一步", () => {
    expect(primaryIntent("域界展开是无量空册，极之卡反转卡术怎么算", "worldview")).toBe("power_system");
  });

  it("角色卡归到「你扮演谁」，事例故事归到「事例故事」", () => {
    expect(primaryIntent("给我三张角色卡", "opening")).toBe("protagonist");
    expect(primaryIntent("写一段已经发生过的旧事", "map")).toBe("plot_thread");
  });

  it("一次问三件事能识别出多个意图", () => {
    const intents = detectIntents("给我世界观、角色卡和战斗体系，还要地理据点");
    expect(intents).toContain("worldview");
    expect(intents).toContain("protagonist");
    expect(intents).toContain("power_system");
    expect(intents).toContain("map");
  });

  it("大纲解析结果按内容归位，角色进角色卡、梗概进事例故事", () => {
    const cards = mapOutlineToAdopted({
      characters: [{ name: "沈观澜", role: "镇武司提点", background: "夜查隐者" }],
      loreEntries: [
        { title: "镇国司铭牌", content: "皇朝用铭牌锁武林" },
        { title: "叠势十三式", content: "前十二式叠加到第十三式" },
      ],
      plotOutline: "三年前霜降，王老实换名救子",
    });
    expect(cards.find((c) => c.title === "沈观澜")?.step).toBe("protagonist");
    expect(cards.find((c) => c.title === "镇国司铭牌")?.step).toBe("factions");
    expect(cards.find((c) => c.title === "叠势十三式")?.step).toBe("power_system");
    expect(cards.find((c) => c.title === "事例故事 · 大纲梗概")?.step).toBe("plot_thread");
  });
});

describe("⑥ 反馈话语不跳步：听用户的，别被词带跑", () => {
  it("否掉上一批 / 要求换一批时贴在用户当前那一步，不因里面的词乱跳", () => {
    expect(primaryIntent("这几张不满意，别黑深长", "power_system")).toBe("power_system");
    expect(primaryIntent("换一批，三张侧重不同", "map")).toBe("map");
    expect(primaryIntent("再给几个，别强迫你的逻辑", "factions")).toBe("factions");
  });

  it("真正的新话题仍然归位", () => {
    expect(primaryIntent("说说这个世界的势力分布", "opening")).toBe("factions");
    expect(primaryIntent("域界展开是无量空册", "opening")).toBe("power_system");
  });
});
