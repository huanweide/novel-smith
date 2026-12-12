import { describe, it, expect } from "vitest";
import {
  STYLE_CHANNELS,
  STYLE_PRESETS,
  STYLE_TEXT_LIMIT,
  STYLE_TOTAL_LIMIT,
  buildStyleBlock,
  buildStyleBlocks,
  channelsForAction,
  countGameStyle,
  describeApplied,
  isGameStyleEmpty,
  normalizeGameStyle,
  stripStyleBlocks,
} from "./style-channels";

describe("normalizeGameStyle —— 只收白名单四通道", () => {
  it("四个通道都收，顺序无关", () => {
    const cfg = normalizeGameStyle({
      attack: "猛",
      defense: "稳",
      dialogue: "短",
      narrative: "冷",
    });
    expect(cfg).toEqual({ attack: "猛", defense: "稳", dialogue: "短", narrative: "冷" });
  });

  it("表外字段一律不认（防新字段落库即丢的反向：脏字段不许进库）", () => {
    const cfg = normalizeGameStyle({ attack: "猛", hacker: "注入", __proto__: "x" });
    expect(Object.keys(cfg)).toEqual(["attack"]);
  });

  it("单段截到 300 字", () => {
    const cfg = normalizeGameStyle({ attack: "打".repeat(500) });
    expect(cfg.attack!.length).toBe(STYLE_TEXT_LIMIT);
  });

  it("全空 / 非对象 → {}（空配置不占注入预算）", () => {
    expect(normalizeGameStyle({ attack: "   ", defense: "" })).toEqual({});
    expect(normalizeGameStyle(null)).toEqual({});
    expect(normalizeGameStyle("attack=猛")).toEqual({});
  });

  it("总预算 1200 字封顶，超了后面的通道不再收", () => {
    const cfg = normalizeGameStyle({
      narrative: "甲".repeat(300),
      attack: "乙".repeat(300),
      defense: "丙".repeat(300),
      dialogue: "丁".repeat(300),
    });
    const total = STYLE_CHANNELS.reduce((n, c) => n + (cfg[c]?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(STYLE_TOTAL_LIMIT);
  });
});

describe("buildStyleBlocks —— 只注入有内容的，applied 是真实拼进去的", () => {
  it("只设了攻防 → 只出两段，applied 准确", () => {
    const r = buildStyleBlocks({ attack: "招式写实", defense: "写承受" }, ["attack", "defense", "narrative"]);
    expect(r.applied).toEqual(["attack", "defense"]);
    expect(r.text).toContain("【文风·攻势");
    expect(r.text).toContain("【文风·守势");
    expect(r.text).not.toContain("正文叙事");
  });

  it("配置为空 → 一个字都不注入（不许出现空标题段）", () => {
    const r = buildStyleBlocks({}, ["attack", "defense"]);
    expect(r.text).toBe("");
    expect(r.applied).toEqual([]);
  });

  it("块内必须带三条限定：只管笔法 / 不改剧情判定 / 不补事实", () => {
    const b = buildStyleBlock("attack", "招式写实");
    expect(b).toContain("只管这一类描写的笔法");
    expect(b).toContain("不改剧情走向、不改判定结果");
    expect(b).toContain("原文没有的事实不许补");
  });

  it("通道名写进块头：模型要知道自己在改哪一块", () => {
    expect(buildStyleBlock("defense", "写承受")).toContain("【文风·守势");
    expect(buildStyleBlock("dialogue", "短句")).toContain("【文风·对话语气");
  });
});

describe("stripStyleBlocks —— 幂等剥离，不碰别的内容", () => {
  it("剥掉文风块，保留前后文", () => {
    const src = ["【世界观】灰江在城西。", buildStyleBlock("attack", "招式写实"), "【本轮】他拔剑。"].join("\n\n");
    const out = stripStyleBlocks(src);
    expect(out).toContain("【世界观】灰江在城西。");
    expect(out).toContain("【本轮】他拔剑。");
    expect(out).not.toContain("【文风·");
    expect(out).not.toContain("【文风止】");
  });

  it("跑两遍结果一致（幂等）", () => {
    const once = stripStyleBlocks(buildStyleBlock("attack", "写实"));
    expect(stripStyleBlocks(once)).toBe(once);
  });

  it("没有标记时原文不动", () => {
    const src = "只有正文，没有文风。";
    expect(stripStyleBlocks(src)).toBe(src);
  });
});

describe("channelsForAction —— 战斗一定攻防同时带", () => {
  it("combat → 攻 + 防（一轮里双方各出手一次）", () => {
    expect(channelsForAction("combat")).toEqual(["attack", "defense"]);
  });

  it("dialogue → 对话语气", () => {
    expect(channelsForAction("dialogue")).toEqual(["dialogue"]);
  });

  it("自定义输入里明说动手 → 也按交锋给笔法", () => {
    expect(channelsForAction("custom", "我一刀劈过去")).toEqual(["attack", "defense"]);
    expect(channelsForAction("custom", "侧身格挡")).toEqual(["attack", "defense"]);
  });

  it("其余行动 → 正文叙事", () => {
    expect(channelsForAction("observe", "看看四周")).toEqual(["narrative"]);
    expect(channelsForAction("pass", "")).toEqual(["narrative"]);
  });
});

describe("面板监测与预设", () => {
  it("describeApplied 报出真正注入的通道", () => {
    expect(describeApplied(["attack", "defense"])).toBe("已注入：攻势 · 守势");
    expect(describeApplied([])).toContain("没有文风注入");
  });

  it("count / isEmpty 判定一致", () => {
    expect(isGameStyleEmpty({})).toBe(true);
    expect(countGameStyle({ attack: "猛" })).toBe(1);
    expect(countGameStyle({ attack: "   " } as any)).toBe(0);
  });

  it("四通道都有预设，每套都有名有文，且不超单段上限", () => {
    for (const ch of STYLE_CHANNELS) {
      const list = STYLE_PRESETS[ch];
      expect(list.length).toBeGreaterThanOrEqual(2);
      for (const p of list) {
        expect(p.name.trim().length).toBeGreaterThan(0);
        expect(p.text.trim().length).toBeGreaterThan(8);
        expect(p.text.length).toBeLessThanOrEqual(STYLE_TEXT_LIMIT);
      }
      const ids = list.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
