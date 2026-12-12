/**
 * 经历流判别测试（2026-11-23 P0-2）
 *
 * 判据：
 *   ① 客观第三人称、可读、不是 JSON（鬼谷踩过"记忆显示行为 JSON"）
 *   ② 写一份，靠 knownBy 表达信息差
 *   ③ Tier 按经历密度（零 notable = 无记忆）
 *   ④ 有上限，超出先走 minor（token 与存档都不能无限长）
 */
import { describe, it, expect } from "vitest";
import {
  appendEvent,
  buildMemoryBlock,
  eventsOf,
  memoryTierOf,
  normalizeNpcEvents,
  notableCountOf,
  renderMemoriesForPrompt,
  shouldSummarize,
  type NpcEvent,
} from "./world-memory";

const mk = (over: Partial<NpcEvent> = {}): NpcEvent => ({
  id: over.id || `ev-${Math.random().toString(36).slice(2, 8)}`,
  line: over.line || "某件事",
  kind: over.kind || "talk",
  who: over.who || ["陈伯"],
  round: over.round ?? 1,
  weight: over.weight || "minor",
  knownBy: over.knownBy || over.who || ["陈伯"],
});

describe("appendEvent：写一条经历", () => {
  it("谁也没写 knownBy 时，当事人都算知道", () => {
    const list = appendEvent([], {
      line: "陈伯在渡口把传音符给了林舟",
      kind: "talk",
      who: ["陈伯", "林舟"],
      round: 3,
      seed: 7,
    });
    expect(list).toHaveLength(1);
    expect(list[0].knownBy.sort()).toEqual(["林舟", "陈伯"].sort());
  });

  it("行文是客观第三人称，不含 JSON 花括号", () => {
    const list = appendEvent([], {
      line: "陈伯在断魂岭杀了黑风寨的哨探",
      kind: "fight",
      who: ["陈伯", "哨探"],
      round: 5,
      weight: "notable",
      seed: 3,
    });
    expect(list[0].line).not.toMatch(/[{}[\]]/);
    expect(list[0].line).toContain("陈伯");
  });

  it("空行/无当事人不写（脏数据不许进档）", () => {
    expect(appendEvent([], { line: "", kind: "talk", who: ["A"], round: 1 })).toHaveLength(0);
    expect(appendEvent([], { line: "有事", kind: "talk", who: [], round: 1 })).toHaveLength(0);
  });

  it("同一轮同序号重复调用不重复写（确定性 id）", () => {
    const once = appendEvent([], { line: "A 见了 B", kind: "meet", who: ["A", "B"], round: 2, seed: 11 });
    const twice = appendEvent(once, { line: "A 见了 B", kind: "meet", who: ["A", "B"], round: 2, seed: 11 });
    // 同 round+seed+序号 → 同 id → 跳过
    expect(twice).toHaveLength(1);
  });
});

describe("信息差：写一份，靠 knownBy 决定谁知道", () => {
  const secret = appendEvent([], {
    line: "陈伯在夜里把一卷旧宗门名册埋在了后山",
    kind: "talk",
    who: ["陈伯"],
    round: 4,
    weight: "notable",
    knownBy: ["陈伯"],
    seed: 9,
  });

  it("只有当事人查得到", () => {
    expect(eventsOf(secret, "陈伯")).toHaveLength(1);
    expect(eventsOf(secret, "林舟")).toHaveLength(0);
  });

  it("有人被告知后才查得到（传音即告知，靠调用方补 knownBy）", () => {
    const told: NpcEvent[] = [{ ...secret[0], knownBy: ["陈伯", "林舟"] }];
    expect(eventsOf(told, "林舟")).toHaveLength(1);
  });

  it("谁都不许看见别人的私事（信息不是共有的）", () => {
    expect(eventsOf(secret, "向庚")).toHaveLength(0);
  });
});

describe("memoryTierOf：按经历密度，不按身份", () => {
  it("零条 notable = 0 级（没记忆，不管他是谁）", () => {
    const list = Array.from({ length: 9 }, (_, i) => mk({ round: i, weight: "minor" }));
    expect(memoryTierOf(list, "陈伯")).toBe(0);
  });

  it("1~4 条 notable = 1 级（有经历，无长期记忆）", () => {
    const list = Array.from({ length: 3 }, (_, i) => mk({ round: i, weight: "notable" }));
    expect(memoryTierOf(list, "陈伯")).toBe(1);
  });

  it("≥5 条 notable = 2 级（值得跑长期记忆总结）", () => {
    const list = Array.from({ length: 5 }, (_, i) => mk({ round: i, weight: "notable" }));
    expect(memoryTierOf(list, "陈伯")).toBe(2);
  });

  it("只算他参与的（别人的 notable 不算到他头上）", () => {
    const list = [
      ...Array.from({ length: 6 }, (_, i) => mk({ round: i, weight: "notable", who: ["向庚"] })),
      mk({ weight: "notable", who: ["陈伯"] }),
    ];
    expect(notableCountOf(list, "陈伯")).toBe(1);
    expect(memoryTierOf(list, "陈伯")).toBe(1);
  });
});

