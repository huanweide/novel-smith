import { describe, it, expect } from "vitest";
import {
  gatherCharacterEvidence,
  gatherPlotEvidence,
  gatherWorldEvidence,
  isNameAsSubject,
  mentionCountFromBackground,
  sectionTitlesOf,
} from "./evidence";

describe("mentionCountFromBackground", () => {
  it("读取规则草稿里的提及次数，兼容千分位与无统计", () => {
    expect(mentionCountFromBackground("采样范围内出现约 3,245 次，首次出现在第 3 章。")).toBe(3245);
    expect(mentionCountFromBackground("采样范围内出现约 590 次")).toBe(590);
    expect(mentionCountFromBackground("作者手写背景")).toBe(0);
    expect(mentionCountFromBackground("")).toBe(0);
  });
});

const chapters = [
  {
    title: "第一章 渡口",
    content: [
      "林川握紧刀柄，冷笑道：你以为我怕你？",
      "他心里清楚，这一刀下去便没有回头路。",
      "他转身走向渡口，没有再看那人一眼。",
      "青石镇外的渡口已经荒废多年。",
      "大陆上的宗门都在这条江边设了据点。",
    ].join("\n"),
  },
  {
    title: "第五十章 灭门",
    content: "那一夜林家被灭门。林川跪在废墟里立誓要查清真相。修真界讲究境界，筑基之上是金丹。",
  },
];

describe("证据采样器 —— 真实性格/剧情/世界", () => {
  it("抓说话标签段 + 后续代称段（性格证据的关键：名字不在段里也抓）", () => {
    const ev = gatherCharacterEvidence(chapters, "林川");
    expect(ev).toContain("冷笑道");
    expect(ev).toContain("他心里清楚"); // 代称心理
    expect(ev).toContain("他转身走向渡口"); // 代称动作
    expect(ev).toContain("第一章");
  });

  it("剧情证据抓章目骨架与事件句（灭门/立誓）", () => {
    const ev = gatherPlotEvidence(chapters);
    expect(ev).toContain("第一章");
    expect(ev).toContain("第五十章");
    expect(ev).toContain("灭门");
  });

  it("世界证据抓设定段（大陆/宗门/境界），并带章号", () => {
    const ev = gatherWorldEvidence(chapters);
    expect(ev).toContain("大陆");
    expect(ev).toContain("境界");
    expect(ev).toContain("第2章");
  });

  it("预算封顶：输出不超 budget，几百万字也不会撑爆 prompt", () => {
    const big = Array.from({ length: 500 }, (_, i) => ({
      title: `第${i}章`,
      content: `林川挥刀说道：第${i}次${"细节".repeat(80)}`,
    }));
    expect(gatherCharacterEvidence(big, "林川", 1000).length).toBeLessThan(1400);
    expect(gatherPlotEvidence(big, 1000).length).toBeLessThan(1400);
  });
});

describe("主语判据（2026-12-02 现代题材真机）", () => {
  it("林岫式现代配角命中，终前式垃圾碎片不命中", () => {
    const text = [
      "林岫是市局刑侦支队的警官，说话慢。",
      "林岫约他在江边见面。",
      "林岫发来消息说，案子有内情。",
      "沈砚把照片推过去。",
      "母亲临终前说过，陆家人从不回头。",
      "从那封信说道起，事情就变了。",
    ].join("\n");
    expect(isNameAsSubject(text, "林岫")).toBe(true);
    expect(isNameAsSubject(text, "沈砚")).toBe(true);
    expect(isNameAsSubject(text, "终前")).toBe(false);
    expect(isNameAsSubject(text, "从那封信")).toBe(false);
  });

  // 2026-12-02 晚间探针打回：4 张卡只有 1 张进精修，界面显示「角色 1/1」。
  // 真因是旧判据要求名字后**立刻**接动词，而中文几乎不这么写。
  it("名字与动词之间夹状语也算主语（从巷子另一头踱过来）", () => {
    const text = [
      "赵屠从巷子另一头踱过来，腰上挂着屠刀。",
      "阿箬从巷口跑进来，裙角沾着泥。",
      "沈砚在炉边拉风箱，火舌一寸寸舔上铁坯。",
    ].join("\n");
    expect(isNameAsSubject(text, "赵屠")).toBe(true);
    expect(isNameAsSubject(text, "阿箬")).toBe(true);
    expect(isNameAsSubject(text, "沈砚")).toBe(true);
  });

  it("所属式也算实体证据（赵屠的脸 / 沈砚的手）", () => {
    const text = "赵屠的脸抽了一下，没接话。\n沈砚把铁锤横在膝上。";
    expect(isNameAsSubject(text, "赵屠")).toBe(true);
    expect(isNameAsSubject(text, "沈砚")).toBe(true);
  });

  it("机构名不当人物：镇水司的人又来了", () => {
    // 放宽间隔后仍要挡住机构——动词表刻意不含「来/去/是/有」。
    const text = "镇水司的人又来了，这回带了黑铁令。\n监造司？那不是管漕运的衙门？";
    expect(isNameAsSubject(text, "镇水司")).toBe(false);
    expect(isNameAsSubject(text, "监造司")).toBe(false);
  });
});

