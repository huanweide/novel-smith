import { describe, it, expect } from "vitest";
import { formatStyleDescription, formatStyleSpec } from "./style-spec";

/**
 * 文风规格渲染——2026-12-12 用户实测打回。
 *
 * 创意工坊预设「双生写手·Atri&Deach」的 content 是完整 JSON：
 *   avgSentenceLength 20 / shortSentenceRatio 0.4 / longSentenceRatio 0.12 /
 *   dialogueRatio 0.35 / descriptionRatio 0.3 / actionRatio 0.28 /
 *   innerThoughtRatio 0.18 / tonalMarkers{warmth .45, modernRatio .75, ...} /
 *   lexicalFeatures{modernRatio .8, termDensity .4, idiomsDensity .25}
 * 但正文只吃到了 styleDescription 那一百来字，其余十项全丢——用户问
 * 「为什么文风是这样，原文应该很长的 JSON」。
 * 这些断言就是钉住「每一项都要变成可执行的指令」。
 */

/** 与真实预设一字不差的规格（取自 /api/presets?type=style 的 content） */
const REAL_CARD = {
  styleDescription:
    "双生写手 Atri&Deach 文风：直接有力、清晰锐利、干净利落、凝练精准，不拖泥带水。行文偏现代、短句为主、节奏明快，对话与动作驱动，少用冗长心理独白与形容词堆砌。",
  povType: "third_person_limited",
  avgSentenceLength: 20,
  shortSentenceRatio: 0.4,
  longSentenceRatio: 0.12,
  dialogueRatio: 0.35,
  descriptionRatio: 0.3,
  actionRatio: 0.28,
  innerThoughtRatio: 0.18,
  tonalMarkers: { classicalRatio: 0.25, modernRatio: 0.75, coldness: 0.15, tragedy: 0.2, warmth: 0.45 },
  lexicalFeatures: { classicalRatio: 0.2, modernRatio: 0.8, termDensity: 0.4, idiomsDensity: 0.25 },
};

describe("formatStyleSpec —— 十二项规格都要变成指令", () => {
  const text = formatStyleSpec(REAL_CARD);

  it("平均句长带数字，并说明该怎么断句", () => {
    expect(text).toContain("平均 20 字");
    expect(text).toContain("短句");
  });

  it("短句 / 长句占比进提示词（旧实现整项丢失）", () => {
    expect(text).toContain("短句约占 40%");
    expect(text).toContain("长句约占 12%");
  });

  it("叙事配比四项齐全", () => {
    expect(text).toContain("对话 35%");
    expect(text).toContain("描写 30%");
    expect(text).toContain("动作 28%");
    expect(text).toContain("内心 18%");
  });

  it("视角翻成中文，不把 third_person_limited 原样丢给模型", () => {
    expect(text).toContain("第三人称限知");
    expect(text).not.toContain("third_person_limited");
  });

  it("语气键名中文化（模型看不懂 warmth 是什么）", () => {
    expect(text).toContain("暖 45%");
    expect(text).toContain("现代感 75%");
    expect(text).not.toContain("warmth(");
  });

  it("词汇特征也进（旧实现丢失 lexicalFeatures）", () => {
    expect(text).toContain("现代词 80%");
    expect(text).toContain("术语密度 40%");
    expect(text).toContain("成语密度 25%");
  });

  it("写成命令而不是参数清单：开头明确「要体现在句子里」", () => {
    expect(text).toContain("要体现在句子里");
    expect(text.startsWith("以下是")).toBe(true);
  });

  it("低于阈值的语气项不凑数（coldness 15% 不报）", () => {
    expect(text).not.toContain("冷 15%");
  });

  it("空卡 / 空对象 → 空串（不产生空标题）", () => {
    expect(formatStyleSpec(null)).toBe("");
    expect(formatStyleSpec({})).toBe("");
  });

  it("只有描述没有量化 → 不出规格块（定性说明由 formatStyleDescription 负责）", () => {
    expect(formatStyleSpec({ styleDescription: "短句为主" })).toBe("");
  });
});