describe("renderMemoriesForPrompt：给提示词时不堆条数", () => {
  it("只给 limit 条，且 notable 优先", () => {
    const list = [
      ...Array.from({ length: 12 }, (_, i) => mk({ round: i, weight: "minor", line: `琐事${i}` })),
      mk({ round: 3, weight: "notable", line: "我在渡口等了他一个时辰" }),
    ];
    const text = renderMemoriesForPrompt(list, "陈伯", 3);
    const lines = text.split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(text).toContain("我在渡口等了他一个时辰");
  });

  it("按轮次升序（模型读起来是一条时间线，不是倒序流水）", () => {
    const list = [
      mk({ round: 9, weight: "notable", line: "后来" }),
      mk({ round: 2, weight: "notable", line: "先" }),
    ];
    const lines = renderMemoriesForPrompt(list, "陈伯", 5).split("\n");
    expect(lines[0]).toContain("先");
    expect(lines[1]).toContain("后来");
  });

  it("没有经历时返回空串（不输出空标题）", () => {
    expect(renderMemoriesForPrompt([], "陈伯")).toBe("");
  });
});

describe("shouldSummarize：惰性，不每轮总结", () => {
  it("不到 2 级不总结", () => {
    const list = Array.from({ length: 3 }, (_, i) => mk({ round: i, weight: "notable" }));
    expect(shouldSummarize({ events: list, name: "陈伯" }).yes).toBe(false);
  });

  it("到 2 级但没攒够 3 条新的也不总结", () => {
    const list = Array.from({ length: 6 }, (_, i) => mk({ round: i, weight: "notable" }));
    expect(shouldSummarize({ events: list, name: "陈伯", lastSummarizedAt: 5 }).yes).toBe(false);
  });

  it("攒够 3 条才总结", () => {
    const list = Array.from({ length: 9 }, (_, i) => mk({ round: i, weight: "notable" }));
    expect(shouldSummarize({ events: list, name: "陈伯", lastSummarizedAt: 5 }).yes).toBe(true);
  });
});

describe("上限：存档不能无限长", () => {
  it("超出全局上限时，minor 先被裁掉，notable 留下", () => {
    let list: NpcEvent[] = [];
    for (let i = 0; i < 900; i++) {
      list = appendEvent(list, {
        line: `第 ${i} 件${i % 100 === 0 ? "大事" : "小事"}`,
        kind: "talk",
        who: ["陈伯"],
        round: i,
        weight: i % 100 === 0 ? "notable" : "minor",
        seed: i,
      });
    }
    expect(list.length).toBeLessThanOrEqual(800);
    // 大事不该被裁光
    expect(list.filter((e) => e.weight === "notable").length).toBeGreaterThan(0);
  });
});

describe("normalizeNpcEvents：读档容错", () => {
  it("丢掉非对象、空行、完全没人的记录", () => {
    const out = normalizeNpcEvents([
      null,
      "字符串",
      { line: "" },
      { line: "有人", who: [] },
      { line: "正常", who: ["A"], round: 2, kind: "talk", weight: "notable" },
    ] as unknown[]);
    expect(out).toHaveLength(1);
    expect(out[0].line).toBe("正常");
    expect(out[0].weight).toBe("notable");
  });

  it("id 重复只留一条", () => {
    const out = normalizeNpcEvents([
      { id: "x", line: "一", who: ["A"] },
      { id: "x", line: "二", who: ["A"] },
    ]);
    expect(out).toHaveLength(1);
  });

  it("knownBy 缺失时补成 who（老存档兼容）", () => {
    const out = normalizeNpcEvents([{ line: "旧事", who: ["A", "B"], round: 1 }]);
    expect(out[0].knownBy.sort()).toEqual(["A", "B"].sort());
  });
});