describe("世界证据 —— 市井与古装机构（2026-12-02 晚间探针）", () => {
  it("铁砧巷/灰江/镇水司/漕运 这类词也能采到段落", () => {
    const ch = [
      {
        title: "第一章 铁砧巷",
        content: "铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。\n镇水司的人把黑铁令按在炉门上。\n管漕运，也管铸钱。",
      },
    ];
    const ev = gatherWorldEvidence(ch);
    expect(ev).toContain("铁砧巷");
    expect(ev).toContain("镇水司");
    expect(ev.length).toBeGreaterThan(50);
  });
});

/**
 * 跨段指代上下文（2026-12-03，借 langextract 的 ContextAwarePromptBuilder）。
 * 中文小说里「他/她」跨段是常态：命中段若没有名字，模型只能猜指谁。
 * 规则：命中段不是段首时补一句〔上文〕；已经带过的不重复带。
 */
describe("角色证据 · 跨段指代上下文", () => {
  const ch = [
    {
      title: "第一章 炉边",
      content: [
        "铁砧巷在东岸，天亮前最安静。",
        "沈砚把炉门关上，火星溅到脚边。",
        "他抹了把脸，又去看那块黑铁令。",
        "巷口的狗叫了一声，随后没了动静。",
      ].join("\n"),
    },
  ];

  it("命中段不是段首时，带上前一段的末句", () => {
    const ev = gatherCharacterEvidence(ch, "沈砚");
    expect(ev).toContain("〔上文〕");
    expect(ev).toContain("沈砚把炉门关上，火星溅到脚边。");
  });

  it("同一句不会被带两遍", () => {
    const ev = gatherCharacterEvidence(ch, "沈砚");
    const hits = ev.split("沈砚把炉门关上").length - 1;
    expect(hits).toBe(1);
  });

  it("段首命中且上一章有内容时，接上一章尾句", () => {
    const two = [
      { title: "第一章", content: "夜深了，灰江起了雾。\n沈砚把炉子熄了。" },
      { title: "第二章", content: "沈砚一早又点了火。\n巷子里都是烟。" },
    ];
    const ev = gatherCharacterEvidence(two, "沈砚");
    expect(ev).toContain("〔上文〕");
    expect(ev.split("〔上文〕").length - 1).toBe(1);
  });
});

/**
 * 节标题降级为背景（2026-12-03，借 LightRAG `prompt.py:105`）。
 * 百科/设定集的节标题（「负面效果」「第一部结局」）不是设定本身；
 * 旧做法是黑名单事后删，现在改成把节名当**定位上下文**喂进去，并让提示词禁止从标题抽。
 */
describe("节标题 —— 只当背景不当证据", () => {
  it("世界证据带节名作定位上下文", () => {
    const ev = gatherWorldEvidence([
      { title: "第一章 铁砧巷", content: "铁砧巷在灰江东岸，巷口那家铁匠铺的炉子三年没灭过。" },
    ]);
    expect(ev).toContain("·铁砧巷】");
  });

  it("自动编号的「片段 N」不算节名（那不是标题，是分块产物）", () => {
    const ev = gatherWorldEvidence([{ title: "片段 3", content: "铁砧巷在灰江东岸，巷口的铁匠铺三年没灭过炉子。" }]);
    expect(ev).not.toContain("片段");
    expect(ev).toContain("【第1章】");
  });

  it("sectionTitlesOf 收集本书自己的节标题并剥掉章号", () => {
    const s = sectionTitlesOf([
      { title: "第一章 渡口", content: "" },
      { title: "负面效果", content: "" },
      { title: "片段 3", content: "" },
      { title: "第一部结局", content: "" },
    ]);
    expect(s.has("渡口")).toBe(true);
    expect(s.has("负面效果")).toBe(true);
    expect(s.has("第一部结局")).toBe(true);
    expect(s.has("片段 3")).toBe(false);
  });

  it("章名在正文里进过句子的，不算纯节标题（真机：铁砧巷/黑铁令既是章名也是真设定）", () => {
    const s = sectionTitlesOf([
      { title: "第一章 铁砧巷", content: "铁砧巷在灰江东岸，巷口的铁匠铺三年没灭过炉子。" },
      { title: "第二章 黑铁令", content: "黑铁令是块巴掌大的铁牌，镇水司把它按在炉门上。" },
      { title: "负面效果", content: "本章列出封炉带来的后果。" },
    ]);
    expect(s.has("铁砧巷")).toBe(false);
    expect(s.has("黑铁令")).toBe(false);
    expect(s.has("负面效果")).toBe(true);
  });
});
