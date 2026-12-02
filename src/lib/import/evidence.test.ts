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
});
