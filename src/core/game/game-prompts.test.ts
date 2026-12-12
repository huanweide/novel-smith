import { describe, it, expect } from "vitest";
import {
  parseGameOutput,
  buildMemorySummary,
  buildActionPrompt,
  buildGameSystemPrompt,
  buildPersonaContract,
  buildPersonaRoundAnchor,
  isConfrontationalAction,
  rollTier,
  buildRollDirective,
  cleanOwnerTag,
  sanitizeGameNarrative,
} from "./game-prompts";
import { syncRound } from "./narrative/sync";
import { buildNarrativeContext } from "./narrative/context";
import { writeEnvelope } from "./narrative/ledger";
import { readNarrative } from "./narrative/ledger";
import { causalityOnly } from "./session-extensions";
import type { GameActionInput, GameSessionContext } from "./types";

// 验证游戏模式「背包物品归属」解析：CI| 格式带归属者字段。
describe("游戏正文清洗", () => {
  it("删除孤立 think 闭合标签与完整思考块", () => {
    expect(sanitizeGameNarrative("前段。</think>后段。")).toBe("前段。后段。");
    expect(sanitizeGameNarrative("前段。<think>草稿</think>后段。")).toBe("前段。后段。");
  });
  it("parseGameOutput 落库正文不含 think 标签", () => {
    const out = parseGameOutput("你站起来。</think>你走向洞口。");
    expect(out.narrative).not.toContain("think");
    expect(out.narrative).toContain("你走向洞口");
  });
  it("FAMILY 双修标记被解析且从正文清除，不报告怀孕结果", () => {
    const out = parseGameOutput([
      "灯下两人相对而坐。",
      "FAMILY|dual|completed|苏晚晴",
      "【情节进度：8%】",
      "RESULT|未定|这一步还在继续",
      "BEAT|两人独处调息",
    ].join("\n"));
    expect(out.familyMarks).toEqual([{ kind: "dual", outcome: "completed", target: "苏晚晴" }]);
    expect(out.narrative).toContain("灯下两人相对而坐");
    expect(out.narrative).not.toContain("FAMILY|");
  });
});

describe("parseGameOutput —— 背包物品归属", () => {
  const raw = `huanweide握紧龙髓石，目光扫过潮痕尽头。
===角色物品变动===
CI|获得|龙髓石|1|huanweide
CI|获得|黑金怀表|2
CI|消耗|破损的地图|1
===新实体===
NE|周远征|公安局长|追寻龙陨真相
【情节进度：35%】
1. 追查怀表来源
2. 返回龙骨滩`;

  const r = parseGameOutput(raw);

  it("解析出三个物品变动且归属正确", () => {
    expect(r.itemChanges.length).toBe(3);
  });

  it("带归属者的物品记录 owner（operation 已归一化为英文枚举）", () => {
    const dragon = r.itemChanges.find((c) => c.name === "龙髓石");
    expect(dragon).toBeDefined();
    expect(dragon?.operation).toBe("gain");
    expect(dragon?.quantity).toBe(1);
    expect(dragon?.owner).toBe("huanweide");
  });

  it("未填归属者时 owner 为 undefined（UI 默认显示「主角」）", () => {
    const watch = r.itemChanges.find((c) => c.name === "黑金怀表");
    expect(watch?.owner).toBeUndefined();
    expect(watch?.quantity).toBe(2);
  });

  it("消耗操作也被正确解析（operation 归一化为 consume）", () => {
    const consumed = r.itemChanges.find((c) => c.name === "破损的地图");
    expect(consumed?.operation).toBe("consume");
    expect(consumed?.quantity).toBe(1);
  });

  it("新实体与情节进度一并解析", () => {
    expect(r.newEntities.find((e) => e.name === "周远征")?.type).toBe("公安局长");
    expect(r.plotProgress).toBe(35);
  });
});

