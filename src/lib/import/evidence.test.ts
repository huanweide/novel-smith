import { describe, it, expect } from "vitest";
import {
  gatherCharacterEvidence,
  gatherPlotEvidence,
  gatherWorldEvidence,
  isNameAsSubject,
} from "./evidence";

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