describe("buildMemoryBlock：三层记忆三档筛（token 可控的开关）", () => {
  const longTerm = "我这辈子只栽过一次，宗门被屠那夜我从后山走了。如今只剩四个人，两个是烧火的。";

  it("长期记忆全带，且排在最前", () => {
    const text = buildMemoryBlock({
      events: [], longTerm, name: "陈伯", viewer: "林舟", round: 10,
    });
    expect(text).toContain("宗门被屠那夜");
  });

  it("『你们之间』只取与对面那人相关的最近 3 条", () => {
    const events = Array.from({ length: 8 }, (_, i) => mk({
      round: i, who: ["陈伯", "林舟"], knownBy: ["陈伯", "林舟"], line: `和林舟的第${i}件事`,
    }));
    const text = buildMemoryBlock({ events, name: "陈伯", viewer: "林舟", round: 10 });
    const withLines = text.split("【你们之间】")[1]?.split("【")[0] || "";
    expect((withLines.match(/^- /gm) || []).length).toBe(3);
    // 取的是最近的（round 5/6/7）
    expect(withLines).toContain("第7件事");
  });

  it("他自己最近的 notable 单独一档（用来主动提起）", () => {
    const events = [
      mk({ round: 3, who: ["陈伯"], knownBy: ["陈伯"], weight: "notable", line: "我回了一趟旧址" }),
      mk({ round: 4, who: ["陈伯"], knownBy: ["陈伯"], weight: "minor", line: "琐事" }),
    ];
    const text = buildMemoryBlock({ events, name: "陈伯", viewer: "林舟", round: 10 });
    expect(text).toContain("他最近经历过的");
    expect(text).toContain("我回了一趟旧址");
  });

  it("同一条经历不会在两个档里重复出现", () => {
    const events = [mk({ round: 5, who: ["陈伯", "林舟"], knownBy: ["陈伯"], weight: "notable", line: "渡口那次" })];
    const text = buildMemoryBlock({ events, name: "陈伯", viewer: "林舟", round: 10 });
    expect((text.match(/渡口那次/g) || []).length).toBe(1);
  });

  it("关键判据：30 轮 60 条经历也只带 400 字以内", () => {
    const events = Array.from({ length: 60 }, (_, i) => mk({
      round: i,
      who: ["陈伯", "林舟", "向庚", "卢九"], knownBy: ["陈伯"],
      weight: i % 3 === 0 ? "notable" : "minor",
      line: `第${i}件经历过的事，写得不短，大约二十来个字的描述`,
    }));
    const text = buildMemoryBlock({ events, longTerm, name: "陈伯", viewer: "林舟", present: ["向庚", "卢九"], round: 30 });
    expect(text.length).toBeLessThanOrEqual(401);
  });

  it("什么都没有时返回空串（不留空标题）", () => {
    expect(buildMemoryBlock({ events: [], name: "陈伯", viewer: "林舟", round: 1 })).toBe("");
  });

  it("信息差：别人知道而他不该知道的，不进他的记忆块", () => {
    const events = [mk({ who: ["卢九"], knownBy: ["卢九"], weight: "notable", line: "卢九的私事" })];
    const text = buildMemoryBlock({ events, name: "陈伯", viewer: "林舟", round: 5 });
    expect(text).not.toContain("卢九的私事");
  });
});

describe("接线闸门：经历流真的接进聊天与存档", () => {
  const root = require("path").resolve(__dirname, "../../..");
  const r = (p: string) => require("fs").readFileSync(require("path").join(root, p), "utf8");

  it("聊天结束写一条经历（他跟你谈过话要留下）", () => {
    const src = r("src/app/api/game/world/chat/route.ts");
    expect(src).toMatch(/appendEvent/);
    expect(src).toMatch(/kind: "talk"/);
  });

  it("聊天 system 装配三层记忆", () => {
    const src = r("src/app/api/game/world/chat/route.ts");
    expect(src).toMatch(/buildMemoryBlock/);
  });

  it("社交成功写一条经历（客观第三人称用 res.log.text）", () => {
    const src = r("src/app/api/game/world/social/route.ts");
    expect(src).toMatch(/appendEv/);
    expect(src).toMatch(/kindOfSocialVerb/);
  });

  it("extensions 存得下 npcEvents（normalize 与 serialize 都有）", () => {
    const src = r("src/core/game/session-extensions.ts");
    expect((src.match(/normalizeNpcEvents/g) || []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("UI 接线：记忆页签与只读接口", () => {
  const root = require("path").resolve(__dirname, "../../..");
  const r = (p: string) => require("fs").readFileSync(require("path").join(root, p), "utf8");

  it("人物卡有「记忆」页签", () => {
    const src = r("src/components/game/saga/PersonPanel.tsx");
    expect(src).toMatch(/key: "memory", label: "记忆"/);
    expect(src).toMatch(/tab === "memory"/);
  });

  it("记忆页有空态文案（鬼谷踩过：空态弹白框）", () => {
    const src = r("src/components/game/saga/PersonPanel.tsx");
    expect(src).toMatch(/还没有值得记的事/);
  });

  it("只读接口存在且不写库不调模型", () => {
    const src = r("src/app/api/game/world/memory/route.ts");
    expect(src).toMatch(/eventsOf/);
    expect(src).not.toMatch(/completeText|chatStream/);
    expect(src).not.toMatch(/gameSession\.update/);
  });

  /**
   * 长期记忆改成只读（2026-11-30 用户令「只保留 LLM 的」）。
   * 原来这条断言钉的是"能手改"——现在方向反了：模型写、人只看。
   */
  it("人物卡编辑区只展示长期记忆，不给手改", () => {
    const src = r("src/components/game/saga/CharacterSheetPanel.tsx");
    expect(src).toMatch(/form\.memory/);
    expect(src).not.toMatch(/set\(\{ memory:/);
    expect(src).toContain("不可手改");
  });
});