// ─── P1 万物可交互：转移/损坏标记 + 暗线（谎言与伪装）────────────
describe("parseGameOutput —— 转移/损坏/暗线（P1）", () => {
  it("转移与损坏标记解析为 transfer/damage，归属字段=新归属者", () => {
    const r = parseGameOutput(
      `老陈把钱包递了过来。\n===角色物品变动===\nCI|转移|神秘钱包|1|主角\nCI|损坏|铁剑|1|李尘\n===新实体===\n`
    );
    const tf = r.itemChanges.find((c) => c.name === "神秘钱包");
    expect(tf?.operation).toBe("transfer");
    expect(tf?.owner).toBe("主角");
    const dm = r.itemChanges.find((c) => c.name === "铁剑");
    expect(dm?.operation).toBe("damage");
    expect(dm?.owner).toBe("李尘");
  });

  it("TRICK 暗线解析为 newTricks，且暗线区块绝不残留在 narrative 里（玩家不可见）", () => {
    const r = parseGameOutput(
      `他拍了拍胸口：「钥匙在我身上，放心。」\n1. 跟他走\n===暗线===\nTRICK|书房钥匙|陈伯|空盒子，钥匙早被他儿子拿走了\n`
    );
    expect(r.newTricks.length).toBe(1);
    expect(r.newTricks[0]).toMatchObject({ name: "书房钥匙", owner: "陈伯", truth: "空盒子，钥匙早被他儿子拿走了" });
    expect(r.narrative).not.toContain("暗线");
    expect(r.narrative).not.toContain("TRICK");
    expect(r.narrative).not.toContain("空盒子");
  });

  it("没有暗线区块时 newTricks 为空数组（向后兼容）", () => {
    const r = parseGameOutput(`普通叙事。\n1. 选项\n`);
    expect(r.newTricks).toEqual([]);
  });

  it("REVEAL 销账：真相已揭露时解析出 newReveals（引擎从暗账移除，避免重复揭露）", () => {
    const r = parseGameOutput(
      `盒子打开——空的。陈伯的钥匙根本不存在。\n1. 追问陈伯\n===暗线===\nREVEAL|书房钥匙|陈伯\n`
    );
    expect(r.newReveals).toEqual([{ name: "书房钥匙", owner: "陈伯" }]);
    expect(r.narrative).not.toContain("REVEAL");
  });
});

// 验证游戏模式「操作中文→英文归一化」：AI 产出中文操作，解析器统一映射为英文枚举，
// 使引擎/前端/开局路由的 gain/consume/equip/discard 比较全部生效（阿游 P0）。
describe("parseGameOutput —— 操作中文→英文归一化（阿游 P0）", () => {
  const cases: Array<{ ci: string; op: string; name: string }> = [
    { ci: "CI|获得|怀表|1", op: "gain", name: "怀表" },
    { ci: "CI|消耗|药水|2", op: "consume", name: "药水" },
    { ci: "CI|装备|长剑|1", op: "equip", name: "长剑" },
    { ci: "CI|丢弃|破盾|1", op: "discard", name: "破盾" },
  ];

  for (const { ci, op, name } of cases) {
    it(`解析 ${ci} → operation=${op}`, () => {
      const r = parseGameOutput(`叙事继续。\n===角色物品变动===\n${ci}\n===新实体===\n`);
      expect(r.itemChanges.length).toBe(1);
      expect(r.itemChanges[0].operation).toBe(op);
      expect(r.itemChanges[0].name).toBe(name);
    });
  }

  it("中文数量被解析为阿拉伯数字（CI|获得|怀表|二 → quantity=2）", () => {
    const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|获得|怀表|二\n===新实体===\n`);
    expect(r.itemChanges.length).toBe(1);
    expect(r.itemChanges[0].operation).toBe("gain");
    expect(r.itemChanges[0].quantity).toBe(2);
  });

  it("物品名为空时（CI|获得|）跳过空名，不落库空物品", () => {
    const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|获得|\n===新实体===\n`);
    expect(r.itemChanges.length).toBe(0);
  });

  it("未知操作保留原值（如 CI|熔化|宝物|1 → operation=熔化）", () => {
    const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|熔化|宝物|1\n===新实体===\n`);
    expect(r.itemChanges.length).toBe(1);
    expect(r.itemChanges[0].operation).toBe("熔化");
  });
});

// 验证游戏模式「同义动词归一化」（阿游 N3）：模型常用同义词，应映射为对应英文枚举，
// 避免透传到 applyItemChanges 后四个分支无一命中、物品被静默丢弃。
describe("parseGameOutput —— 同义动词归一化（阿游 N3）", () => {
  const cases: Array<{ ci: string; op: string }> = [
    { ci: "CI|拾取|龙髓石|1", op: "gain" },
    { ci: "CI|捡到|金币|5", op: "gain" },
    { ci: "CI|取得|钥匙|1", op: "gain" },
    { ci: "CI|获取|符纸|3", op: "gain" },
    { ci: "CI|拾起|玉佩|1", op: "gain" },
    { ci: "CI|使用|药水|1", op: "consume" },
    { ci: "CI|服用|丹药|1", op: "consume" },
    { ci: "CI|吃掉|干粮|1", op: "consume" },
    { ci: "CI|饮用|泉水|1", op: "consume" },
    { ci: "CI|佩戴|戒指|1", op: "equip" },
    { ci: "CI|穿上|铠甲|1", op: "equip" },
    { ci: "CI|丢掉|破靴|1", op: "discard" },
    { ci: "CI|扔掉|烂绳|1", op: "discard" },
    { ci: "CI|弃置|废铁|1", op: "discard" },
  ];

  for (const { ci, op } of cases) {
    it(`解析 ${ci} → operation=${op}`, () => {
      const r = parseGameOutput(`叙事。\n===角色物品变动===\n${ci}\n===新实体===\n`);
      expect(r.itemChanges.length).toBe(1);
      expect(r.itemChanges[0].operation).toBe(op);
    });
  }

  it("带归属者的同义动词仍正常解析（CI|拾取|灵剑|1|李尘 → gain + 李尘）", () => {
    const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|拾取|灵剑|1|李尘\n===新实体===\n`);
    expect(r.itemChanges.length).toBe(1);
    expect(r.itemChanges[0].operation).toBe("gain");
    expect(r.itemChanges[0].owner).toBe("李尘");
  });
});