describe("formatStyleDescription", () => {
  it("取描述原文并去空白", () => {
    expect(formatStyleDescription({ styleDescription: "  短句为主  " })).toBe("短句为主");
    expect(formatStyleDescription({ styleDescription: "" })).toBe("");
    expect(formatStyleDescription(null)).toBe("");
  });
});

// ── 自定义提示词条目（2026-12-12 用户令：可传入 JSON，也可普通提示词）──
import {
  normalizeCustomStyleEntries,
  parseStylePayload,
  renderCustomStyleEntry,
  renderEntryBody,
} from "./style-spec";

describe("parseStylePayload —— JSON 与普通提示词都收", () => {
  it("工坊 content JSON（含文风卡字段）→ 认成文风规格", () => {
    const r = parseStylePayload(JSON.stringify(REAL_CARD));
    expect(r.kind).toBe("json");
    expect(r.card?.avgSentenceLength).toBe(20);
  });

  it("带 ```json 围栏也认（作者习惯这么粘）", () => {
    const r = parseStylePayload("```json\n" + JSON.stringify(REAL_CARD) + "\n```");
    expect(r.kind).toBe("json");
  });

  it("别的形状的 JSON：取出 text 字段当普通提示词，并说明", () => {
    const r = parseStylePayload('{"text":"每段不超过三句。","title":"x"}');
    expect(r.kind).toBe("text");
    expect(r.note).toContain("text");
    expect(r.note).toContain("普通提示词");
  });

  it("纯文本原样当提示词", () => {
    const r = parseStylePayload("对白短，不写心理活动。");
    expect(r.kind).toBe("text");
  });

  it("坏 JSON 不报错，退回普通提示词并说明", () => {
    const r = parseStylePayload('{"styleDescription": "断在这里');
    expect(r.kind).toBe("text");
    expect(r.note).toContain("解析失败");
  });

  it("空输入 → empty", () => {
    expect(parseStylePayload("   ").kind).toBe("empty");
  });
});

describe("renderCustomStyleEntry —— 标题只是标签", () => {
  it("JSON 条目渲染成规格 + 描述，标题原样", () => {
    const block = renderCustomStyleEntry({
      id: "1", title: "双生写手", layer: "system", raw: JSON.stringify(REAL_CARD),
    });
    expect(block.startsWith("【双生写手】")).toBe(true);
    expect(block).toContain("平均 20 字");
    expect(block).toContain("短句为主");
  });

  it("普通提示词条目原样进块", () => {
    const block = renderCustomStyleEntry({
      id: "2", title: "我的要求", layer: "depth0", raw: "每段不超过三句。",
    });
    expect(block).toBe("【我的要求】\n每段不超过三句。");
  });

  it("空正文的条目不产出空块", () => {
    expect(renderCustomStyleEntry({ id: "3", title: "空的", layer: "system", raw: "   " })).toBe("");
    expect(renderEntryBody({ id: "4", title: "", layer: "system", raw: "{}" })).toBe("");
  });
});

describe("normalizeCustomStyleEntries —— 白名单与封顶", () => {
  it("脏条目丢弃、层级归位、标题兜底", () => {
    const list = normalizeCustomStyleEntries([
      { id: "a", title: " 好 ", layer: "depth9", raw: " 写短句 " },
      { title: "", layer: "depth1", raw: "无标题也算" },
      { raw: "" },
      null,
      "字符串",
    ]);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({ id: "a", title: "好", layer: "system", raw: "写短句" });
    expect(list[1]!.title).toBe("自定义提示词");
    expect(list[1]!.layer).toBe("depth1");
  });

  it("最多 12 条（再多会挤垮正文预算）", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ title: `t${i}`, raw: `内容 ${i}` }));
    expect(normalizeCustomStyleEntries(many)).toHaveLength(12);
  });
});
