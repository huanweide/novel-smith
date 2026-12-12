import { describe, it, expect } from "vitest";
import {
  buildRejectHint,
  callStableJson,
  checkCharacterDossier,
  checkPlot,
  checkWorldEntries,
  sampleOf,
  temperatureAt,
} from "./stable-json";

describe("temperatureAt —— 温度阶梯", () => {
  it("第一次 0.2，之后每次 +0.13", () => {
    expect(temperatureAt(0)).toBe(0.2);
    expect(temperatureAt(1)).toBe(0.33);
    expect(temperatureAt(2)).toBe(0.46);
  });
});

describe("buildRejectHint / sampleOf", () => {
  it("把上一版毛病与开头一起回灌", () => {
    const hint = buildRejectHint("entries 里没有一条含 title", "```json {\"a\":1} ```");
    expect(hint).toContain("entries 里没有一条含 title");
    expect(hint).toContain("```json");
    expect(hint).toContain("只输出一个 JSON 对象");
  });

  it("sampleOf 压成一行并截断", () => {
    expect(sampleOf("a\n\nb   c")).toBe("a b c");
    const long = sampleOf({ x: "字".repeat(400) }, 50);
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(51);
  });
});

describe("callStableJson —— 判据 + 重试 + 回灌", () => {
  it("第一次就合格：只调一次", async () => {
    const calls: number[] = [];
    const r = await callStableJson({
      call: async ({ temperature }) => {
        calls.push(temperature);
        return { entries: [{ title: "灰雾", content: "字".repeat(40) }] };
      },
      validate: checkWorldEntries,
    });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(r.tries).toBe(1);
  });

  it("第一次抛错（parse 挂了）→ 第二次成功，且第二次收到回灌提示", async () => {
    const hints: (string | undefined)[] = [];
    const temps: number[] = [];
    const r = await callStableJson({
      call: async ({ temperature, reject }) => {
        temps.push(temperature);
        hints.push(reject);
        if (temps.length === 1) throw new Error("Unexpected token ``` in JSON");
        return { entries: [{ title: "灰雾", content: "字".repeat(40) }] };
      },
      validate: checkWorldEntries,
    });
    expect(r.ok).toBe(true);
    expect(r.tries).toBe(2);
    expect(temps).toEqual([0.2, 0.33]);
    expect(hints[0]).toBeUndefined();
    expect(hints[1]).toContain("请求失败");
  });

  it("结构一直不成立：用尽次数后 ok:false，原因逐次记下", async () => {
    const r = await callStableJson({
      call: async () => ({ entries: [{ title: "x" }] }),
      validate: checkWorldEntries,
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("结构一直不成立，不该判合格");
    expect(r.tries).toBe(3);
    expect(r.reasons).toHaveLength(3);
    expect(r.reasons[0]).toContain("content");
  });

  it("attempts 可调，且不会超过上限", async () => {
    let n = 0;
    const r = await callStableJson({
      attempts: 1,
      call: async () => {
        n += 1;
        return {};
      },
      validate: checkWorldEntries,
    });
    expect(n).toBe(1);
    expect(r.ok).toBe(false);
  });
});

describe("checkCharacterDossier —— 角色档案判据", () => {
  it("三项全空判不合格（不写空壳）", () => {
    const v = checkCharacterDossier({ role: "protagonist", background: "", storyLine: "" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.why).toBe("no_content");
  });

  it("只有性格也算合格（有东西可落库）", () => {
    const v = checkCharacterDossier({ personality: { dominant: "嘴上服软，转身就去把事办了" } });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value.role).toBe("supporting");
      expect(v.value.personality.dominant).toContain("服软");
    }
  });

  it("字段归一：profile / personalityTags / speech 也能认", () => {
    const v = checkCharacterDossier({
      role: "antagonist",
      profile: "　　他是码头上最早起的那个人，十年前带着一条破船来的。",
      personalityTags: { main: "记仇，但从不写在脸上" },
      speech: { style: "话少，句尾爱带「吧」", examples: ["算了吧"] },
      relationships: [{ who: "老黄", rel: "旧识", detail: "当年一起挨过打" }],
    });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value.role).toBe("antagonist");
      expect(v.value.background).toContain("码头");
      expect(v.value.personality.dominant).toContain("记仇");
      expect(v.value.dialogueStyle.examples).toEqual(["算了吧"]);
      expect(v.value.relationships[0]).toEqual({ name: "老黄", relation: "旧识", note: "当年一起挨过打" });
    }
  });

  it("非法 role 落到 supporting，不整条丢弃", () => {
    const v = checkCharacterDossier({ role: "超级大反派", storyLine: "从码头少年做到船帮主事，最后把船凿了。" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.role).toBe("supporting");
  });
});

describe("checkWorldEntries —— 世界卡判据", () => {
  it("name/description 归一到 title/content（旧实现在这里整块跳过）", () => {
    const v = checkWorldEntries({
      entries: [{ name: "灰雾", description: "每年秋天从北边漫过来的一层雾，人在里头认不出方向。", category: "geography" }],
    });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value[0].title).toBe("灰雾");
      expect(v.value[0].category).toBe("geography");
      expect(v.value[0].keys).toEqual(["灰雾"]);
    }
  });

  it("空数组是合法答案，不重试", () => {
    const v = checkWorldEntries({ entries: [] });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value).toEqual([]);
  });

  it("内容过短或没有名字的条目被剔除；全剔除则不合格", () => {
    const v = checkWorldEntries({ entries: [{ title: "太短", content: "十几个字而已" }, { content: "字".repeat(60) }] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.why).toBe("no_entries");
  });

  it("未知 category 落到 culture，不丢条目", () => {
    const v = checkWorldEntries({ entries: [{ title: "船帮", content: "字".repeat(30), category: "帮派" }] });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value[0].category).toBe("culture");
  });
});

describe("checkPlot —— 剧情判据", () => {
  it("只有主线也算成", () => {
    const v = checkPlot({ mainline: "一个码头少年替人顶罪，最后把整条船帮凿沉。" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.volumes).toEqual([]);
  });

  it("只有分卷也算成", () => {
    const v = checkPlot({ volumes: [{ title: "第一卷 码头", summary: "少年顶罪入狱。" }] });
    expect(v.ok).toBe(true);
  });

  it("两者都空判不合格", () => {
    const v = checkPlot({ hooks: ["刀在哪"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.why).toBe("no_plot");
  });

  it("字段归一：lead / hero 也能认出主角名", () => {
    const v = checkPlot({ summary: "少年复仇。", lead: "林岫" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value.protagonist).toBe("林岫");
  });
});