// 验证游戏模式「中文复合数字解析」：十二/二十/一百零五 等不应落默认 1（阿游 P1）。
describe("parseGameOutput —— 中文复合数字（阿游 P1）", () => {
  const cases: Array<[string, number]> = [
    ["十二", 12],
    ["二十", 20],
    ["三十", 30],
    ["十一", 11],
    ["二十五", 25],
    ["九十九", 99],
    ["一百", 100],
    ["一百零五", 105],
    ["一百二十", 120],
    ["十", 10],
    ["两", 2],
  ];

  for (const [cn, num] of cases) {
    it(`CI|获得|丹药|${cn} → quantity=${num}`, () => {
      const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|获得|丹药|${cn}\n===新实体===\n`);
      expect(r.itemChanges.length).toBe(1);
      expect(r.itemChanges[0].operation).toBe("gain");
      expect(r.itemChanges[0].quantity).toBe(num);
    });
  }

  it("无法解析的串（英文混合/乱码）默认按 1 处理", () => {
    const r = parseGameOutput(`叙事。\n===角色物品变动===\nCI|获得|丹药|abc\n===新实体===\n`);
    expect(r.itemChanges.length).toBe(1);
    expect(r.itemChanges[0].quantity).toBe(1);
  });
});

// 验证游戏模式「Round12 A4 同义动词补全」：消费/卸下/损毁/流转类同义词归一，消告警且不污染背包。
describe("parseGameOutput —— Round12 A4 同义动词补全", () => {
  const cases: Array<{ ci: string; op: string }> = [
    { ci: "CI|吃|馒头|1", op: "consume" },
    { ci: "CI|喝|泉水|1", op: "consume" },
    { ci: "CI|食|干粮|1", op: "consume" },
    { ci: "CI|进食|肉脯|1", op: "consume" },
    { ci: "CI|吸|烟|1", op: "consume" },
    { ci: "CI|饮|酒|1", op: "consume" },
    { ci: "CI|摘下|面具|1", op: "unequip" },
    { ci: "CI|摘掉|头盔|1", op: "unequip" },
    { ci: "CI|除下|手套|1", op: "unequip" },
    { ci: "CI|破坏|木门|1", op: "destroy" },
    { ci: "CI|砸碎|花瓶|1", op: "destroy" },
    { ci: "CI|摔碎|玉佩|1", op: "destroy" },
    { ci: "CI|烧毁|书信|1", op: "destroy" },
    { ci: "CI|焚毁|卷轴|1", op: "destroy" },
    { ci: "CI|炸毁|营寨|1", op: "destroy" },
    { ci: "CI|出售|宝物|1", op: "skip" },
    { ci: "CI|售卖|灵药|1", op: "skip" },
    { ci: "CI|卖出|旧剑|1", op: "skip" },
    { ci: "CI|交换|情报|1", op: "skip" },
    { ci: "CI|交易|货物|1", op: "skip" },
  ];

  for (const { ci, op } of cases) {
    it(`解析 ${ci} → operation=${op}`, () => {
      const r = parseGameOutput(`叙事。\n===角色物品变动===\n${ci}\n===新实体===\n`);
      expect(r.itemChanges.length).toBe(1);
      expect(r.itemChanges[0].operation).toBe(op);
    });
  }
});

// 验证 IMP-022「跨轮次记忆摘要」：长游戏（>6 轮）早期实体/关键决策不丢失。
// buildMemorySummary 仅从持久化的 ctx.entities / ctx.items / previousTurns 提取，
// 不改动 historySection 截断逻辑。
describe("buildMemorySummary —— 跨轮次记忆摘要（IMP-022）", () => {
  // 造一个 8 轮的长局：前 2 轮会掉出 historySection 的「最近 6 轮」。
  const turns = Array.from({ length: 8 }, (_, i) => ({
    round: i + 1,
    playerAction: `玩家在第${i + 1}轮的决定`,
    narrative: `第${i + 1}轮叙事内容`,
  }));

  // 早期实体（角色/势力/功法/地点）—— 模拟跨全部轮次合并去重后的结果。
  const ctx: GameSessionContext = {
    bookName: "测试书",
    chapterTitle: "第一章",
    outline: null,
    existingContent: null,
    characters: [],
    worldLore: [],
    previousTurns: turns,
    entities: [
      { name: "李尘", type: "角色", description: "主角" },
      { name: "黑风寨", type: "势力", description: "反派据点" },
      { name: "青云诀", type: "功法", description: "绝世功法" },
      { name: "断魂崖", type: "地点", description: "险地" },
    ],
    items: [
      { name: "玄铁剑", quantity: 1, category: "equipment", source: "开局", acquiredRound: 1 },
      { name: "疗伤丹", quantity: 3, category: "consumable", source: "拾取", acquiredRound: 2, owner: "李尘" },
    ],
    currentRound: 8,
    totalWords: 3000,
    maxWords: 5000,
    plotProgress: 60,
  };

  const summary = buildMemorySummary(ctx);

  it("注入跨轮次记忆摘要块（置于 historySection 之前）", () => {
    expect(summary).toContain("## 跨轮次记忆摘要");
  });

  it("列出全部持久实体（含掉出最近 6 轮的早期实体）", () => {
    expect(summary).toContain("李尘(角色)");
    expect(summary).toContain("黑风寨(势力)");
    expect(summary).toContain("青云诀(功法)");
    expect(summary).toContain("断魂崖(地点)");
  });

  /**
   * 背包不在摘要里重复列（2026-11-30 晚）。
   *
   * 提示词里已有「随身物品总账（谁的身上有什么）」，按人分组带归属；
   * 摘要再列一遍就是同一件事两个版本——用户说的"记忆负担"，
   * 大头不是字多，是两条口径。
   */
  it("不重复列背包（由随身物品总账负责）", () => {
    expect(summary).not.toContain("关键物品");
    expect(summary).not.toContain("玄铁剑");
  });

  it("回填掉出最近 6 轮的早期正文走向（第1、2轮）", () => {
    expect(summary).toContain("早期正文走向（只读正文，不从作者指令复述）：");
    expect(summary).toContain("第1轮：第1轮叙事内容");
    expect(summary).toContain("第2轮：第2轮叙事内容");
    // 最近 6 轮（第3~8轮）不应出现在摘要里（已在 historySection 呈现）
    expect(summary).not.toContain("第8轮：第8轮叙事内容");
  });

  it("无实体/无物品/无早期决策时返回空串（不污染短局 prompt）", () => {
    const empty = buildMemorySummary({
      ...ctx,
      entities: [],
      items: [],
      previousTurns: turns.slice(-6), // 全部落在最近 6 轮内
    });
    expect(empty).toBe("");
  });
});

// 目标指定（阿游 R-目标）：玩家指定交互对象时注入【行动目标】头部。
describe("buildActionPrompt —— 目标指定", () => {
  const base: GameActionInput = {
    sessionId: "s1",
    actionType: "dialogue",
    actionText: "对话",
  };

  it("有 target 时在 prompt 头部注入【行动目标】", () => {
    const p = buildActionPrompt({ ...base, target: "林振山" });
    expect(p).toContain("【行动目标】本次行动针对：林振山");
    expect(p).toContain("【对话】");
    // 目标注入必须在行动模板之前
    expect(p.indexOf("【行动目标】")).toBeLessThan(p.indexOf("【对话】"));
  });

  it("无 target / 空白 target 时不注入", () => {
    expect(buildActionPrompt({ ...base })).not.toContain("【行动目标】");
    expect(buildActionPrompt({ ...base, target: "   " })).not.toContain("【行动目标】");
  });

  it("target 与自定义文本同时存在：两者都保留", () => {
    const p = buildActionPrompt({ ...base, actionType: "custom", actionText: "质问钥匙来历", target: "林振山" });
    expect(p).toContain("【行动目标】本次行动针对：林振山");
    expect(p).toContain("质问钥匙来历");
  });

  it("target 与承接选项前缀共存：目标在最前", () => {
    const p = buildActionPrompt({ ...base, selectedOption: 2, selectedOptionText: "追问老头", target: "老头" });
    expect(p.indexOf("【行动目标】")).toBeLessThan(p.indexOf("（承接上一轮"));
  });
});

// 视角契约（P0-3 扮演任意角色）：三重防歧义之①②
describe("buildPersonaContract —— 扮演视角契约", () => {
  const p = { name: "林振山", role: "antagonist", briefDescription: "赌场老板，守了十年秘密", otherNames: ["林舟", "林晚", "林振山"] };

  it("契约块置顶声明双方扮演边界", () => {
    const c = buildPersonaContract(p);
    expect(c).toContain("【视角契约");
    expect(c).toContain("玩家扮演：**林振山**");
    expect(c).toContain("除 林振山 外的一切角色");
    expect(c).toContain("玩家的每一次输入都是给 林振山 的 **作者指令**");
    expect(c).toContain("不得替 林振山 自由行动");
  });

  it("otherNames 过滤扮演者自身", () => {
    const c = buildPersonaContract(p);
    expect(c).toContain("林舟、林晚");
    expect(c).not.toContain("林舟、林晚、林振山");
  });

  it("轮锚每轮重申视角", () => {
    const a = buildPersonaRoundAnchor("林振山");
    expect(a).toContain("玩家继续扮演 林振山");
    expect(a).toContain("本轮作者指令");
    expect(a).toContain("在本轮正文里兑现一次");
  });
});

// Roll 检定（P0-4 跑团模式）：骰在 LLM 前、AI 只演不判
describe("isConfrontationalAction / rollTier —— 检定判定", () => {
  it("combat 恒为对抗；观察/休息/选项永不骰", () => {
    expect(isConfrontationalAction("combat", "")).toBe(true);
    expect(isConfrontationalAction("observe", "偷袭")).toBe(false);
    expect(isConfrontationalAction("rest", "偷袭")).toBe(false);
    expect(isConfrontationalAction("option", "偷袭")).toBe(false);
  });

  it("自定义行动按关键词命中对抗", () => {
    expect(isConfrontationalAction("custom", "偷袭老头")).toBe(true);
    expect(isConfrontationalAction("custom", "说服他交出钥匙")).toBe(true);
    expect(isConfrontationalAction("custom", "仔细环顾四周")).toBe(false);
    expect(isConfrontationalAction("dialogue", "和老陈聊天")).toBe(false);
  });

  it("d100 五档边界正确", () => {
    expect(rollTier(1).key).toBe("critical_fail");
    expect(rollTier(5).key).toBe("critical_fail");
    expect(rollTier(6).key).toBe("fail");
    expect(rollTier(40).key).toBe("fail");
    expect(rollTier(41).key).toBe("partial");
    expect(rollTier(75).key).toBe("partial");
    expect(rollTier(76).key).toBe("success");
    expect(rollTier(95).key).toBe("success");
    expect(rollTier(96).key).toBe("critical_success");
    expect(rollTier(100).key).toBe("critical_success");
  });

  it("检定约束块只裁事件大方向、不把结果钉成结局（尝试律 2026-11-15 / 事件级 2026-12-05）", () => {
    const d = buildRollDirective(87, rollTier(87));
    expect(d).toContain("d100 = 87");
    expect(d).toContain("成功");
    // 旧文案「既定结果，必须如实演绎」正是黑箱源头：骰子一掷，整件事结局钉死。
    expect(d).not.toContain("既定结果");
    expect(d).not.toContain("必须如实演绎");
    // 判的是整件事的大方向，不是某句台词；本轮只推进第一个真实反应
    expect(d).toContain("大方向");
    expect(d).toContain("第一个真实反应");
    expect(d).toContain("不要一步办完");
  });
});

// 叙事系统移植：账本要真的进提示词（不是只画在左抽屉里），且信封不破坏因果读取。
describe("叙事账本注入提示词 · 协同闭环", () => {
  const baseCtx: GameSessionContext = {
    bookName: "测试书", chapterTitle: "第一章", outline: null, existingContent: null,
    characters: [], worldLore: [], previousTurns: [], entities: [], items: [],
    currentRound: 1, totalWords: 0, maxWords: 3000, plotProgress: 5,
  };

  it("叙事上下文原样注入，占位符被替换、不残留", () => {
    const r = syncRound(null, {
      round: 1, chapterIndex: 0, chapterTitle: "第一章", totalChapters: 1,
      narrative: "林舟推开木门。", playerAction: "推门",
      newEntities: [{ name: "青云宗", type: "faction", description: "山门大派" }],
      gainedItems: [], titles: [],
      plantedSeeds: [{ id: "cs_1", type: "羁绊", subject: "老陈", description: "当年欠他一条命", plantedRound: 1, triggered: false }],
      triggeredSeeds: [],
    });
    const context = buildNarrativeContext(r.ledger, { chapterIndex: 0, totalChapters: 1 });
    const prompt = buildGameSystemPrompt({ ...baseCtx, narrativeContext: context });
    // 2026-11-29：因果与伏笔合成一段（原来「## 待收伏笔」与「## 因果脉络」是相邻两段同义话）
    expect(prompt).toContain("## 因果与伏笔");
    expect(prompt).not.toContain("## 待收伏笔");
    expect(prompt).toContain("老陈");
    expect(prompt).toContain("## 故事线");
    expect(prompt).not.toContain("{narrativeSection}");
    expect(prompt).not.toContain("## 因果脉络");
  });

  it("不传上下文时该段为空，模板其它内容不受影响", () => {
    const prompt = buildGameSystemPrompt(baseCtx);
    expect(prompt).not.toContain("{narrativeSection}");
    expect(prompt).toContain("## 写作风格要求");
  });

  it("信封写回后 causalityOnly 仍读到因果种子（零迁移不破坏跨章继承）", () => {
    const seeds = [{ id: "cs_1", type: "羁绊", subject: "老陈", description: "当年欠他一条命", plantedRound: 1, triggered: false }];
    const r = syncRound(null, {
      round: 1, chapterIndex: 0, chapterTitle: "第一章", totalChapters: 1,
      narrative: "林舟推门。", playerAction: "推门", newEntities: [], gainedItems: [], titles: [],
      plantedSeeds: [], triggeredSeeds: [],
    });
    const env = writeEnvelope(seeds, seeds, r.ledger);
    expect(causalityOnly(env)).toHaveLength(1);
    expect(readNarrative(env).version).toBe(1);
  });
});

// 关系上下文注入（2026-11-14 用户需求）：好感账本与「定义关系」要真的进提示词——
// 此前 relations 只写不读，玩家把好感刷到 +40，AI 依旧按陌生人演。
describe("关系上下文注入 · 好感与定义关系", () => {
  const base: GameSessionContext = {
    bookName: "测试书", chapterTitle: "第一章", outline: null, existingContent: null,
    characters: [], worldLore: [], previousTurns: [], entities: [], items: [],
    currentRound: 1, totalWords: 0, maxWords: 3000, plotProgress: 5,
  };

  it("好感现值与人话口径一起注入", () => {
    const prompt = buildGameSystemPrompt({
      ...base,
      characters: [{ name: "苏绾", role: "少东家", currentStatus: "alive", briefDescription: "", relationLevel: 40, relationReason: "不打不相识，他收了架势冲你一点头" }],
    });
    expect(prompt).toContain("好感 +40");
    expect(prompt).toContain("交情极深");
    expect(prompt).toContain("不打不相识");
  });

  it("玩家定义关系强制注入，且写明「不得偏离」", () => {
    const prompt = buildGameSystemPrompt({
      ...base,
      characters: [{ name: "苏绾", role: "少东家", currentStatus: "alive", briefDescription: "", relationNote: "我的同门师妹" }],
    });
    expect(prompt).toContain("玩家定义关系：「我的同门师妹」");
    expect(prompt).toContain("不得偏离");
  });

  it("负好感也有口径（结怨），没打过交道的角色不注入任何关系行", () => {
    const withEnemy = buildGameSystemPrompt({
      ...base,
      characters: [{ name: "黑衣人", role: "杀手", currentStatus: "alive", briefDescription: "", relationLevel: -45 }],
    });
    expect(withEnemy).toContain("好感 -45");
    expect(withEnemy).toContain("仇深似海");

    const clean = buildGameSystemPrompt({
      ...base,
      characters: [{ name: "路人", role: "平民", currentStatus: "alive", briefDescription: "" }],
    });
    expect(clean).not.toContain("好感");
    expect(clean).not.toContain("玩家定义关系");
  });
});

// 尝试律（2026-11-15）：解析层要能把「结果凭据」读出来，且绝不让它混进玩家看到的正文。
describe("尝试律 · RESULT| 解析与结算证据", () => {
  it("RESULT| 行被解析成结果档位，且不留在叙事正文里", () => {
    const r = parseGameOutput(
      "你伸手去够他袖口，指尖刚碰到布边，他忽然侧身。\n\n【情节进度：7%】\nRESULT|得手|铜牌落进掌心\n\n1. 收手赔笑\n2. 再试一次\n3. 换个话题"
    );
    expect(r.attempt.outcome).toBe("gained");
    expect(r.attempt.note).toContain("铜牌");
    expect(r.narrative).not.toContain("RESULT|");
    expect(r.narrative).toContain("指尖刚碰到布边");
  });

  it("没写 RESULT| 就是未定——解析器不会替模型宣布结果", () => {
    const r = parseGameOutput(
      "你刚要开口，门外传来脚步声。\n\n【情节进度：8%】\n\n1. 先不出声\n2. 迎上去\n3. 退到屏风后"
    );
    expect(r.attempt.outcome).toBe("undecided");
    expect(r.attempt.source).toBe("default");
  });

  it("提示词明确要求写尝试过程、默认不落定、失败非终局", () => {
    const prompt = buildGameSystemPrompt({
      bookName: "测试书", chapterTitle: "第一章", outline: null, existingContent: null,
      characters: [], worldLore: [], previousTurns: [], entities: [], items: [],
      currentRound: 1, totalWords: 0, maxWords: 3000, plotProgress: 5,
    });
    expect(prompt).toContain("尝试律");
    expect(prompt).toContain("默认不落定");
    expect(prompt).toContain("失败绝不是终局");
    expect(prompt).toContain("RESULT|未定");
    expect(prompt).toContain("每轮必须写一行");
    expect(prompt).not.toContain("必须如实演绎，不得更改");
  });
});

/**
 * 结构行解析加固（2026-11-27）。
 *
 * 真机实证：第一章跑满 3 轮、正文里全是临江渡/三更茶楼/苏问渠，
 * 落库却是 entities 0 / items 0。原因分两层：
 *   ① 提示词把标记写成"有则写、无则整段省略" → 模型整段省掉（已改硬）；
 *   ② 解析器用 `(?=\n\n|\n*$|===)` 切段 → **实体之间空一行，后面全丢**。
 * 这一组钉住第 ② 层：模型怎么排版都得收得到。
 */
describe("结构行解析 —— 排版不该吃掉账", () => {
  const body = "你走进三更茶楼，苏问渠递来一盏茶。";
  const options = "【情节进度：20%】\nRESULT|未定|刚坐下\n\n1. 问茶\n2. 上楼\n3. 走";

  it("实体之间空行不影响入账（旧正则在这里截断）", () => {
    const raw = `${body}\n${options}\n===新实体===
NE|苏问渠|角色|三更茶楼掌柜

NE|灰袍年轻人|角色|角落翻书

NE|三更茶楼|地点|临江渡二楼茶馆`;
    const out = parseGameOutput(raw);
    expect(out.newEntities.map((e) => e.name)).toEqual(["苏问渠", "灰袍年轻人", "三更茶楼"]);
  });

  it("条目带前导空格 / 全角空格也认", () => {
    const raw = `${body}\n${options}\n===新实体===
  NE|苏问渠|角色|掌柜
　NE|三更茶楼|地点|茶馆`;
    const out = parseGameOutput(raw);
    expect(out.newEntities.map((e) => e.name)).toEqual(["苏问渠", "三更茶楼"]);
  });

  it("物品变动同样：空行不截断，且「物品变动」这种省写法也认", () => {
    const raw = `${body}\n${options}\n===物品变动===
CI|获得|铜牌|1|主角

CI|消耗|热酒|1|主角`;
    const out = parseGameOutput(raw);
    expect(out.itemChanges.map((c) => `${c.operation}:${c.name}`)).toEqual([
      "gain:铜牌",
      "consume:热酒",
    ]);
  });

  it("三段连写时各收各的，不互相串味", () => {
    const raw = `${body}\n${options}\n===新实体===
NE|苏问渠|角色|掌柜
===角色物品变动===
CI|获得|铜牌|1
===暗线===
TRICK|铜牌|主角|空心的，里面什么都没有`;
    const out = parseGameOutput(raw);
    expect(out.newEntities.map((e) => e.name)).toEqual(["苏问渠"]);
    expect(out.itemChanges.map((c) => c.name)).toEqual(["铜牌"]);
  });

  it("提示词把「必写」写死了，不再留「有则写、无则省略」的口子", () => {
    const prompt = buildGameSystemPrompt({
      bookName: "测试书", chapterTitle: "第一章", outline: null, existingContent: null,
      characters: [], worldLore: [], previousTurns: [], entities: [], items: [],
      currentRound: 1, totalWords: 0, maxWords: 3000, plotProgress: 5,
    });
    expect(prompt).toContain("实体表（必写，不是可选）");
    expect(prompt).toContain("物品变动（必写，不是可选）");
    expect(prompt).toContain("===新实体===");
    expect(prompt).not.toContain("结构行有则写、无则整段省略");
    // 编号必须是连续的 1..15（乱编号会让模型把规则当成不同层级）
    const nums = (prompt.match(/^(\d+)\. /gm) || []).map((s) => parseInt(s, 10));
    const inRules = nums.filter((n) => n >= 1 && n <= 15);
    expect(new Set(inRules).size).toBe(15);
  });
});

/**
 * 归属清洗（2026-11-27）。
 *
 * 真机实证：模型输出
 *   `CI|获得|引路箭|1|主角（你看见了箭，但没有拔下来——这算"看见"，不算获得，此条删除）`
 * 第 5 段整串被当归属人存进 items.owner。后果是这件东西**既用不了也丢不掉**——
 * 使用/装备/转移全按 `name + owner` 匹配，「主角（…）」永远匹配不上「主角」。
 */
describe("cleanOwnerTag —— 归属段带解释要清掉", () => {
  it("括号里的解释整段砍掉，只留名字", () => {
    expect(cleanOwnerTag("主角（你看见了箭，但没有拔下来——这算“看见”，不算获得，此条删除）")).toBe("主角");
    expect(cleanOwnerTag("主角(只是看见)")).toBe("主角");
  });

  it("逗号/句号后面跟解释也砍掉", () => {
    expect(cleanOwnerTag("李尘，不算获得")).toBe("李尘");
    expect(cleanOwnerTag("苏问渠。此条删除")).toBe("苏问渠");
  });

  it("正常归属原样保留", () => {
    expect(cleanOwnerTag("主角")).toBe("主角");
    expect(cleanOwnerTag("裴无咎")).toBe("裴无咎");
  });

  it("空串 / 整段都是解释 / 超长串 → 不给归属（走默认主角）", () => {
    expect(cleanOwnerTag("")).toBeUndefined();
    expect(cleanOwnerTag("   ")).toBeUndefined();
    expect(cleanOwnerTag("这只是一段很长的说明文字用来测试长度上限是否生效")).toBeUndefined();
  });

  it("接线：解析 CI| 时真的走清洗", () => {
    const out = parseGameOutput([
      "你接过箭。",
      "【情节进度：10%】",
      "RESULT|得手|箭到手了",
      "",
      "1. 甲",
      "===角色物品变动===",
      "CI|获得|引路箭|1|主角（这算看见不算获得，此条删除）",
    ].join("\n"));
    expect(out.itemChanges[0].owner).toBe("主角");
  });
});

/**
 * `NE|` 类型写在前面时换回来（2026-11-30 真跑抓到）。
 *
 * 现场：模型写 `NE|角色|周掌柜|…`，解析按"名字在前"取，
 * 于是立出一张叫「角色」的卡，人物表里也多了个「角色」。
 */
describe("新实体：类型写反了要认出来", () => {
  const wrap = (line: string) => `正文一段。\n\n===新实体===\n${line}\n`;

  it("NE|角色|周掌柜 → 名字是周掌柜", () => {
    const r = parseGameOutput(wrap("NE|角色|周掌柜|县城里的账房"));
    expect(r.newEntities[0].name).toBe("周掌柜");
    expect(r.newEntities[0].type).toBe("角色");
  });

  it("正常顺序不动", () => {
    const r = parseGameOutput(wrap("NE|苏问渠|角色|三更茶楼的掌柜"));
    expect(r.newEntities[0].name).toBe("苏问渠");
    expect(r.newEntities[0].type).toBe("角色");
  });
});

/**
 * 玩家经历只许注入一次（2026-11-30 晚）。
 *
 * 现场：模板里有两个 `{playerExpSection}`，渲染出来那段话出现两次。
 * 这不仅是浪费 token——**同一句主观判断重复两遍就是强调**，
 * 而它恰恰是「他以为的、可能是错的」，越强调越容易被写成定论。
 */
describe("玩家经历：只注入一次", () => {
  const ctx: any = {
    bookName: "测试书",
    chapterTitle: "第一章",
    currentRound: 3,
    totalWords: 100,
    maxWords: 3000,
    plotProgress: "中段",
    narrativeMode: "first",
    playAsName: "沈观澜",
    memorySection: "<<章纲区块>>",
    playerExpSection: "<<玩家经历区块>>",
    previousTurns: [],
    entities: [],
    items: [],
    characters: [],
    worldLore: [],
    cardNames: [],
    worldFacts: [],
    causalitySeeds: [],
    declaredFacts: [],
    goals: [],
  };

  it("渲染后只出现一次（模板里有两个占位符就是 bug）", () => {
    const out = buildGameSystemPrompt(ctx);
    expect(out.split("<<玩家经历区块>>").length - 1).toBe(1);
  });

  it("章纲区块也只出现一次", () => {
    const out = buildGameSystemPrompt(ctx);
    expect(out.split("<<章纲区块>>").length - 1).toBe(1);
  });

  it("没有经历时整段消失，不留空标题", () => {
    const out = buildGameSystemPrompt({ ...ctx, playerExpSection: "" });
    expect(out).not.toContain("你自己记下的");
  });
});
